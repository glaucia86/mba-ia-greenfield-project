import { randomUUID } from 'crypto';
import {
  DeleteObjectsCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { configModuleOptions } from '../config/config-module.options';
import storageConfig from '../config/storage.config';
import { STORAGE_INTERNAL_CLIENT } from './storage.constants';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

const MIB = 1024 * 1024;
const runPrefix = `storage-spec/${randomUUID()}`;

async function emptyPrefix(client: S3Client, bucket: string): Promise<void> {
  const listed = await client.send(
    new ListObjectsV2Command({ Bucket: bucket, Prefix: runPrefix }),
  );
  const objects = (listed.Contents ?? []).map((item) => ({ Key: item.Key }));
  if (objects.length > 0) {
    await client.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: objects },
      }),
    );
  }
}

describe('StorageService (integration, MinIO test bucket)', () => {
  let module: TestingModule;
  let storage: StorageService;
  let rawClient: S3Client;
  const bucket = storageConfig().bucket;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot(configModuleOptions), StorageModule],
    }).compile();
    storage = module.get(StorageService);
    rawClient = module.get<S3Client>(STORAGE_INTERNAL_CLIENT);
  });

  afterAll(async () => {
    await emptyPrefix(rawClient, bucket);
    await module.close();
  });

  it('should run a full multipart round-trip through presigned part URLs', async () => {
    const key = `${runPrefix}/multipart/source`;
    const part1 = Buffer.alloc(5 * MIB, 1);
    const part2 = Buffer.alloc(1024, 2);

    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const url1 = await storage.presignUploadPart(key, uploadId, 1, 3600);
    const url2 = await storage.presignUploadPart(key, uploadId, 2, 3600);
    const put1 = await fetch(url1, { method: 'PUT', body: part1 });
    const put2 = await fetch(url2, { method: 'PUT', body: part2 });
    expect(put1.status).toBe(200);
    expect(put2.status).toBe(200);

    const parts = await storage.listParts(key, uploadId);
    expect(parts).toEqual([
      { partNumber: 1, etag: put1.headers.get('etag'), size: part1.length },
      { partNumber: 2, etag: put2.headers.get('etag'), size: part2.length },
    ]);

    await storage.completeMultipartUpload(
      key,
      uploadId,
      parts.map(({ partNumber, etag }) => ({ partNumber, etag })).reverse(),
    );
    const head = await rawClient.send(
      new HeadObjectCommand({ Bucket: bucket, Key: key }),
    );
    expect(head.ContentLength).toBe(part1.length + part2.length);
  });

  it('should serve Range requests with 206 through a presigned GET', async () => {
    const key = `${runPrefix}/range/source`;
    const body = Buffer.from(
      Array.from({ length: 4096 }, (_, index) => index % 256),
    );
    await storage.putObject(key, body, 'video/mp4');

    const url = await storage.presignGetObject(key, 3600, {
      endpoint: 'internal',
    });
    const response = await fetch(url, { headers: { Range: 'bytes=0-99' } });
    const bytes = Buffer.from(await response.arrayBuffer());

    expect(response.status).toBe(206);
    expect(bytes.length).toBe(100);
    expect(bytes.equals(body.subarray(0, 100))).toBe(true);
  });

  it('should return the requested Content-Disposition on a presigned GET', async () => {
    const key = `${runPrefix}/download/source`;
    await storage.putObject(key, Buffer.from('payload'), 'video/mp4');
    const disposition = `attachment; filename="clip.mp4"; filename*=UTF-8''V%C3%ADdeo.mp4`;

    const url = await storage.presignGetObject(key, 900, {
      endpoint: 'internal',
      contentDisposition: disposition,
    });
    const response = await fetch(url);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe(disposition);
  });

  it('should remove the upload on abortMultipartUpload', async () => {
    const key = `${runPrefix}/abort/source`;
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

    await storage.abortMultipartUpload(key, uploadId);

    await expect(storage.listParts(key, uploadId)).rejects.toMatchObject({
      name: 'NoSuchUpload',
    });
  });
});

describe('StorageService (presign endpoint topology)', () => {
  const publicEndpoint = 'http://public.example.test:9000';
  let module: TestingModule;
  let storage: StorageService;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot(configModuleOptions), StorageModule],
    })
      .overrideProvider(storageConfig.KEY)
      .useValue({ ...storageConfig(), publicEndpoint })
      .compile();
    storage = module.get(StorageService);
  });

  afterAll(async () => {
    await module.close();
  });

  it('should sign part URLs against the public endpoint', async () => {
    const url = await storage.presignUploadPart('any/key', 'upload-id', 1, 60);
    expect(new URL(url).host).toBe(new URL(publicEndpoint).host);
  });

  it('should sign internal GET URLs against the internal endpoint', async () => {
    const url = await storage.presignGetObject('any/key', 60, {
      endpoint: 'internal',
    });
    expect(new URL(url).host).toBe(new URL(storageConfig().endpoint).host);
  });

  it('should sign public GET URLs against the public endpoint', async () => {
    const url = await storage.presignGetObject('any/key', 60, {
      endpoint: 'public',
    });
    expect(new URL(url).host).toBe(new URL(publicEndpoint).host);
  });
});
