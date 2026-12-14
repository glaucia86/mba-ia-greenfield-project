import { randomUUID } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { generatePublicId } from '../public-id.util';
import { Video, VideoStatus } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let videoRepository: Repository<Video>;
  let counter = 0;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  async function createChannel(): Promise<Channel> {
    const n = ++counter;
    const user = await userRepository.save(
      userRepository.create({
        email: `video_user_${n}@example.com`,
        password: 'hashed',
      }),
    );
    return channelRepository.save(
      channelRepository.create({
        name: `Channel ${n}`,
        nickname: `video_channel_${n}`,
        user_id: user.id,
      }),
    );
  }

  function buildVideo(channelId: string, overrides: Partial<Video> = {}) {
    return videoRepository.create({
      public_id: generatePublicId(),
      channel_id: channelId,
      title: 'clip',
      originalFilename: 'clip.mp4',
      sizeBytes: 1024,
      mimeType: 'video/mp4',
      uploadId: 'upload-id',
      ...overrides,
    });
  }

  it('should default status to draft and leave probe metadata null', async () => {
    const channel = await createChannel();

    const saved = await videoRepository.save(buildVideo(channel.id));
    const reloaded = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(reloaded.status).toBe(VideoStatus.DRAFT);
    expect(reloaded.durationMs).toBeNull();
    expect(reloaded.width).toBeNull();
    expect(reloaded.height).toBeNull();
    expect(reloaded.videoCodec).toBeNull();
    expect(reloaded.audioCodec).toBeNull();
    expect(reloaded.failureReason).toBeNull();
  });

  it('should enforce unique public_id', async () => {
    const channel = await createChannel();
    const publicId = generatePublicId();
    await videoRepository.save(buildVideo(channel.id, { public_id: publicId }));

    await expect(
      videoRepository.save(buildVideo(channel.id, { public_id: publicId })),
    ).rejects.toMatchObject({ driverError: { code: '23505' } });
  });

  it('should enforce the channel foreign key', async () => {
    await expect(
      videoRepository.save(buildVideo(randomUUID())),
    ).rejects.toMatchObject({ driverError: { code: '23503' } });
  });

  it('should round-trip a 10 GiB sizeBytes as a number', async () => {
    const channel = await createChannel();
    const saved = await videoRepository.save(
      buildVideo(channel.id, { sizeBytes: 10737418240 }),
    );

    const reloaded = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(reloaded.sizeBytes).toBe(10737418240);
    expect(typeof reloaded.sizeBytes).toBe('number');
  });

  it('should reject a status outside the video_status enum', async () => {
    const channel = await createChannel();
    const saved = await videoRepository.save(buildVideo(channel.id));

    await expect(
      dataSource.query(
        `UPDATE "videos" SET "status" = 'published' WHERE "id" = $1`,
        [saved.id],
      ),
    ).rejects.toMatchObject({ driverError: { code: '22P02' } });
  });
});
