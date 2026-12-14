import { Test } from '@nestjs/testing';
import { Job, UnrecoverableError } from 'bullmq';
import type { ProcessVideoJobData } from '../queue/video-processing.contract';
import { sourceKey, thumbnailKey } from '../storage/storage-keys';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { FfprobeAdapter, ProbeResult } from './media/ffprobe.adapter';
import { CorruptFileError, UnsupportedFormatError } from './media/media.errors';
import { ThumbnailAdapter } from './media/thumbnail.adapter';
import { VideoProcessingService } from './video-processing.service';
import { VideoProcessor } from './video.processor';

const VIDEO_ID = '0b6f7f4e-2c1d-4e8a-9b3f-5a6c7d8e9f01';
const SOURCE_URL = 'http://minio:9000/bucket/source?signed';
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);
const METADATA: ProbeResult = {
  durationMs: 2000,
  width: 320,
  height: 240,
  videoCodec: 'h264',
  audioCodec: 'aac',
  mimeType: 'video/mp4',
};

function makeJob(
  overrides: { attemptsMade?: number; attempts?: number } = {},
): Job<ProcessVideoJobData> {
  return {
    data: { videoId: VIDEO_ID },
    attemptsMade: overrides.attemptsMade ?? 1,
    opts: { attempts: overrides.attempts ?? 3 },
  } as unknown as Job<ProcessVideoJobData>;
}

describe('VideoProcessor', () => {
  let processor: VideoProcessor;
  let processingService: {
    findProcessable: jest.Mock;
    markReady: jest.Mock;
    markFailed: jest.Mock;
  };
  let storageService: { presignGetObject: jest.Mock; putObject: jest.Mock };
  let ffprobe: { probe: jest.Mock };
  let thumbnail: { extractFrame: jest.Mock };

  beforeEach(async () => {
    processingService = {
      findProcessable: jest.fn().mockResolvedValue(
        Object.assign(new Video(), {
          id: VIDEO_ID,
          status: VideoStatus.PROCESSING,
        }),
      ),
      markReady: jest.fn().mockResolvedValue(undefined),
      markFailed: jest.fn().mockResolvedValue(undefined),
    };
    storageService = {
      presignGetObject: jest.fn().mockResolvedValue(SOURCE_URL),
      putObject: jest.fn().mockResolvedValue(undefined),
    };
    ffprobe = { probe: jest.fn().mockResolvedValue(METADATA) };
    thumbnail = { extractFrame: jest.fn().mockResolvedValue(JPEG) };

    const module = await Test.createTestingModule({
      providers: [
        VideoProcessor,
        { provide: VideoProcessingService, useValue: processingService },
        { provide: StorageService, useValue: storageService },
        { provide: FfprobeAdapter, useValue: ffprobe },
        { provide: ThumbnailAdapter, useValue: thumbnail },
      ],
    }).compile();

    processor = module.get(VideoProcessor);
  });

  describe('process', () => {
    it('should probe the source through an internal presigned URL, store the thumbnail and mark the video ready', async () => {
      await processor.process(makeJob());

      expect(storageService.presignGetObject).toHaveBeenCalledWith(
        sourceKey(VIDEO_ID),
        900,
        { endpoint: 'internal' },
      );
      expect(ffprobe.probe).toHaveBeenCalledWith(SOURCE_URL);
      expect(thumbnail.extractFrame).toHaveBeenCalledWith(SOURCE_URL, 2000);
      expect(storageService.putObject).toHaveBeenCalledWith(
        thumbnailKey(VIDEO_ID),
        JPEG,
        'image/jpeg',
      );
      expect(processingService.markReady).toHaveBeenCalledWith(
        VIDEO_ID,
        METADATA,
      );
    });

    it('should return without side effects when the video is not processing (redelivery)', async () => {
      processingService.findProcessable.mockResolvedValue(null);

      await processor.process(makeJob());

      expect(ffprobe.probe).not.toHaveBeenCalled();
      expect(storageService.putObject).not.toHaveBeenCalled();
      expect(processingService.markReady).not.toHaveBeenCalled();
    });

    it('should convert UnsupportedFormatError into an UnrecoverableError carrying the failure reason', async () => {
      ffprobe.probe.mockRejectedValue(new UnsupportedFormatError('avi'));

      const error = await processor
        .process(makeJob())
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(UnrecoverableError);
      expect((error as Error).message).toBe('UNSUPPORTED_FORMAT');
      expect(processingService.markReady).not.toHaveBeenCalled();
    });

    it('should convert CorruptFileError into an UnrecoverableError carrying the failure reason', async () => {
      ffprobe.probe.mockRejectedValue(new CorruptFileError('garbage'));

      const error = await processor
        .process(makeJob())
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(UnrecoverableError);
      expect((error as Error).message).toBe('CORRUPT_FILE');
    });

    it('should rethrow other errors unchanged so the job is retried', async () => {
      const failure = new Error('Connection refused');
      thumbnail.extractFrame.mockRejectedValue(failure);

      await expect(processor.process(makeJob())).rejects.toBe(failure);
      expect(storageService.putObject).not.toHaveBeenCalled();
    });
  });

  describe('onFailed', () => {
    it('should mark the video failed with the permanent reason on an UnrecoverableError', async () => {
      await processor.onFailed(
        makeJob({ attemptsMade: 1 }),
        new UnrecoverableError('UNSUPPORTED_FORMAT'),
      );

      expect(processingService.markFailed).toHaveBeenCalledWith(
        VIDEO_ID,
        'UNSUPPORTED_FORMAT',
      );
    });

    it('should not mark the video failed on an intermediate attempt', async () => {
      await processor.onFailed(
        makeJob({ attemptsMade: 2, attempts: 3 }),
        new Error('storage read failed'),
      );

      expect(processingService.markFailed).not.toHaveBeenCalled();
    });

    it('should mark the video failed with PROCESSING_ERROR once all attempts are exhausted', async () => {
      await processor.onFailed(
        makeJob({ attemptsMade: 3, attempts: 3 }),
        new Error('storage read failed'),
      );

      expect(processingService.markFailed).toHaveBeenCalledWith(
        VIDEO_ID,
        'PROCESSING_ERROR',
      );
    });

    it('should use PROCESSING_ERROR for an UnrecoverableError without a known reason', async () => {
      await processor.onFailed(
        makeJob({ attemptsMade: 1 }),
        new UnrecoverableError('something else'),
      );

      expect(processingService.markFailed).toHaveBeenCalledWith(
        VIDEO_ID,
        'PROCESSING_ERROR',
      );
    });

    it('should not throw when marking the video as failed fails', async () => {
      processingService.markFailed.mockRejectedValue(new Error('db down'));

      await expect(
        processor.onFailed(
          makeJob({ attemptsMade: 3 }),
          new Error('storage read failed'),
        ),
      ).resolves.toBeUndefined();
    });

    it('should ignore events without a job', async () => {
      await processor.onFailed(undefined, new Error('stalled'));

      expect(processingService.markFailed).not.toHaveBeenCalled();
    });
  });
});
