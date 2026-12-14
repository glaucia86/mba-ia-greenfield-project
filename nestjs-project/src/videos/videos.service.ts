import { randomUUID } from 'crypto';
import { parse } from 'node:path';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { QueryFailedError, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import {
  InvalidPartNumberException,
  UploadNotInProgressException,
  UploadSizeMismatchException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import {
  PROCESS_VIDEO_JOB,
  PROCESS_VIDEO_JOB_OPTIONS,
  ProcessVideoJobData,
  VIDEO_PROCESSING_QUEUE,
} from '../queue/video-processing.contract';
import { sourceKey, thumbnailKey } from '../storage/storage-keys';
import { CompletedPart, StorageService } from '../storage/storage.service';
import { buildAttachmentDisposition } from './content-disposition.util';
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { CreateVideoResponseDto } from './dto/create-video-response.dto';
import { UploadPartsResponseDto } from './dto/upload-parts-response.dto';
import { VideoResponseDto } from './dto/video-response.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import {
  DOWNLOAD_URL_TTL_SECONDS,
  MAX_TITLE_LENGTH,
  PART_SIZE_BYTES,
  PART_URL_TTL_SECONDS,
  partCountFor,
  STREAM_URL_TTL_SECONDS,
  THUMBNAIL_URL_TTL_SECONDS,
} from './videos.constants';

const PG_UNIQUE_VIOLATION = '23505';
const PUBLIC_ID_INDEX = 'IDX_videos_public_id';
const MAX_PUBLIC_ID_ATTEMPTS = 3;

type DraftFields = Pick<
  Video,
  | 'id'
  | 'channel_id'
  | 'title'
  | 'status'
  | 'originalFilename'
  | 'sizeBytes'
  | 'mimeType'
  | 'uploadId'
>;

function isPublicIdCollision(err: unknown): boolean {
  if (!(err instanceof QueryFailedError)) return false;
  const { code, constraint } = err as QueryFailedError & {
    code?: unknown;
    constraint?: unknown;
  };
  return code === PG_UNIQUE_VIOLATION && constraint === PUBLIC_ID_INDEX;
}

function normalizeEtag(etag: string): string {
  return etag.replace(/"/g, '');
}

function deriveTitle(filename: string): string {
  return Array.from(parse(filename).name).slice(0, MAX_TITLE_LENGTH).join('');
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly processingQueue: Queue<ProcessVideoJobData>,
  ) {}

  async createDraft(
    userId: string,
    dto: CreateVideoDto,
  ): Promise<CreateVideoResponseDto> {
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) {
      throw new Error(`No channel found for user "${userId}"`);
    }

    const id = randomUUID();
    const key = sourceKey(id);
    const uploadId = await this.storageService.createMultipartUpload(
      key,
      dto.contentType,
    );

    let video: Video;
    try {
      video = await this.insertDraft({
        id,
        channel_id: channel.id,
        title: deriveTitle(dto.filename),
        status: VideoStatus.DRAFT,
        originalFilename: dto.filename,
        sizeBytes: dto.sizeBytes,
        mimeType: dto.contentType,
        uploadId,
      });
    } catch (err) {
      await this.storageService.abortMultipartUpload(key, uploadId);
      throw err;
    }

    return {
      id: video.id,
      public_id: video.public_id,
      uploadId: video.uploadId,
      partSize: PART_SIZE_BYTES,
      partCount: partCountFor(video.sizeBytes),
    };
  }

  async findOwnedOrFail(userId: string, id: string): Promise<Video> {
    const channel = await this.channelsService.findByUserId(userId);
    const video = channel
      ? await this.videoRepository.findOne({
          where: { id, channel_id: channel.id },
        })
      : null;
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  async findOwnedReadyByPublicIdOrFail(
    userId: string,
    publicId: string,
  ): Promise<Video> {
    const channel = await this.channelsService.findByUserId(userId);
    const video = channel
      ? await this.videoRepository.findOne({
          where: {
            public_id: publicId,
            channel_id: channel.id,
            status: VideoStatus.READY,
          },
        })
      : null;
    if (!video) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  async getStreamUrl(userId: string, publicId: string): Promise<string> {
    const video = await this.findOwnedReadyByPublicIdOrFail(userId, publicId);
    return this.storageService.presignGetObject(
      sourceKey(video.id),
      STREAM_URL_TTL_SECONDS,
      { endpoint: 'public' },
    );
  }

  async getDownloadUrl(userId: string, publicId: string): Promise<string> {
    const video = await this.findOwnedReadyByPublicIdOrFail(userId, publicId);
    return this.storageService.presignGetObject(
      sourceKey(video.id),
      DOWNLOAD_URL_TTL_SECONDS,
      {
        endpoint: 'public',
        contentDisposition: buildAttachmentDisposition(video.originalFilename),
      },
    );
  }

  async findOwnedDetail(userId: string, id: string): Promise<VideoResponseDto> {
    const video = await this.findOwnedOrFail(userId, id);
    const thumbnailUrl =
      video.status === VideoStatus.READY
        ? await this.storageService.presignGetObject(
            thumbnailKey(video.id),
            THUMBNAIL_URL_TTL_SECONDS,
            { endpoint: 'public' },
          )
        : null;

    return {
      id: video.id,
      public_id: video.public_id,
      title: video.title,
      status: video.status,
      originalFilename: video.originalFilename,
      sizeBytes: video.sizeBytes,
      mimeType: video.mimeType,
      durationMs: video.durationMs,
      width: video.width,
      height: video.height,
      videoCodec: video.videoCodec,
      audioCodec: video.audioCodec,
      failureReason: video.failureReason,
      thumbnailUrl,
      created_at: video.created_at,
      updated_at: video.updated_at,
    };
  }

  async getUploadParts(
    userId: string,
    id: string,
    partNumbers: number[],
  ): Promise<UploadPartsResponseDto> {
    const video = await this.findOwnedOrFail(userId, id);
    if (video.status !== VideoStatus.DRAFT) {
      throw new UploadNotInProgressException();
    }
    const partCount = partCountFor(video.sizeBytes);
    if (partNumbers.some((n) => n < 1 || n > partCount)) {
      throw new InvalidPartNumberException(partCount);
    }

    const key = sourceKey(video.id);
    const [parts, uploadedParts] = await Promise.all([
      Promise.all(
        partNumbers.map(async (partNumber) => ({
          partNumber,
          url: await this.storageService.presignUploadPart(
            key,
            video.uploadId,
            partNumber,
            PART_URL_TTL_SECONDS,
          ),
        })),
      ),
      this.storageService.listParts(key, video.uploadId),
    ]);
    return { parts, uploadedParts };
  }

  async completeUpload(
    userId: string,
    id: string,
    parts: CompletedPart[],
  ): Promise<CompleteUploadResponseDto> {
    const video = await this.findOwnedOrFail(userId, id);
    if (video.status !== VideoStatus.DRAFT) {
      throw new UploadNotInProgressException();
    }

    const key = sourceKey(video.id);
    const stored = await this.storageService.listParts(key, video.uploadId);
    const storedByNumber = new Map(stored.map((p) => [p.partNumber, p]));
    // Only stored parts the client lists with a matching ETag end up in the
    // completed object, so only those count towards the declared size.
    const totalBytes = parts.reduce((sum, part) => {
      const match = storedByNumber.get(part.partNumber);
      return match && normalizeEtag(match.etag) === normalizeEtag(part.etag)
        ? sum + match.size
        : sum;
    }, 0);
    if (totalBytes !== video.sizeBytes) {
      throw new UploadSizeMismatchException(video.sizeBytes, totalBytes);
    }

    await this.storageService.completeMultipartUpload(
      key,
      video.uploadId,
      parts,
    );

    const { affected } = await this.videoRepository.update(
      { id: video.id, status: VideoStatus.DRAFT },
      { status: VideoStatus.PROCESSING },
    );
    if (!affected) {
      throw new UploadNotInProgressException();
    }

    await this.processingQueue.add(
      PROCESS_VIDEO_JOB,
      { videoId: video.id },
      { ...PROCESS_VIDEO_JOB_OPTIONS, jobId: video.id },
    );

    return { id: video.id, status: VideoStatus.PROCESSING };
  }

  private async insertDraft(draft: DraftFields): Promise<Video> {
    for (let attempt = 1; ; attempt++) {
      const video = this.videoRepository.create({
        ...draft,
        public_id: generatePublicId(),
      });
      try {
        await this.videoRepository.insert(video);
        return video;
      } catch (err) {
        if (!isPublicIdCollision(err) || attempt >= MAX_PUBLIC_ID_ATTEMPTS) {
          throw err;
        }
      }
    }
  }
}
