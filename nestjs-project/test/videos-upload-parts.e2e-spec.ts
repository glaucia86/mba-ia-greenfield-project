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

interface UploadPartsBody {
  parts: { partNumber: number; url: string }[];
  uploadedParts: { partNumber: number; etag: string; size: number }[];
}

const PART_SIZE = 67108864;

function bodyOf<T>(res: request.Response): T {
  return res.body as T;
}

describe('videos-upload-parts', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let throttlerStorage: ThrottlerStorageService;
  let s3Client: S3Client;
  const { bucket, publicEndpoint } = storageConfig();

  let ownerToken: string;
  let otherToken: string;
  let videoId: string;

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
    ownerToken = (await registerConfirmAndLogin(app, 'owner@example.com'))
      .accessToken;
    otherToken = (await registerConfirmAndLogin(app, 'other@example.com'))
      .accessToken;

    const created = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        filename: 'clip.mp4',
        sizeBytes: 134217729,
        contentType: 'video/mp4',
      })
      .expect(201);
    videoId = bodyOf<{ id: string }>(created).id;
  });

  function requestParts(body: object, token = ownerToken) {
    return request(app.getHttpServer())
      .post(`/videos/${videoId}/upload/parts`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);
  }

  // 1. Part URL signing and resume

  it('signs-requested-part-urls', async () => {
    const res = await requestParts({ partNumbers: [1, 2] });

    expect(res.status).toBe(200);
    const body = bodyOf<UploadPartsBody>(res);
    expect(body.parts.map((part) => part.partNumber)).toEqual([1, 2]);
    for (const part of body.parts) {
      expect(new URL(part.url).host).toBe(new URL(publicEndpoint).host);
    }
    expect(body.uploadedParts).toEqual([]);
  });

  it('lists-uploaded-parts-for-resume', async () => {
    const first = await requestParts({ partNumbers: [1] });
    const put = await fetch(bodyOf<UploadPartsBody>(first).parts[0].url, {
      method: 'PUT',
      body: Buffer.alloc(PART_SIZE, 1),
    });
    const etag = put.headers.get('etag');

    expect(put.status).toBe(200);
    expect(etag).toBeTruthy();

    const second = await requestParts({ partNumbers: [2] });

    expect(second.status).toBe(200);
    expect(bodyOf<UploadPartsBody>(second).uploadedParts).toContainEqual({
      partNumber: 1,
      etag,
      size: PART_SIZE,
    });
  });

  // 2. Ownership, state and validation

  it('hides-video-from-non-owner', async () => {
    const res = await requestParts({ partNumbers: [1] }, otherToken);

    expect(res.status).toBe(404);
    expect(bodyOf<ErrorBody>(res).error).toBe('VIDEO_NOT_FOUND');
  });

  it('rejects-part-number-above-part-count', async () => {
    const res = await requestParts({ partNumbers: [4] });

    expect(res.status).toBe(400);
    expect(bodyOf<ErrorBody>(res).error).toBe('INVALID_PART_NUMBER');
  });

  it('rejects-video-not-in-draft', async () => {
    await videoRepository.update(videoId, { status: VideoStatus.PROCESSING });
    const row = await videoRepository.findOneByOrFail({ id: videoId });

    expect(row.status).toBe(VideoStatus.PROCESSING);

    const res = await requestParts({ partNumbers: [1] });

    expect(res.status).toBe(409);
    expect(bodyOf<ErrorBody>(res).error).toBe('UPLOAD_NOT_IN_PROGRESS');
  });

  it('rejects-more-than-100-part-numbers', async () => {
    const partNumbers = Array.from({ length: 101 }, (_, i) => i + 1);

    const res = await requestParts({ partNumbers });

    expect(res.status).toBe(400);
    expect(bodyOf<ErrorBody>(res).error).toBe('VALIDATION_ERROR');
  });
});
