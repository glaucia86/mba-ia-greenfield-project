import { S3Client } from '@aws-sdk/client-s3';
import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication, INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import storageConfig from '../src/config/storage.config';
import {
  ProcessVideoJobData,
  VIDEO_PROCESSING_QUEUE,
} from '../src/queue/video-processing.contract';
import { STORAGE_INTERNAL_CLIENT } from '../src/storage/storage.constants';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { emptyTestBucket } from '../src/test/storage';
import { WorkerModule } from '../src/worker/worker.module';
import { createE2eApp, registerConfirmAndLogin } from './helpers/e2e-app';
import {
  createVideoFixtures,
  VideoFixture,
  VideoFixtures,
} from './helpers/video-fixtures';

interface VideoBody {
  id: string;
  public_id: string;
  status: 'draft' | 'processing' | 'ready' | 'failed';
  durationMs: number | null;
  failureReason: string | null;
  thumbnailUrl: string | null;
}

jest.setTimeout(120000);

function bodyOf<T>(res: request.Response): T {
  return res.body as T;
}

describe('videos-pipeline', () => {
  let app: INestApplication<App>;
  let worker: INestApplicationContext;
  let dataSource: DataSource;
  let queue: Queue<ProcessVideoJobData>;
  let s3Client: S3Client;
  let fixtures: VideoFixtures;
  let ownerToken: string;
  const { bucket } = storageConfig();

  beforeAll(async () => {
    fixtures = await createVideoFixtures();
    app = await createE2eApp();
    // The worker runs in-process against the same test bucket and queue
    // prefix (test/setup-test-env.ts), so a live dev worker never sees
    // these jobs.
    worker = await NestFactory.createApplicationContext(WorkerModule, {
      logger: ['error', 'warn'],
    });

    dataSource = app.get(DataSource);
    queue = app.get<Queue<ProcessVideoJobData>>(
      getQueueToken(VIDEO_PROCESSING_QUEUE),
    );
    s3Client = app.get<S3Client>(STORAGE_INTERNAL_CLIENT);

    await cleanAllTables(dataSource);
    await emptyTestBucket(s3Client, bucket);
    await queue.obliterate({ force: true });
    app.get<ThrottlerStorageService>(ThrottlerStorage).storage.clear();
    ownerToken = (await registerConfirmAndLogin(app, 'pipeline@example.com'))
      .accessToken;
  });

  afterEach(async () => {
    await dataSource.query('DELETE FROM "videos"');
    await emptyTestBucket(s3Client, bucket);
    await queue.obliterate({ force: true });
  });

  afterAll(async () => {
    await worker.close();
    await app.close();
  });

  function api() {
    return request(app.getHttpServer());
  }

  async function uploadAndComplete(
    fixture: VideoFixture,
  ): Promise<{ id: string; publicId: string }> {
    const created = await api()
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        filename: fixture.filename,
        sizeBytes: fixture.bytes.length,
        // The client always declares an allowlisted type; ffprobe decides.
        contentType: 'video/mp4',
      })
      .expect(201);
    const { id, public_id, partCount } = bodyOf<{
      id: string;
      public_id: string;
      partCount: number;
    }>(created);
    expect(partCount).toBe(fixture.parts.length);

    const partNumbers = fixture.parts.map((_, index) => index + 1);
    const signed = await api()
      .post(`/videos/${id}/upload/parts`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ partNumbers })
      .expect(200);
    const completed: { partNumber: number; etag: string }[] = [];
    for (const part of bodyOf<{
      parts: { partNumber: number; url: string }[];
    }>(signed).parts) {
      const put = await fetch(part.url, {
        method: 'PUT',
        body: new Uint8Array(fixture.parts[part.partNumber - 1]),
      });
      expect(put.status).toBe(200);
      completed.push({
        partNumber: part.partNumber,
        etag: put.headers.get('etag') ?? '',
      });
    }

    await api()
      .post(`/videos/${id}/upload/complete`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ parts: completed })
      .expect(202);
    return { id, publicId: public_id };
  }

  async function waitForTerminalStatus(
    id: string,
    timeoutMs = 60000,
  ): Promise<VideoBody> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const res = await api()
        .get(`/videos/${id}`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .expect(200);
      const video = bodyOf<VideoBody>(res);
      if (video.status === 'ready' || video.status === 'failed') {
        return video;
      }
      if (Date.now() > deadline) {
        throw new Error(
          `Video ${id} still ${video.status} after ${timeoutMs} ms`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  it('processes an uploaded mp4 to ready and streams it with Range', async () => {
    const { id, publicId } = await uploadAndComplete(fixtures.mp4);

    const video = await waitForTerminalStatus(id);

    expect(video.status).toBe('ready');
    expect(video.durationMs).toBeGreaterThanOrEqual(1900);
    expect(video.durationMs).toBeLessThanOrEqual(2100);
    expect(video.thumbnailUrl).not.toBeNull();

    const redirect = await api()
      .get(`/videos/${publicId}/stream`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .redirects(0)
      .expect(302);
    const ranged = await fetch(redirect.headers.location, {
      headers: { Range: 'bytes=0-1023' },
    });

    expect(ranged.status).toBe(206);
    const chunk = Buffer.from(await ranged.arrayBuffer());
    expect(chunk.length).toBe(1024);
    expect(chunk.equals(fixtures.mp4.bytes.subarray(0, 1024))).toBe(true);
  });

  it('fails an uploaded avi with UNSUPPORTED_FORMAT', async () => {
    const { id } = await uploadAndComplete(fixtures.avi);

    const video = await waitForTerminalStatus(id);

    expect(video.status).toBe('failed');
    expect(video.failureReason).toBe('UNSUPPORTED_FORMAT');
    expect(video.thumbnailUrl).toBeNull();
  });

  it('is consumed only by the in-process worker on the test queue prefix', async () => {
    const workers = await queue.getWorkers();

    expect(workers).toHaveLength(1);
  });
});
