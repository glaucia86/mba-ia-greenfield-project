import { randomUUID } from 'node:crypto';
import { S3Client } from '@aws-sdk/client-s3';
import { INestApplication } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import storageConfig from '../src/config/storage.config';
import { STORAGE_INTERNAL_CLIENT } from '../src/storage/storage.constants';
import { thumbnailKey } from '../src/storage/storage-keys';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { emptyTestBucket } from '../src/test/storage';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import { generatePublicId } from '../src/videos/public-id.util';
import { createE2eApp, registerConfirmAndLogin } from './helpers/e2e-app';

interface ErrorBody {
  statusCode: number;
  error: string;
  message: string | string[];
}

interface VideoBody {
  id: string;
  status: string;
  originalFilename: string;
  sizeBytes: number;
  mimeType: string;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  failureReason: string | null;
  thumbnailUrl: string | null;
}

// Minimal JPEG (SOI + APP0 header + EOI) — enough for storage/content-type checks.
const JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff,
  0xd9,
]);

function bodyOf<T>(res: request.Response): T {
  return res.body as T;
}

describe('videos-get', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let throttlerStorage: ThrottlerStorageService;
  let storage: StorageService;
  let s3Client: S3Client;
  const { bucket } = storageConfig();

  let ownerToken: string;
  let ownerChannelId: string;
  let otherToken: string;

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = app.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    throttlerStorage = app.get<ThrottlerStorageService>(ThrottlerStorage);
    storage = app.get(StorageService);
    s3Client = app.get<S3Client>(STORAGE_INTERNAL_CLIENT);
  });

  afterAll(async () => {
    await emptyTestBucket(s3Client, bucket);
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await emptyTestBucket(s3Client, bucket);
    throttlerStorage.storage.clear();
    const owner = await registerConfirmAndLogin(app, 'owner@example.com');
    ownerToken = owner.accessToken;
    ownerChannelId = owner.channelId;
    otherToken = (await registerConfirmAndLogin(app, 'other@example.com'))
      .accessToken;
  });

  function seedVideo(overrides: Partial<Video>): Promise<Video> {
    return videoRepository.save(
      videoRepository.create({
        id: randomUUID(),
        public_id: generatePublicId(),
        channel_id: ownerChannelId,
        title: 'clip',
        status: VideoStatus.DRAFT,
        originalFilename: 'clip.mp4',
        sizeBytes: 1024,
        mimeType: 'video/mp4',
        uploadId: 'upload-id',
        ...overrides,
      }),
    );
  }

  async function createDraft(): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        filename: 'Minhas Férias.mp4',
        sizeBytes: 134217729,
        contentType: 'video/mp4',
      })
      .expect(201);
    return bodyOf<{ id: string }>(res).id;
  }

  function getVideo(id: string, token = ownerToken) {
    return request(app.getHttpServer())
      .get(`/videos/${id}`)
      .set('Authorization', `Bearer ${token}`);
  }

  // 1. Owner view by status

  it('returns-metadata-and-thumbnail-when-ready', async () => {
    const video = await seedVideo({
      status: VideoStatus.READY,
      durationMs: 2000,
      width: 320,
      height: 240,
      videoCodec: 'h264',
      audioCodec: 'aac',
    });
    await storage.putObject(thumbnailKey(video.id), JPEG_BYTES, 'image/jpeg');

    expect(await videoRepository.existsBy({ id: video.id })).toBe(true);

    const res = await getVideo(video.id);

    expect(res.status).toBe(200);
    const body = bodyOf<VideoBody>(res);
    expect(body).toMatchObject({
      status: 'ready',
      durationMs: 2000,
      width: 320,
      height: 240,
      videoCodec: 'h264',
      audioCodec: 'aac',
      failureReason: null,
    });
    expect(body.thumbnailUrl).not.toBeNull();

    const thumbnail = await fetch(body.thumbnailUrl as string);
    expect(thumbnail.status).toBe(200);
    expect(thumbnail.headers.get('content-type')).toBe('image/jpeg');
  });

  it('returns-nulls-for-draft', async () => {
    const id = await createDraft();

    const res = await getVideo(id);

    expect(res.status).toBe(200);
    expect(bodyOf<VideoBody>(res)).toMatchObject({
      status: 'draft',
      thumbnailUrl: null,
      durationMs: null,
      width: null,
      height: null,
      videoCodec: null,
      audioCodec: null,
      originalFilename: 'Minhas Férias.mp4',
      sizeBytes: 134217729,
      mimeType: 'video/mp4',
    });
  });

  it('exposes-failure-reason-when-failed', async () => {
    const video = await seedVideo({
      status: VideoStatus.FAILED,
      failureReason: 'UNSUPPORTED_FORMAT',
    });

    const res = await getVideo(video.id);

    expect(res.status).toBe(200);
    expect(bodyOf<VideoBody>(res)).toMatchObject({
      status: 'failed',
      failureReason: 'UNSUPPORTED_FORMAT',
      thumbnailUrl: null,
    });
  });

  // 2. Access control and validation

  it('hides-video-from-non-owner', async () => {
    const id = await createDraft();

    const res = await getVideo(id, otherToken);

    expect(res.status).toBe(404);
    expect(bodyOf<ErrorBody>(res).error).toBe('VIDEO_NOT_FOUND');
  });

  it('rejects-malformed-id', async () => {
    const res = await getVideo('not-a-uuid');

    expect(res.status).toBe(400);
    expect(bodyOf<ErrorBody>(res).error).toBe('VALIDATION_ERROR');
  });
});
