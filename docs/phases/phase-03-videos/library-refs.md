---
libs:
  bullmq:
    version: "6.7.12"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-12T01:08:45-03:00"
  "@nestjs/bullmq":
    version: "^11.0.5"
    context7_id: "/nestjs/docs.nestjs.com"
    fetched_at: "2026-12-12T01:08:45-03:00"
  "@aws-sdk/client-s3":
    version: "3.1184.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-12T01:08:45-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "3.1184.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-12T01:08:45-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-12T02:48:16-03:00"
---

# Library References — phase-03-videos

Distilled from Context7 for the surfaces this slice uses (TD-01, TD-03, TD-05, TD-12, TD-14). Versions respect the 7-day release-age policy (npm registry checked 2026-12-12): `bullmq` 6.7.12 (2026-12-03), `@nestjs/bullmq` 11.0.5 (2026-08-07; peers `@nestjs/common|core ^10 || ^11`, `bullmq ^3..^6`), `@aws-sdk/*` 3.1184.0 (2026-12-02).

### bullmq

Used by: TD-01 (queue), TD-12 (retry policy), TD-15 (test namespaces).

- **Retries + backoff** — retries only happen when `attempts` is set; without `backoff` they are immediate.

  ```typescript
  await queue.add('process-video', { videoId }, {
    jobId: videoId,                       // dedup: an existing id is not re-added
    attempts: 3,
    backoff: { type: 'exponential', delay: 10_000 }, // 10s, 20s
  });
  ```

- **Deduplication by `jobId`** — adding a job whose id already exists is a no-op. Caveat: if `removeOnComplete`/`removeOnFail` already removed the job, the same id can be added again (acceptable: DB status is authoritative, TD-01/TD-12).
- **Permanent failures** — throwing `UnrecoverableError` moves the job straight to `failed`, ignoring remaining `attempts`.

  ```typescript
  import { UnrecoverableError } from 'bullmq';
  throw new UnrecoverableError('UNSUPPORTED_FORMAT');
  ```

- **Auto-removal** — `removeOnComplete` / `removeOnFail` accept `boolean | number | { age?: seconds; count?: number; limit?: number }`, on the job options or the worker. Eviction is lazy (evaluated when another job finishes; no background timer).

  ```typescript
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 24 * 3600 },
  ```

- **Final-failure detection** — the worker `failed` event fires on every failed attempt; treat the failure as terminal when `job.attemptsMade >= (job.opts.attempts ?? 1)` or when the error is an `UnrecoverableError`, then persist `status = failed` + `failureReason` (TD-12).

### @nestjs/bullmq

Used by: TD-01 (producer in `VideosModule`), TD-08 (consumer in `WorkerModule`). Context7 served current docs (no version-11-specific index); the APIs below are unchanged across the 11.x line.

- **Root connection (async, config-driven)** — follow the project's `registerAs` + `ConfigType` convention instead of raw `ConfigService.get`:

  ```typescript
  BullModule.forRootAsync({
    imports: [ConfigModule],
    inject: [queueConfig.KEY],
    useFactory: (cfg: ConfigType<typeof queueConfig>) => ({
      connection: { host: cfg.host, port: cfg.port }, // host = Compose service name
      prefix: cfg.prefix,                             // TD-15 test namespace
    }),
  });
  BullModule.registerQueue({ name: 'video-processing' });
  ```

- **Producer** — `@InjectQueue('video-processing') private readonly queue: Queue`.
- **Consumer** — class decorated with `@Processor('video-processing')` extending `WorkerHost`, implementing `async process(job: Job<{ videoId: string }>)`; worker options (e.g. `concurrency`) go in the decorator's second argument.

  ```typescript
  @Processor('video-processing')
  export class VideoProcessor extends WorkerHost {
    async process(job: Job<{ videoId: string }>) { /* ffprobe + thumbnail */ }

    @OnWorkerEvent('failed')
    onFailed(job: Job, error: Error) { /* terminal check → mark failed */ }
  }
  ```

- **Events** — `@OnWorkerEvent(event)` inside the `@Processor` class (worker-level), or `@OnQueueEvent(event)` in a `QueueEventsHost` listener class (queue-level).

### @aws-sdk/client-s3

Used by: TD-03 (client topology), TD-05 (multipart), TD-10 (worker reads), TD-14 (GET objects).

- **Client against MinIO** — custom `endpoint` + `forcePathStyle: true` (bucket in the path, required for MinIO/service-name hosts). TD-03 uses two clients: the internal one for I/O (`http://minio:9000`) and a public-endpoint one used only to presign.

  ```typescript
  new S3Client({
    endpoint: cfg.internalEndpoint,
    region: cfg.region,
    forcePathStyle: true,
    credentials: { accessKeyId: cfg.accessKey, secretAccessKey: cfg.secretKey },
  });
  ```

- **Multipart commands (TD-05/TD-06)** — `CreateMultipartUploadCommand` (returns `UploadId`), `UploadPartCommand` (presigned per part), `ListPartsCommand` (resume + size check at `complete`), `CompleteMultipartUploadCommand` (`MultipartUpload: { Parts: [{ PartNumber, ETag }] }`, ascending part numbers), `AbortMultipartUploadCommand`. S3 limits: parts 5 MiB–5 GiB (last part may be smaller), at most 10,000 parts.
- **Response header overrides** — `GetObjectCommand` accepts `ResponseContentDisposition`, `ResponseContentType`, `ResponseCacheControl`, etc. They are honored **only on signed requests** (presigned URL or Authorization header), which fits TD-14's presigned download.

### @aws-sdk/s3-request-presigner

Used by: TD-05 (part URLs), TD-10 (worker internal URL), TD-14 (stream/download/thumbnail redirects).

- **`getSignedUrl(client, command, { expiresIn })`** — `expiresIn` is in seconds, default **900**; SigV4 presigned URLs max out at 7 days.

  ```typescript
  import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

  // TD-05 part URL (TTL 1h)
  await getSignedUrl(publicClient, new UploadPartCommand({ Bucket, Key, UploadId, PartNumber }), { expiresIn: 3600 });

  // TD-14 download (TTL 15 min)
  await getSignedUrl(publicClient, new GetObjectCommand({
    Bucket, Key,
    ResponseContentDisposition: `attachment; filename*=UTF-8''${encodeURIComponent(originalFilename)}`,
  }), { expiresIn: 900 });
  ```

- **Payload signing** — the presigner sets `X-Amz-Content-Sha256: UNSIGNED-PAYLOAD` and excludes `content-type` from signed headers, so the part body is not hash-verified by the signature. Integrity relies on the ETag returned per part (sent back at `complete`) plus the `ListParts` size check (TD-05 revision); `Content-MD5`/`Checksum*` would need `unhoistableHeaders` and are not required in Phase 03.
- **Host binding** — the URL is signed for the client's endpoint host; presign with the public-endpoint client (TD-03) so the host the client sees matches the signature.
