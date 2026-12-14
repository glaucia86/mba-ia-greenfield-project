import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getQueueToken } from '@nestjs/bullmq';
import { Test, TestingModule } from '@nestjs/testing';
import { Job, Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import {
  PROCESS_VIDEO_JOB,
  PROCESS_VIDEO_JOB_OPTIONS,
  ProcessVideoJobData,
  VIDEO_PROCESSING_QUEUE,
} from '../queue/video-processing.contract';
import { STORAGE_INTERNAL_CLIENT } from '../storage/storage.constants';
import { sourceKey, thumbnailKey } from '../storage/storage-keys';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import {
  createMediaDir,
  generateTestMedia,
  removeMediaDir,
  TestMediaKind,
} from '../test/media';
import { emptyTestBucket } from '../test/storage';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { generatePublicId } from '../videos/public-id.util';
import { VideoProcessor } from './video.processor';
import { WorkerModule } from './worker.module';

const SIZE_BYTES = 123456;

jest.setTimeout(90000);

async function waitFor<T>(
  probe: () => Promise<T | null>,
  timeoutMs: number,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== null) return value;
    if (Date.now() > deadline) {
      throw new Error(`Condition not met within ${timeoutMs} ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

describe('VideoProcessor (integration, real queue, storage and ffmpeg)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let queue: Queue<ProcessVideoJobData>;
  let storage: StorageService;
  let s3Client: S3Client;
  let mediaDir: string;
  let channelId: string;
  const { bucket } = storageConfig();

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    await module.init();
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    queue = module.get<Queue<ProcessVideoJobData>>(
      getQueueToken(VIDEO_PROCESSING_QUEUE),
    );
    storage = module.get(StorageService);
    s3Client = module.get<S3Client>(STORAGE_INTERNAL_CLIENT);
    mediaDir = await createMediaDir();
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await emptyTestBucket(s3Client, bucket);
    await removeMediaDir(mediaDir);
    await module.close();
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
    await cleanAllTables(dataSource);
    await emptyTestBucket(s3Client, bucket);
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'processor@example.com', password: 'hashed' });
    const channel = await dataSource.getRepository(Channel).save({
      name: 'processor',
      nickname: 'processor',
      user_id: user.id,
    });
    channelId = channel.id;
  });

  async function createProcessingVideo(
    source: TestMediaKind | null,
  ): Promise<Video> {
    const video = await videoRepository.save(
      videoRepository.create({
        id: randomUUID(),
        public_id: generatePublicId(),
        channel_id: channelId,
        title: 'clip',
        status: VideoStatus.PROCESSING,
        originalFilename: 'clip.mp4',
        sizeBytes: SIZE_BYTES,
        mimeType: 'video/mp4',
        uploadId: 'upload-id',
      }),
    );
    if (source) {
      const file = await generateTestMedia(mediaDir, source);
      await storage.putObject(
        sourceKey(video.id),
        await readFile(file),
        'video/mp4',
      );
    }
    return video;
  }

  function enqueue(videoId: string): Promise<Job<ProcessVideoJobData>> {
    return queue.add(
      PROCESS_VIDEO_JOB,
      { videoId },
      { ...PROCESS_VIDEO_JOB_OPTIONS, jobId: videoId },
    );
  }

  function waitForTerminal(videoId: string, timeoutMs = 30000) {
    return waitFor(async () => {
      const video = await videoRepository.findOneByOrFail({ id: videoId });
      return video.status === VideoStatus.READY ||
        video.status === VideoStatus.FAILED
        ? video
        : null;
    }, timeoutMs);
  }

  it('should take a valid mp4 to ready with metadata and a JPEG thumbnail', async () => {
    const video = await createProcessingVideo('mp4');

    await enqueue(video.id);
    const done = await waitForTerminal(video.id);

    expect(done).toMatchObject({
      status: VideoStatus.READY,
      width: 320,
      height: 240,
      videoCodec: 'h264',
      audioCodec: 'aac',
      mimeType: 'video/mp4',
    });
    expect(done.durationMs).toBeGreaterThanOrEqual(1900);
    expect(done.durationMs).toBeLessThanOrEqual(2100);
    const head = await s3Client.send(
      new HeadObjectCommand({ Bucket: bucket, Key: thumbnailKey(video.id) }),
    );
    expect(head.ContentType).toBe('image/jpeg');
  });

  it('should store the detected webm mimeType for a file declared as mp4 and keep sizeBytes', async () => {
    const video = await createProcessingVideo('webm');

    await enqueue(video.id);
    const done = await waitForTerminal(video.id);

    expect(done.status).toBe(VideoStatus.READY);
    expect(done.mimeType).toBe('video/webm');
    expect(done.sizeBytes).toBe(SIZE_BYTES);
  });

  it('should fail an avi with UNSUPPORTED_FORMAT after a single attempt', async () => {
    const video = await createProcessingVideo('avi');

    await enqueue(video.id);
    const done = await waitForTerminal(video.id);

    expect(done.status).toBe(VideoStatus.FAILED);
    expect(done.failureReason).toBe('UNSUPPORTED_FORMAT');
    const job = await queue.getJob(video.id);
    expect(job?.attemptsMade).toBe(1);
    expect(await job?.getState()).toBe('failed');
  });

  it('should retry a storage read failure 3 times and then fail with PROCESSING_ERROR', async () => {
    const video = await createProcessingVideo(null);

    await enqueue(video.id);
    // Backoff 10 s + 20 s between the three attempts.
    const done = await waitForTerminal(video.id, 60000);

    expect(done.status).toBe(VideoStatus.FAILED);
    expect(done.failureReason).toBe('PROCESSING_ERROR');
    const job = await queue.getJob(video.id);
    expect(job?.attemptsMade).toBe(3);
  }, 90000);

  it('should leave a ready video and its thumbnail untouched when the job is redelivered', async () => {
    const video = await createProcessingVideo('mp4');
    await enqueue(video.id);
    const ready = await waitForTerminal(video.id);
    const thumbnailBefore = await s3Client.send(
      new HeadObjectCommand({ Bucket: bucket, Key: thumbnailKey(video.id) }),
    );
    const putSpy = jest.spyOn(storage, 'putObject');

    await module.get(VideoProcessor).process({
      data: { videoId: video.id },
    } as Job<ProcessVideoJobData>);

    const after = await videoRepository.findOneByOrFail({ id: video.id });
    const thumbnailAfter = await s3Client.send(
      new HeadObjectCommand({ Bucket: bucket, Key: thumbnailKey(video.id) }),
    );
    expect(putSpy).not.toHaveBeenCalled();
    expect(after).toEqual(ready);
    expect(thumbnailAfter.ETag).toBe(thumbnailBefore.ETag);
    expect(thumbnailAfter.LastModified).toEqual(thumbnailBefore.LastModified);
    putSpy.mockRestore();
  });
});
