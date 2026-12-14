# phase-03-videos — Progress

**Status:** completed
**SIs:** 13/13 completed

### SI-03.1 — Infra: serviços Compose de fila e storage e imagem com FFmpeg
- **Status:** completed
- **Tests:** no tests (Infra; ACs verified manually: valkey healthy + PONG, minio-init exit 0 and idempotent, both buckets listed, ffmpeg/ffprobe 5.1.9 in nestjs-api)
- **Observations:**
  - Images pinned by digest: `valkey/valkey:8-alpine`, `cgr.dev/chainguard/minio:latest`, `cgr.dev/chainguard/minio-client:latest-dev` (`minio/mc` no longer resolves; the `-dev` Chainguard variant ships `sh`, needed for the init retry loop).
  - MinIO has no healthcheck (the Chainguard image has no shell/curl); `minio-init` retries `mc alias set` up to 30 s instead, and `nestjs-api` waits on `minio-init` completing.
  - Published host ports 6379 (Valkey) and 9000/9001 (MinIO API/console) for local inspection; the app uses service names.
  - Git-Bash path conversion mangles `--entrypoint /bin/sh` in `docker compose run`; use `MSYS_NO_PATHCONV=1` for ad-hoc checks on Windows.

### SI-03.2 — Infra: dependências e namespaces de configuração `storage` e `queue`
- **Status:** completed
- **Tests:** 13 passing (`src/config/env.validation.integration-spec.ts`); tsc exit 0; `test/app.e2e-spec.ts` boots with the new config
- **Observations:**
  - `S3_ACCESS_KEY`, `S3_SECRET_KEY` and `S3_BUCKET` are required by Joi; endpoints, region and `QUEUE_*` have defaults. Dev uses the MinIO root credentials as the S3 key pair (local only).
  - `test/jest-e2e.json` has `rootDir: .` resolved relative to `test/`, so its setup entry is `<rootDir>/setup-test-env.ts`; the unit/integration config uses `<rootDir>/../test/setup-test-env.ts` (rootDir `src`).
  - `npm install` reports pre-existing audit advisories (not addressed — out of scope).

### SI-03.3 — Implementar `StorageModule` com clientes S3 interno e público
- **Status:** completed
- **Tests:** 8 passing (`src/storage/storage.service.integration-spec.ts`, `src/storage/storage.module.spec.ts`); tsc exit 0; eslint clean
- **Observations:**
  - Storage tests run against the real MinIO test bucket per `phase-03-videos/TD-15`; this diverges from the generic testing-guide advice (`references/external-systems.md` suggests a local-filesystem adapter) — the TD is authoritative for this project.
  - `StorageService` implements `OnModuleDestroy` and destroys both `S3Client`s so Jest and the app shut down without open sockets.
  - Public-vs-internal presign topology is verified by overriding `storageConfig.KEY` with a distinct `publicEndpoint`, because the test env intentionally sets both endpoints to the internal one.
  - Files written by the editor on Windows use CRLF; Prettier accepts CRLF here (`eslint --fix` normalized one long line).

### SI-03.4 — Criar entidade `Video` e migração `videos`
- **Status:** completed
- **Tests:** 10 passing (`video.entity.integration-spec.ts`, `migrations.integration-spec.ts`, `public-id.util.spec.ts`, `videos.module.spec.ts`); tsc exit 0; `migration:run` → `migration:revert` → `migration:run` verified on the dev DB
- **Observations:**
  - Migration `1797200812479-CreateVideos` was generated with `npm run migration:generate` from the entity, so TypeORM names match between synchronize-based suites and migrations; the entity pins `enumName: 'video_status'` and named indexes `IDX_videos_public_id` / `IDX_videos_channel_id`.
  - Fix attempt 1: `migrations.integration-spec.ts` dropped tables with parallel `CASCADE` queries, which deadlocked once `videos → channels` existed; replaced with single `DROP TABLE ... CASCADE` / `DROP TYPE ... CASCADE` statements. The failed first run had left the shared DB half-reset; the fixed spec restored it.
  - `cleanAllTables` (shared test helper) now deletes `videos` first, guarded by `to_regclass`, so suites that never load the `Video` entity keep working.
  - The migrations spec's revert test now targets the last migration (`CreateVideos`) instead of the auth tokens migration.
  - Tests print a pre-existing `pg` deprecation warning (`client.query()` while executing a query) — out of scope.

### SI-03.5 — Endpoint POST /videos (pré-cadastro do rascunho e início do multipart)
- **Status:** completed
- **Tests:** 29 passing (`videos.service.spec.ts` 9, `videos.service.integration-spec.ts` 2, `channels.service.integration-spec.ts` +2 `findByUserId`, `videos.module.spec.ts` 1, `test/videos-create.e2e-spec.ts` 5); tsc exit 0; eslint clean; `openapi-export.integration-spec.ts` and `swagger.e2e-spec.ts` still green
- **Observations:**
  - `ChannelsService.findByUserId` returns `Channel | null`; `VideosService.createDraft` treats a missing channel as an invariant violation (plain `Error` → 500) because every registered user gets a 1:1 channel and the Error Catalog has no code for it.
  - Public-id collisions are detected by the Postgres unique-violation code plus the `IDX_videos_public_id` constraint name (not by parsing `detail`), and drafts are written with `repository.insert` because the `id` is pre-generated (needed for the multipart key before the row exists).
  - Added the shared test helper `src/test/storage.ts` → `emptyTestBucket()`: deletes objects and aborts in-progress multipart uploads, and refuses to run against any bucket other than `S3_TEST_BUCKET`. Later SIs (03.6, 03.7, 03.11–03.13) can reuse it.
  - `videos.module.spec.ts` now loads `ConfigModule.forRoot(configModuleOptions)`, because `VideosModule` imports `StorageModule` (needs `storageConfig.KEY`).
  - The E2E spec clears `ThrottlerStorage` in `beforeEach` (same as `auth.e2e-spec.ts`) because register + confirm + login per test hit the global auth limit. The 12-request scenario still proves `@SkipThrottle()` works, since the counter starts fresh and the limit is 10.
  - `openapi.json`: `CreateVideoResponseDto` is fully documented through explicit `@ApiProperty`, but `CreateVideoDto` exports as an empty schema, like every existing request DTO. `openapi:export` runs through ts-node, where the Swagger CLI plugin does not run. This gap already existed before this SI and is out of scope; it is a candidate for a separate task.

### SI-03.6 — Endpoint POST /videos/{id}/upload/parts (URLs de parte sob demanda e retomada)
- **Status:** completed
- **Tests:** 15 passing (`videos.service.spec.ts` +8 for `findOwnedOrFail` / `getUploadParts`, `videos.service.integration-spec.ts` +1, `test/videos-upload-parts.e2e-spec.ts` 6); `videos-create.e2e-spec.ts` re-run green (5); tsc exit 0; eslint clean; `openapi-export.integration-spec.ts` and `swagger.e2e-spec.ts` still green
- **Observations:**
  - `findOwnedOrFail` resolves the caller's channel through `ChannelsService.findByUserId` and then queries `{ id, channel_id }`. A caller without a channel gets `VIDEO_NOT_FOUND`, the same as a non-owner, and no `videos` query runs.
  - Added `partCountFor()` and `PART_URL_TTL_SECONDS` to `videos.constants.ts`; `createDraft` now uses `partCountFor()` too, so both endpoints derive the part count the same way.
  - Extracted the shared E2E bootstrap to `test/helpers/e2e-app.ts` (`createE2eApp()` mirrors the `main.ts` pipe/filters; `registerConfirmAndLogin()` returns token, user id and channel id), and switched `videos-create.e2e-spec.ts` (SI-03.5, not yet committed) to it, so the next video E2E specs (03.7, 03.11, 03.12) don't copy it again. `auth.e2e-spec.ts` was left untouched.
  - Request DTO `RequestUploadPartsDto` still exports as an empty schema in `openapi.json` (same existing gap noted in SI-03.5); the response DTOs are fully documented with explicit `@ApiProperty`.

### SI-03.7 — Endpoint POST /videos/{id}/upload/complete e publicação do job de processamento
- **Status:** completed
- **Tests:** 15 passing (`videos.service.spec.ts` +8 for `completeUpload`, `videos.service.integration-spec.ts` +1 against real MinIO + Valkey, `videos.module.spec.ts` updated with the queue token, `test/videos-upload-complete.e2e-spec.ts` 5); the other video E2E specs re-run green (11); tsc exit 0; eslint clean; `openapi-export.integration-spec.ts` and `swagger.e2e-spec.ts` still green
- **Observations:**
  - Fix attempt 1: BullMQ 6 makes `ioredis` an optional peer dependency (`>=5.0.0`) and SI-03.2 did not install it, so the first run failed with "could not load the optional 'ioredis' package". Installed `ioredis@5.11.1` pinned exactly. 6.x was ruled out because `typeorm@0.3.28` declares `peerOptional ioredis ^5.0.4` (npm ERESOLVE), and `6.2.0` was published today anyway.
  - Added `src/queue/queue-root.module.ts` → `queueRootModule()` (the `BullModule.forRootAsync` connection + test prefix from `queueConfig`). It is used by `AppModule` and by the tests, and the SI-03.8 worker entrypoint can reuse it instead of repeating the connection setup.
  - The size check is slightly stricter than the plan's "sum of `listParts`": it adds up only the stored parts the client lists with a matching ETag (quotes ignored). If the client lists every stored part, the result is the same. Completing with a subset of parts, which would produce a truncated object, or with a wrong ETag, which would otherwise be an S3 500, now returns `422 UPLOAD_SIZE_MISMATCH` and the video stays `draft`.
  - `CompleteUploadDto` enforces unique `partNumber`s but not ascending order; `StorageService.completeMultipartUpload` already sorts the parts before calling S3.
  - Known edge cases, left as the plan specifies: (a) two concurrent `complete` calls can both pass the `draft` check, and the loser may fail in `CompleteMultipartUpload` with a 500 instead of 409. The conditional `UPDATE ... WHERE status = draft` plus `jobId = videoId` still guarantee a single transition and a single job. (b) If `queue.add` fails after the status update, the error propagates and the video stays `processing` with no job; recovering from that is not part of this phase.

### SI-03.8 — Infra: entrypoint do worker de vídeo e serviço Compose
- **Status:** completed
- **Tests:** 1 passing (`src/worker/worker.module.spec.ts`); `test/app.e2e-spec.ts` re-run green after the `AppModule` refactor; tsc exit 0; eslint clean. Manual ACs: `video-worker` starts the Nest context with no HTTP server (log `Video worker started`); `docker compose port video-worker 3000` → no mapping; with `S3_BUCKET` empty the worker fails with the same Joi error as the API (`"S3_BUCKET" is not allowed to be empty`)
- **Observations:**
  - Stop AC, accepted by the user: `docker compose stop video-worker` exits **1** with the planned dev command (`npm run start:worker:dev`). npm and the Nest CLI watcher die from SIGTERM; the same thing happens with the API's `npm run start:dev`. The worker process itself shuts down cleanly: `node dist/worker` as PID 1 with `enableShutdownHooks()` stops immediately with **exit 0**. The user chose to keep the planned dev command (hot reload) instead of wrapping it in a shell trap or dropping watch mode.
  - `WorkerModule` registers `TypeOrmModule.forFeature([Video, Channel, User])`, not only `Video` as the plan says. TypeORM needs the whole relation graph (`Video → Channel ↔ User`) to build metadata. The worker still uses only the `Video` repository.
  - The TypeORM root connection was moved from `AppModule` into `src/database/database-root.module.ts` → `databaseRootModule()`, so the API and the worker share the same factory ("mesma fábrica"). The worker also reuses `queueRootModule()` from SI-03.7.
  - `nest start --watch` in `nestjs-api` and `video-worker` compile into the same bind-mounted `dist/` (`deleteOutDir: true`). Starting one wipes `dist/` while the other is running; Nest has already loaded its modules, so nothing broke, but the two watchers share the output directory. Consider separate outDirs if this causes trouble (out of scope).
  - `docker compose up -d` now also starts `video-worker`; the first watch compile in the container takes ~4 min on the Windows bind mount.
  - Closing fix: `video-worker` now has `restart: unless-stopped`. On a fresh clone `node_modules` comes from the bind mount and does not exist yet, so the worker exited before `npm install` and never came back. Now it restarts until the dependencies exist. A manual `docker compose stop video-worker` still keeps it stopped.

### SI-03.9 — Implementar adaptadores de ffprobe e ffmpeg
- **Status:** completed
- **Tests:** 14 passing (`media-format.spec.ts` 6, `ffprobe.adapter.integration-spec.ts` 5, `thumbnail.adapter.integration-spec.ts` 3) with real ffprobe/ffmpeg 5.1.9; tsc exit 0; eslint clean
- **Observations:**
  - ffprobe errors are split in two. A non-zero exit becomes `CorruptFileError`, unless stderr shows a transport failure (`Connection refused`, `Server returned …`, `HTTP error`, DNS/network/I/O). Those, plus timeouts and spawn errors, are rethrown as plain errors, so an unreachable or expired presigned source URL stays retryable (`PROCESSING_ERROR` after 3 attempts) and is not marked permanently `CORRUPT_FILE`. A test covers this case (connection refused on `127.0.0.1:9`).
  - `CorruptFileError` is also raised when there is no video stream with codec and dimensions, or when no positive duration can be read (`format.duration`, falling back to the stream duration). The video-stream check runs before `classifyFormat`, so an audio-only file reports `CORRUPT_FILE`, as the plan says ("nenhum stream de vídeo").
  - The child-process call lives in `src/worker/media/exec-file.ts` (`runExecFile`: buffer output, timeout, 64 MiB `maxBuffer`), so both adapters build typed errors the same way. `MediaError` is a plain `Error` base class, not a `DomainException`, because worker failures never reach HTTP.
  - Added the shared test helper `src/test/media.ts` (`createMediaDir`, `generateTestMedia(dir, mp4|webm|avi|corrupt)`, `removeMediaDir`); it generates media with `ffmpeg -f lavfi`, with no committed binaries. SI-03.10 and SI-03.13 can reuse it.
  - The "captured at 0.2 s / 0 s" AC is checked through the exported `thumbnailPositionSeconds()` plus a real extraction that must return JPEG bytes (`FF D8`). The tests do not decode the frame to prove its timestamp.
  - `MediaModule` is not imported by `WorkerModule` yet; wiring it to the processor is SI-03.10.

### SI-03.10 — Implementar `VideoProcessor`: extração de metadados, thumbnail e falhas
- **Status:** completed
- **Tests:** 26 passing in this SI (`video.processor.spec.ts` 11, `video-processing.service.integration-spec.ts` 8, extra `video.processor.integration-spec.ts` 5, `worker.module.spec.ts` updated 1, `ffprobe.adapter.integration-spec.ts` +1 redaction); all 40 `src/worker` tests green; tsc exit 0; eslint clean
- **Observations:**
  - Added `src/worker/video.processor.integration-spec.ts`, which is not in the plan's test table. The listed unit/integration tests cannot show the job-level ACs (retry count, single attempt, real thumbnail, redelivery), and SI-03.13 only covers the happy path and avi. The new test runs `WorkerModule` against real Valkey (test prefix), the MinIO test bucket and ffmpeg, and checks every SI AC: mp4 → `ready` with metadata and a `thumbnail.jpg` stored as `image/jpeg`; webm declared as mp4 → `mimeType = video/webm` with `sizeBytes` unchanged; avi → `failed`/`UNSUPPORTED_FORMAT` with `attemptsMade = 1`; missing source (404) → 3 attempts (~30 s with the 10 s/20 s backoff) → `failed`/`PROCESSING_ERROR`; redelivering a `ready` job changes neither the row nor the thumbnail (same ETag/LastModified, no `putObject`).
  - Checked in the installed bullmq 6.7.12 source that `job.attemptsMade` is already incremented when the worker emits `failed`, so `attemptsMade >= opts.attempts` correctly detects the last attempt.
  - Every `VideoProcessingService` write is conditional on `status = processing` (`markReady` also clears `failureReason`). A late `failed` event can therefore never downgrade a `ready` video, and a redelivered job never rewrites a terminal one. `onFailed` catches and logs a `markFailed` error instead of rethrowing (worker event-handler context, as `nestjs-services` allows); `failed` events without a job (stalled path) are ignored.
  - Security fix found during this SI: ffprobe's stderr echoes the input URL, so the first run logged the full presigned source URL with its signature, and BullMQ also stored it in the job's `failedReason`. `ExecFileError` now replaces URL query strings with `?<redacted>`; a test in `ffprobe.adapter.integration-spec.ts` covers it.

### SI-03.11 — Endpoint GET /videos/{id} (status, metadados e thumbnail do dono)
- **Status:** completed
- **Tests:** 11 passing (`videos.service.spec.ts` +6 for `findOwnedDetail`, `test/videos-get.e2e-spec.ts` 5); tsc exit 0; eslint clean; `openapi-export.integration-spec.ts` and `swagger.e2e-spec.ts` still green
- **Observations:**
  - `findOwnedDetail` builds the response field by field from the API contract, so internal columns (`uploadId`, `channel_id`) never leak into the body. The thumbnail is presigned only for `ready` videos, against the public endpoint with a 3600 s TTL (`THUMBNAIL_URL_TTL_SECONDS`); `processing` and `failed` also return `thumbnailUrl: null` without calling storage.
  - `VideoResponseDto` documents nullable fields with explicit `@ApiProperty({ type, nullable: true })`, and `status` as a shared `VideoStatus` enum schema in `openapi.json`.
  - The E2E `ready` case seeds a minimal JPEG via `StorageService.putObject` as the spec says; the real thumbnail produced by the worker is covered by SI-03.10 (`video.processor.integration-spec.ts`) and SI-03.13.

### SI-03.12 — Endpoints GET /videos/{publicId}/stream e /download (redirect presignado)
- **Status:** completed
- **Tests:** 16 passing (`content-disposition.util.spec.ts` 5, `videos.service.spec.ts` +5 for `getStreamUrl` / `getDownloadUrl`, `test/videos-stream-download.e2e-spec.ts` 6); tsc exit 0; eslint clean; `openapi-export.integration-spec.ts` and `swagger.e2e-spec.ts` still green
- **Observations:**
  - Fix attempt 1: two test failures came from how I edited files in the shell, not from the logic. (a) The bash heredoc collapsed double backslashes to single ones, so the fallback regex lost the backslash in its `"`/`\`/`/` character class and the spec input lost the backslash before `c`; fixed with the edit tool. (b) A Python append wrote `í`/`é` in cp1252 instead of UTF-8 (the service test saw `U+FFFD`); fixed the bytes, and checked that no other new file under `src`/`test` has encoding damage.
  - `buildAttachmentDisposition` percent-encodes the UTF-8 bytes by hand against the RFC 5987 `attr-char` set, instead of using `encodeURIComponent`. That also encodes `'()*`, and a lone surrogate becomes U+FFFD instead of throwing `URIError` (which would be a 500). The ASCII `filename=` fallback removes diacritics (NFKD) and replaces quotes, slashes/backslashes, control characters (CR/LF, so no header injection) and other non-ASCII characters with `_`.
  - The routes use `@Redirect()` + `HttpRedirectResponse` (`{ url, statusCode: 302 }`) and `@Header('Cache-Control', 'no-store')`; the E2E confirms the header is present on the 302. `openapi.json` documents the 302 responses with `Location` and `Cache-Control` headers.
  - The `:publicId` path parameter has no format pipe: any id that is not one of the caller's `ready` videos (including malformed ones) gets `404 VIDEO_NOT_FOUND`, matching the contract, which lists no 400 for these routes.

### SI-03.13 — Verificar o pipeline ponta a ponta com worker in-process
- **Status:** completed
- **Tests:** 3 passing (`test/videos-pipeline.e2e-spec.ts`), run while the dev `video-worker` container was up; tsc exit 0; eslint clean
- **Observations:**
  - The suite boots `AppModule` (via `test/helpers/e2e-app.ts`) and, in the same process, `NestFactory.createApplicationContext(WorkerModule)`, both on the test bucket and queue prefix. It drives the real HTTP flow: `POST /videos` → `upload/parts` → presigned `PUT`s → `upload/complete` → poll `GET /videos/{id}`. The mp4 reaches `ready` (duration 1900–2100 ms, non-null `thumbnailUrl`), and the stream `Location` with `Range: bytes=0-1023` returns 206 with the file's first 1024 bytes. The avi, declared as `video/mp4`, ends `failed`/`UNSUPPORTED_FORMAT`.
  - Isolation AC (dev worker running): checked in two ways. (1) In the test, `queue.getWorkers()` on the test-prefixed queue reports exactly 1 worker, the in-process one. (2) By hand, I started the dev `video-worker` container (with the `VideoProcessor` from SI-03.10) before the run: the `UNSUPPORTED_FORMAT` log came from the Jest process, and the container logged no processing during the run. The container was stopped again afterwards, as it was before this SI.
  - `test/helpers/video-fixtures.ts` builds on the shared `src/test/media.ts` helper from SI-03.9 and splits each file into `PART_SIZE_BYTES` parts. The synthetic 2 s files are far below 64 MiB, so each upload is a single part; multi-part uploads with real ETags were already covered by `videos-upload-complete.e2e-spec.ts` (SI-03.7, 70 MB / 2 parts).
  - Cleanup follows the plan: `afterEach` deletes `videos` via `dataSource.query`, empties the test bucket and obliterates the test queue; `afterAll` closes the worker context and then the app.
  - Final verification, fix attempt 1: the first full `npm run test:e2e` failed (30/82) because `test/jest-e2e.json` has no in-band setting, so the 9 suites ran in parallel against the shared test database (`POST /auth/register` 500 from concurrent registration of the same emails). With 3 suites in Phase 02 this race never showed. Added `--runInBand` to the `test:e2e` script in `package.json`, so the script now does what `nestjs-project/CLAUDE.md` already said it did ("already configured"); the re-run passed 82/82.
