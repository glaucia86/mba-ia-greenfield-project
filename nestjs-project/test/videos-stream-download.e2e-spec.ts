import { randomBytes, randomUUID } from 'node:crypto';
import { S3Client } from '@aws-sdk/client-s3';
import { INestApplication } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import storageConfig from '../src/config/storage.config';
import { STORAGE_INTERNAL_CLIENT } from '../src/storage/storage.constants';
import { sourceKey } from '../src/storage/storage-keys';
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

const SOURCE_BYTES = randomBytes(4096);

function bodyOf<T>(res: request.Response): T {
  return res.body as T;
}

describe('videos-stream-download', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let throttlerStorage: ThrottlerStorageService;
  let storage: StorageService;
  let s3Client: S3Client;
  const { bucket, publicEndpoint } = storageConfig();

  let ownerToken: string;
  let otherToken: string;
  let video: Video;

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
    otherToken = (await registerConfirmAndLogin(app, 'other@example.com'))
      .accessToken;

    video = await videoRepository.save(
      videoRepository.create({
        id: randomUUID(),
        public_id: generatePublicId(),
        channel_id: owner.channelId,
        title: 'Vídeo de Férias',
        status: VideoStatus.READY,
        originalFilename: 'Vídeo de Férias.mp4',
        sizeBytes: SOURCE_BYTES.length,
        mimeType: 'video/mp4',
        uploadId: 'upload-id',
        durationMs: 2000,
        width: 320,
        height: 240,
        videoCodec: 'h264',
        audioCodec: 'aac',
      }),
    );
    await storage.putObject(sourceKey(video.id), SOURCE_BYTES, 'video/mp4');
  });

  function getRoute(
    route: 'stream' | 'download',
    token: string | null = ownerToken,
  ) {
    const req = request(app.getHttpServer()).get(
      `/videos/${video.public_id}/${route}`,
    );
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.redirects(0);
  }

  // 1. Streaming

  it('redirects-owner-to-presigned-stream', async () => {
    const res = await getRoute('stream');

    expect(res.status).toBe(302);
    const location = new URL(res.headers.location);
    expect(location.host).toBe(new URL(publicEndpoint).host);
    expect(location.pathname).toBe(`/${bucket}/${sourceKey(video.id)}`);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('storage-serves-range-requests', async () => {
    const res = await getRoute('stream');

    const ranged = await fetch(res.headers.location, {
      headers: { Range: 'bytes=0-99' },
    });

    expect(ranged.status).toBe(206);
    const body = Buffer.from(await ranged.arrayBuffer());
    expect(body.length).toBe(100);
    expect(body.equals(SOURCE_BYTES.subarray(0, 100))).toBe(true);
  });

  // 2. Download

  it('download-sets-attachment-with-original-filename', async () => {
    const res = await getRoute('download');

    expect(res.status).toBe(302);
    expect(res.headers['cache-control']).toBe('no-store');

    const file = await fetch(res.headers.location);

    expect(file.status).toBe(200);
    const disposition = file.headers.get('content-disposition') ?? '';
    expect(disposition.startsWith('attachment')).toBe(true);
    expect(disposition).toContain(
      "filename*=UTF-8''V%C3%ADdeo%20de%20F%C3%A9rias.mp4",
    );
  });

  // 3. Access control

  it('hides-video-not-ready', async () => {
    await videoRepository.update(video.id, {
      status: VideoStatus.PROCESSING,
    });

    const res = await getRoute('stream');

    expect(res.status).toBe(404);
    expect(bodyOf<ErrorBody>(res).error).toBe('VIDEO_NOT_FOUND');
  });

  it('hides-video-from-non-owner', async () => {
    const stream = await getRoute('stream', otherToken);
    const download = await getRoute('download', otherToken);

    expect(stream.status).toBe(404);
    expect(bodyOf<ErrorBody>(stream).error).toBe('VIDEO_NOT_FOUND');
    expect(download.status).toBe(404);
    expect(bodyOf<ErrorBody>(download).error).toBe('VIDEO_NOT_FOUND');
  });

  it('requires-authentication', async () => {
    const stream = await getRoute('stream', null);
    const download = await getRoute('download', null);

    expect(stream.status).toBe(401);
    expect(download.status).toBe(401);
  });
});
