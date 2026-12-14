import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import storageConfig from '../src/config/storage.config';
import {
  ProcessVideoJobData,
  VIDEO_PROCESSING_QUEUE,
} from '../src/queue/video-processing.contract';
import { STORAGE_INTERNAL_CLIENT } from '../src/storage/storage.constants';
import { sourceKey } from '../src/storage/storage-keys';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { emptyTestBucket } from '../src/test/storage';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import { createE2eApp, registerConfirmAndLogin } from './helpers/e2e-app';

interface ErrorBody {
  statusCode: number;
  error: string;
  message: string | string[];
}

interface UploadPartsBody {
  parts: { partNumber: number; url: string }[];
}

interface CompletedPart {
  partNumber: number;
  etag: string;
}

const VIDEO_SIZE = 70000000;
const PART_SIZE = 67108864;
const PART_BUFFERS: Record<number, Buffer<ArrayBuffer>> = {
  1: Buffer.alloc(PART_SIZE, 1),
  2: Buffer.alloc(VIDEO_SIZE - PART_SIZE, 2),
};

function bodyOf<T>(res: request.Response): T {
  return res.body as T;
}

describe('videos-upload-complete', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let throttlerStorage: ThrottlerStorageService;
  let s3Client: S3Client;
  let queue: Queue<ProcessVideoJobData>;
  const { bucket } = storageConfig();

  let ownerToken: string;
  let otherToken: string;
  let videoId: string;
  let allParts: CompletedPart[];

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = app.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    throttlerStorage = app.get<ThrottlerStorageService>(ThrottlerStorage);
    s3Client = app.get<S3Client>(STORAGE_INTERNAL_CLIENT);
    queue = app.get<Queue<ProcessVideoJobData>>(
      getQueueToken(VIDEO_PROCESSING_QUEUE),
    );
  });

  afterAll(async () => {
    await emptyTestBucket(s3Client, bucket);
    await queue.obliterate({ force: true });
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await emptyTestBucket(s3Client, bucket);
    await queue.obliterate({ force: true });
    throttlerStorage.storage.clear();
    ownerToken = (await registerConfirmAndLogin(app, 'owner@example.com'))
      .accessToken;
    otherToken = (await registerConfirmAndLogin(app, 'other@example.com'))
      .accessToken;

    videoId = await createVideo();
    allParts = await uploadParts(videoId, [1, 2]);
  });

  async function createVideo(): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        filename: 'clip.mp4',
        sizeBytes: VIDEO_SIZE,
        contentType: 'video/mp4',
      })
      .expect(201);
    return bodyOf<{ id: string }>(res).id;
  }

  async function uploadParts(
    id: string,
    partNumbers: number[],
  ): Promise<CompletedPart[]> {
    const res = await request(app.getHttpServer())
      .post(`/videos/${id}/upload/parts`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ partNumbers })
      .expect(200);
    const uploaded: CompletedPart[] = [];
    for (const part of bodyOf<UploadPartsBody>(res).parts) {
      const put = await fetch(part.url, {
        method: 'PUT',
        body: PART_BUFFERS[part.partNumber],
      });
      expect(put.status).toBe(200);
      uploaded.push({
        partNumber: part.partNumber,
        etag: put.headers.get('etag') ?? '',
      });
    }
    return uploaded;
  }

  function complete(id: string, parts: CompletedPart[], token = ownerToken) {
    return request(app.getHttpServer())
      .post(`/videos/${id}/upload/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts });
  }

  async function statusOf(id: string): Promise<VideoStatus> {
    return (await videoRepository.findOneByOrFail({ id })).status;
  }

  // 1. Upload completion

  it('completes-upload-and-returns-processing', async () => {
    const res = await complete(videoId, allParts);

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ id: videoId, status: 'processing' });
  });

  it('persists-processing-and-enqueues-job', async () => {
    const res = await complete(videoId, allParts);

    expect(res.status).toBe(202);
    expect(await statusOf(videoId)).toBe(VideoStatus.PROCESSING);
    const head = await s3Client.send(
      new HeadObjectCommand({ Bucket: bucket, Key: sourceKey(videoId) }),
    );
    expect(head.ContentLength).toBe(VIDEO_SIZE);
    const job = await queue.getJob(videoId);
    expect(job?.name).toBe('process-video');
    expect(job?.data).toEqual({ videoId });
  });

  it('rejects-size-mismatch-and-allows-retry', async () => {
    const secondId = await createVideo();
    const [part1] = await uploadParts(secondId, [1]);

    const mismatch = await complete(secondId, [part1]);

    expect(mismatch.status).toBe(422);
    expect(bodyOf<ErrorBody>(mismatch).error).toBe('UPLOAD_SIZE_MISMATCH');
    expect(await statusOf(secondId)).toBe(VideoStatus.DRAFT);
    expect(await queue.getJob(secondId)).toBeUndefined();

    const [part2] = await uploadParts(secondId, [2]);
    const retry = await complete(secondId, [part1, part2]);

    expect(retry.status).toBe(202);
    expect(retry.body).toEqual({ id: secondId, status: 'processing' });
  });

  // 2. Idempotency and ownership

  it('rejects-second-completion', async () => {
    const first = await complete(videoId, allParts);

    expect(first.status).toBe(202);

    const second = await complete(videoId, allParts);

    expect(second.status).toBe(409);
    expect(bodyOf<ErrorBody>(second).error).toBe('UPLOAD_NOT_IN_PROGRESS');
    const jobs = await queue.getJobs();
    expect(jobs.filter((job) => job.data.videoId === videoId)).toHaveLength(1);
  });

  it('hides-video-from-non-owner', async () => {
    const res = await complete(videoId, allParts, otherToken);

    expect(res.status).toBe(404);
    expect(bodyOf<ErrorBody>(res).error).toBe('VIDEO_NOT_FOUND');
    expect(await statusOf(videoId)).toBe(VideoStatus.DRAFT);
  });
});
