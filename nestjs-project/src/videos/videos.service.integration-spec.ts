import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken, TypeOrmModule } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { ChannelsService } from '../channels/channels.service';
import { Channel } from '../channels/entities/channel.entity';
import { configModuleOptions } from '../config/config-module.options';
import storageConfig from '../config/storage.config';
import { queueRootModule } from '../queue/queue-root.module';
import {
  ProcessVideoJobData,
  VIDEO_PROCESSING_QUEUE,
} from '../queue/video-processing.contract';
import { STORAGE_INTERNAL_CLIENT } from '../storage/storage.constants';
import { sourceKey } from '../storage/storage-keys';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { emptyTestBucket } from '../test/storage';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideosService (integration)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let videosService: VideosService;
  let channelsService: ChannelsService;
  let storageService: StorageService;
  let videoRepository: Repository<Video>;
  let userRepository: Repository<User>;
  let s3Client: S3Client;
  let queue: Queue<ProcessVideoJobData>;
  const bucket = storageConfig().bucket;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot(configModuleOptions),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        queueRootModule(),
        VideosModule,
      ],
    }).compile();

    dataSource = module.get(DataSource);
    videosService = module.get(VideosService);
    channelsService = module.get(ChannelsService);
    storageService = module.get(StorageService);
    s3Client = module.get<S3Client>(STORAGE_INTERNAL_CLIENT);
    queue = module.get<Queue<ProcessVideoJobData>>(
      getQueueToken(VIDEO_PROCESSING_QUEUE),
    );
    videoRepository = module.get<Repository<Video>>(getRepositoryToken(Video));
    userRepository = dataSource.getRepository(User);
  });

  afterAll(async () => {
    await emptyTestBucket(s3Client, bucket);
    await queue.obliterate({ force: true });
    await module.close();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await emptyTestBucket(s3Client, bucket);
    await queue.obliterate({ force: true });
  });

  let userCounter = 0;
  async function createUserWithChannel(): Promise<{
    user: User;
    channel: Channel;
  }> {
    const email = `videos_svc_${++userCounter}@example.com`;
    const user = await userRepository.save(
      userRepository.create({ email, password: 'hashed' }),
    );
    const channel = await channelsService.createChannel(user.id, email);
    return { user, channel };
  }

  describe('createDraft', () => {
    it('should persist the draft in the caller channel with a valid multipart upload', async () => {
      const { user, channel } = await createUserWithChannel();
      await createUserWithChannel();

      const result = await videosService.createDraft(user.id, {
        filename: 'Minhas Férias.mp4',
        sizeBytes: 134217729,
        contentType: 'video/mp4',
      });

      const persisted = await videoRepository.findOneByOrFail({
        id: result.id,
      });
      expect(persisted).toMatchObject({
        public_id: result.public_id,
        channel_id: channel.id,
        title: 'Minhas Férias',
        status: VideoStatus.DRAFT,
        originalFilename: 'Minhas Férias.mp4',
        sizeBytes: 134217729,
        mimeType: 'video/mp4',
        uploadId: result.uploadId,
      });
      expect(result.public_id).toMatch(/^[A-Za-z0-9_-]{11}$/);
      expect(result.partSize).toBe(67108864);
      expect(result.partCount).toBe(3);

      await expect(
        storageService.listParts(sourceKey(result.id), result.uploadId),
      ).resolves.toEqual([]);
    });

    it('should abort the multipart upload when the draft cannot be persisted', async () => {
      const { user } = await createUserWithChannel();
      const failure = new Error('insert failed');
      jest.spyOn(videoRepository, 'insert').mockRejectedValueOnce(failure);
      const createSpy = jest.spyOn(storageService, 'createMultipartUpload');

      await expect(
        videosService.createDraft(user.id, {
          filename: 'clip.webm',
          sizeBytes: 1024,
          contentType: 'video/webm',
        }),
      ).rejects.toBe(failure);

      const [key] = createSpy.mock.calls[0];
      const uploadId = (await createSpy.mock.results[0].value) as string;
      await expect(storageService.listParts(key, uploadId)).rejects.toThrow();
      expect(await videoRepository.count()).toBe(0);
    });
  });

  describe('getUploadParts', () => {
    it('should sign a part URL that accepts PUT and list the stored part on the next call', async () => {
      const { user } = await createUserWithChannel();
      const draft = await videosService.createDraft(user.id, {
        filename: 'clip.mp4',
        sizeBytes: 1024,
        contentType: 'video/mp4',
      });
      const content = Buffer.alloc(1024, 7);

      const first = await videosService.getUploadParts(user.id, draft.id, [1]);
      const put = await fetch(first.parts[0].url, {
        method: 'PUT',
        body: content,
      });
      const second = await videosService.getUploadParts(user.id, draft.id, [1]);

      expect(first.uploadedParts).toEqual([]);
      expect(put.status).toBe(200);
      expect(second.uploadedParts).toEqual([
        { partNumber: 1, etag: put.headers.get('etag'), size: content.length },
      ]);
    });
  });

  describe('completeUpload', () => {
    it('should assemble the source object and enqueue process-video with jobId = videoId', async () => {
      const { user } = await createUserWithChannel();
      const content = Buffer.alloc(2048, 3);
      const draft = await videosService.createDraft(user.id, {
        filename: 'clip.mp4',
        sizeBytes: content.length,
        contentType: 'video/mp4',
      });
      const { parts } = await videosService.getUploadParts(
        user.id,
        draft.id,
        [1],
      );
      const put = await fetch(parts[0].url, { method: 'PUT', body: content });
      const etag = put.headers.get('etag') ?? '';

      const result = await videosService.completeUpload(user.id, draft.id, [
        { partNumber: 1, etag },
      ]);

      expect(result).toEqual({ id: draft.id, status: VideoStatus.PROCESSING });
      const head = await s3Client.send(
        new HeadObjectCommand({ Bucket: bucket, Key: sourceKey(draft.id) }),
      );
      expect(head.ContentLength).toBe(content.length);
      const persisted = await videoRepository.findOneByOrFail({
        id: draft.id,
      });
      expect(persisted.status).toBe(VideoStatus.PROCESSING);
      const job = await queue.getJob(draft.id);
      expect(job?.name).toBe('process-video');
      expect(job?.data).toEqual({ videoId: draft.id });
      expect(job?.opts.attempts).toBe(3);
    });
  });
});
