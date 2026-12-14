import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import {
  ProcessVideoJobData,
  VIDEO_PROCESSING_QUEUE,
} from '../queue/video-processing.contract';
import { sourceKey, thumbnailKey } from '../storage/storage-keys';
import { StorageService } from '../storage/storage.service';
import type { VideoFailureReason } from '../videos/entities/video.entity';
import { FfprobeAdapter } from './media/ffprobe.adapter';
import { MediaError } from './media/media.errors';
import { ThumbnailAdapter } from './media/thumbnail.adapter';
import { VideoProcessingService } from './video-processing.service';

const SOURCE_URL_TTL_SECONDS = 900;
const PERMANENT_FAILURE_REASONS: VideoFailureReason[] = [
  'UNSUPPORTED_FORMAT',
  'CORRUPT_FILE',
];

function isUnrecoverable(error: Error): boolean {
  return (
    error instanceof UnrecoverableError || error.name === 'UnrecoverableError'
  );
}

@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessor.name);

  constructor(
    private readonly videoProcessingService: VideoProcessingService,
    private readonly storageService: StorageService,
    private readonly ffprobeAdapter: FfprobeAdapter,
    private readonly thumbnailAdapter: ThumbnailAdapter,
  ) {
    super();
  }

  async process(job: Job<ProcessVideoJobData>): Promise<void> {
    const { videoId } = job.data;
    const video = await this.videoProcessingService.findProcessable(videoId);
    if (!video) {
      // Missing or already terminal (redelivery): nothing to do.
      return;
    }

    try {
      const sourceUrl = await this.storageService.presignGetObject(
        sourceKey(videoId),
        SOURCE_URL_TTL_SECONDS,
        { endpoint: 'internal' },
      );
      const metadata = await this.ffprobeAdapter.probe(sourceUrl);
      const thumbnail = await this.thumbnailAdapter.extractFrame(
        sourceUrl,
        metadata.durationMs,
      );
      await this.storageService.putObject(
        thumbnailKey(videoId),
        thumbnail,
        'image/jpeg',
      );
      await this.videoProcessingService.markReady(videoId, metadata);
    } catch (err) {
      if (err instanceof MediaError) {
        throw new UnrecoverableError(err.failureReason);
      }
      throw err;
    }
  }

  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<ProcessVideoJobData> | undefined,
    error: Error,
  ): Promise<void> {
    if (!job) return;
    const terminal =
      isUnrecoverable(error) || job.attemptsMade >= (job.opts.attempts ?? 1);
    if (!terminal) {
      this.logger.warn(
        `Video ${job.data.videoId} attempt ${job.attemptsMade} failed, will retry: ${error.message}`,
      );
      return;
    }

    const failureReason: VideoFailureReason =
      isUnrecoverable(error) &&
      PERMANENT_FAILURE_REASONS.includes(error.message as VideoFailureReason)
        ? (error.message as VideoFailureReason)
        : 'PROCESSING_ERROR';
    try {
      await this.videoProcessingService.markFailed(
        job.data.videoId,
        failureReason,
      );
      this.logger.error(
        `Video ${job.data.videoId} failed (${failureReason}): ${error.message}`,
      );
    } catch (markErr) {
      // Event handler context: rethrowing would crash the worker.
      this.logger.error(
        `Could not mark video ${job.data.videoId} as failed`,
        markErr instanceof Error ? markErr.stack : String(markErr),
      );
    }
  }
}
