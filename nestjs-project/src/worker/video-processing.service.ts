import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  Video,
  VideoFailureReason,
  VideoStatus,
} from '../videos/entities/video.entity';
import type { ProbeResult } from './media/ffprobe.adapter';

// The worker's only writer on `videos`. Every write is conditional on
// `status = processing`, so a redelivered or late job never overwrites a
// video that already reached a terminal state.
@Injectable()
export class VideoProcessingService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
  ) {}

  findProcessable(videoId: string): Promise<Video | null> {
    return this.videoRepository.findOne({
      where: { id: videoId, status: VideoStatus.PROCESSING },
    });
  }

  async markReady(videoId: string, metadata: ProbeResult): Promise<void> {
    await this.videoRepository.update(
      { id: videoId, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.READY,
        durationMs: metadata.durationMs,
        width: metadata.width,
        height: metadata.height,
        videoCodec: metadata.videoCodec,
        audioCodec: metadata.audioCodec,
        mimeType: metadata.mimeType,
        failureReason: null,
      },
    );
  }

  async markFailed(
    videoId: string,
    failureReason: VideoFailureReason,
  ): Promise<void> {
    await this.videoRepository.update(
      { id: videoId, status: VideoStatus.PROCESSING },
      { status: VideoStatus.FAILED, failureReason },
    );
  }
}
