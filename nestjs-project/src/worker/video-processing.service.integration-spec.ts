import { randomUUID } from 'node:crypto';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { generatePublicId } from '../videos/public-id.util';
import type { ProbeResult } from './media/ffprobe.adapter';
import { VideoProcessingService } from './video-processing.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const SIZE_BYTES = 134217729;
const METADATA: ProbeResult = {
  durationMs: 2000,
  width: 320,
  height: 240,
  videoCodec: 'vp9',
  audioCodec: null,
  mimeType: 'video/webm',
};

describe('VideoProcessingService (integration)', () => {
  let dataSource: DataSource;
  let service: VideoProcessingService;
  let videoRepository: Repository<Video>;
  let channelId: string;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    videoRepository = dataSource.getRepository(Video);
    service = new VideoProcessingService(videoRepository);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'worker@example.com', password: 'hashed' });
    const channel = await dataSource.getRepository(Channel).save({
      name: 'worker',
      nickname: 'worker',
      user_id: user.id,
    });
    channelId = channel.id;
  });

  async function createVideo(status: VideoStatus): Promise<Video> {
    return videoRepository.save(
      videoRepository.create({
        id: randomUUID(),
        public_id: generatePublicId(),
        channel_id: channelId,
        title: 'clip',
        status,
        originalFilename: 'clip.mp4',
        sizeBytes: SIZE_BYTES,
        mimeType: 'video/mp4',
        uploadId: 'upload-id',
      }),
    );
  }

  describe('findProcessable', () => {
    it('should return a video in processing', async () => {
      const video = await createVideo(VideoStatus.PROCESSING);

      const found = await service.findProcessable(video.id);

      expect(found?.id).toBe(video.id);
    });

    it.each([VideoStatus.DRAFT, VideoStatus.READY, VideoStatus.FAILED])(
      'should ignore a video in %s',
      async (status) => {
        const video = await createVideo(status);

        await expect(service.findProcessable(video.id)).resolves.toBeNull();
      },
    );
  });

  describe('markReady', () => {
    it('should store the probed metadata and detected mimeType without touching sizeBytes or originalFilename', async () => {
      const video = await createVideo(VideoStatus.PROCESSING);

      await service.markReady(video.id, METADATA);

      const persisted = await videoRepository.findOneByOrFail({
        id: video.id,
      });
      expect(persisted).toMatchObject({
        status: VideoStatus.READY,
        durationMs: 2000,
        width: 320,
        height: 240,
        videoCodec: 'vp9',
        audioCodec: null,
        mimeType: 'video/webm',
        failureReason: null,
        sizeBytes: SIZE_BYTES,
        originalFilename: 'clip.mp4',
      });
    });

    it('should not overwrite a video that is no longer processing', async () => {
      const video = await createVideo(VideoStatus.FAILED);

      await service.markReady(video.id, METADATA);

      const persisted = await videoRepository.findOneByOrFail({
        id: video.id,
      });
      expect(persisted.status).toBe(VideoStatus.FAILED);
      expect(persisted.durationMs).toBeNull();
    });
  });

  describe('markFailed', () => {
    it('should set status failed and the failure reason', async () => {
      const video = await createVideo(VideoStatus.PROCESSING);

      await service.markFailed(video.id, 'UNSUPPORTED_FORMAT');

      const persisted = await videoRepository.findOneByOrFail({
        id: video.id,
      });
      expect(persisted.status).toBe(VideoStatus.FAILED);
      expect(persisted.failureReason).toBe('UNSUPPORTED_FORMAT');
    });

    it('should not downgrade a ready video', async () => {
      const video = await createVideo(VideoStatus.PROCESSING);
      await service.markReady(video.id, METADATA);

      await service.markFailed(video.id, 'PROCESSING_ERROR');

      const persisted = await videoRepository.findOneByOrFail({
        id: video.id,
      });
      expect(persisted.status).toBe(VideoStatus.READY);
      expect(persisted.failureReason).toBeNull();
    });
  });
});
