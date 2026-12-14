import { S3Client } from '@aws-sdk/client-s3';
import { INestApplication } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import storageConfig from '../src/config/storage.config';
import { STORAGE_INTERNAL_CLIENT } from '../src/storage/storage.constants';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { emptyTestBucket } from '../src/test/storage';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import { createE2eApp, registerConfirmAndLogin } from './helpers/e2e-app';

interface ErrorBody {
  statusCode: number;
  error: string;
  message: string | string[];
}

interface CreateVideoBody {
  id: string;
  public_id: string;
  uploadId: string;
  partSize: number;
  partCount: number;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function bodyOf<T>(res: request.Response): T {
  return res.body as T;
}

describe('videos-create', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let throttlerStorage: ThrottlerStorageService;
  let s3Client: S3Client;
  const bucket = storageConfig().bucket;

  let accessToken: string;
  let channelId: string;

  beforeAll(async () => {
    app = await createE2eApp();

    dataSource = app.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    throttlerStorage = app.get<ThrottlerStorageService>(ThrottlerStorage);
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
    ({ accessToken, channelId } = await registerConfirmAndLogin(
      app,
      'uploader@example.com',
    ));
  });

  function postVideo(body: object, token: string | null = accessToken) {
    const req = request(app.getHttpServer()).post('/videos');
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send(body);
  }

  // 1. Draft pre-registration

  it('creates-draft-and-returns-upload-session', async () => {
    const res = await postVideo({
      filename: 'Minhas Férias.mp4',
      sizeBytes: 134217729,
      contentType: 'video/mp4',
    });

    expect(res.status).toBe(201);
    const body = bodyOf<CreateVideoBody>(res);
    expect(body.id).toMatch(UUID_PATTERN);
    expect(body.public_id).toMatch(/^[A-Za-z0-9_-]{11}$/);
    expect(typeof body.uploadId).toBe('string');
    expect(body.uploadId.length).toBeGreaterThan(0);
    expect(body.partSize).toBe(67108864);
    expect(body.partCount).toBe(3);

    const row = await videoRepository.findOneByOrFail({ id: body.id });
    expect(row).toMatchObject({
      status: VideoStatus.DRAFT,
      channel_id: channelId,
      title: 'Minhas Férias',
      originalFilename: 'Minhas Férias.mp4',
      sizeBytes: 134217729,
      mimeType: 'video/mp4',
      uploadId: body.uploadId,
    });
  });

  // 2. Validation and authentication

  it('rejects-size-above-10-gib', async () => {
    const res = await postVideo({
      filename: 'big.mp4',
      sizeBytes: 10737418241,
      contentType: 'video/mp4',
    });

    expect(res.status).toBe(400);
    expect(bodyOf<ErrorBody>(res).error).toBe('VALIDATION_ERROR');
    expect(await videoRepository.count()).toBe(0);
  });

  it('rejects-content-type-outside-allowlist', async () => {
    const res = await postVideo({
      filename: 'clip.avi',
      sizeBytes: 1024,
      contentType: 'video/x-msvideo',
    });

    expect(res.status).toBe(400);
    expect(bodyOf<ErrorBody>(res).error).toBe('VALIDATION_ERROR');
  });

  it('requires-authentication', async () => {
    const res = await postVideo(
      { filename: 'clip.mp4', sizeBytes: 1024, contentType: 'video/mp4' },
      null,
    );

    expect(res.status).toBe(401);
    expect(await videoRepository.count()).toBe(0);
  });

  // 3. Throttling exemption

  it('is-not-throttled-by-auth-limit', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await postVideo({
        filename: `clip-${i}.mp4`,
        sizeBytes: 1024,
        contentType: 'video/mp4',
      });
      statuses.push(res.status);
    }

    expect(statuses).toEqual(Array<number>(12).fill(201));
    expect(statuses).not.toContain(429);
  });
});
