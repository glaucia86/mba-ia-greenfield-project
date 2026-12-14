import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { VIDEO_PROCESSING_QUEUE } from '../queue/video-processing.contract';
import { StorageService } from '../storage/storage.service';
import { Video } from '../videos/entities/video.entity';
import { VideoProcessor } from './video.processor';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('should compile with config, database, queue, storage and the processor wired', async () => {
    const module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();

    expect(module.get(getRepositoryToken(Video))).toBeDefined();
    expect(module.get(getQueueToken(VIDEO_PROCESSING_QUEUE))).toBeDefined();
    expect(module.get(StorageService)).toBeInstanceOf(StorageService);
    expect(module.get(VideoProcessor)).toBeInstanceOf(VideoProcessor);
    await module.close();
  }, 30000);
});
