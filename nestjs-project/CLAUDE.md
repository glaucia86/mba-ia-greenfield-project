# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **Valkey (queue):** `docker compose exec valkey valkey-cli ping` — expect `PONG`
- **MinIO (object storage):** `docker compose ps -a minio-init` — expect `Exited (0)` (it creates the `S3_BUCKET` and `S3_TEST_BUCKET` buckets once MinIO answers)

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

`docker compose up -d` also starts the `video-worker` service, which runs `npm run start:worker:dev` on its own (the `nestjs-api` container only idles until you run a command in it). The first watch compile on a Windows bind mount takes a few minutes. If the worker is not needed, stop it with `docker compose stop video-worker`.

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

Services:
- `nestjs-api` — NestJS API, port `3000`
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `mailpit` — SMTP `1025`, web UI `8025`
- `valkey` — Valkey 8 (Redis-compatible) backing the BullMQ queue, port `6379`
- `minio` — S3-compatible object storage, API `9000`, console `9001` (root credentials from `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD`)
- `minio-init` — one-shot job that creates the buckets; `nestjs-api` and `video-worker` wait for it to complete
- `video-worker` — video processing worker (same image as the API, no HTTP port)

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Check container logs
docker compose logs nestjs-api
docker compose logs db

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/ (dist/main.js + dist/worker.js)
npm run start:prod                       # Run compiled build
npm run start:worker:dev                 # Video worker in watch mode (what the video-worker service runs)
npm run start:worker:prod                # Run the compiled worker (node dist/worker)

npm test                                 # Unit tests
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (always with --runInBand)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
```

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database, the MinIO test bucket and the test queue prefix. They **must** run serially: the unit/integration Jest config sets `"maxWorkers": 1` (so `npm test`, `test:cov` and `test:watch` are serial as written) and `test:e2e` passes `--runInBand`:

```bash
docker compose exec nestjs-api npm test         # already serial (maxWorkers: 1)
docker compose exec nestjs-api npm run test:e2e   # already configured
```

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `CLAUDE.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles: ["dotenv/config"]` — without this, `.env` is not loaded inside the Jest process. `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`, breaking container-to-container DNS.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.
- `maxWorkers: 1` — runs the unit/integration suites one at a time. In parallel they race on the shared test database, bucket and queue (verified: plain `npm test` failed 4 tests before this setting).

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module
- The video worker is a second entrypoint (`src/worker.ts` → `WorkerModule`), not part of `AppModule`. Both share the root connections from `databaseRootModule()` (`src/database/database-root.module.ts`) and `queueRootModule()` (`src/queue/queue-root.module.ts`)

## Videos (Phase 03)

Upload, processing and delivery of videos. Plan and decisions: `docs/phases/phase-03-videos/` and `docs/decisions/technical-decisions-phase-03-videos.md`.

### Layout

- `src/videos/` — `VideosModule`: `Video` entity (`videos` table, migration `src/database/migrations/1797200812479-CreateVideos.ts`, `ManyToOne` to `Channel`), `VideosController`, `VideosService`, DTOs, limits in `videos.constants.ts`
- `src/storage/` — `StorageModule` / `StorageService` (AWS SDK v3 S3 client): multipart upload, presigned URLs, `putObject`. Object keys come from `storage-keys.ts`: `videos/{id}/source` and `videos/{id}/thumbnail.jpg`
- `src/queue/` — `queueRootModule()` (BullMQ connection to Valkey) and the job contract in `video-processing.contract.ts`
- `src/worker/` — `WorkerModule`, `VideoProcessor` (BullMQ `WorkerHost`), `VideoProcessingService` (the worker's only writer on `videos`), and `media/` (ffprobe / ffmpeg adapters run through `child_process.execFile`; FFmpeg is installed in `Dockerfile.dev`)

### Endpoints

All routes need a JWT (global guard) and only work on the caller's own videos. A video that does not exist or belongs to another channel returns `404 VIDEO_NOT_FOUND`. `VideosController` uses `@SkipThrottle()` because the throttler guard registered by `AuthModule` is global.

| Method | Route | Status | Purpose |
|---|---|---|---|
| POST | `/videos` | 201 | Creates the `draft` row and starts the S3 multipart upload. Body: `filename`, `sizeBytes` (up to 10 GiB), `contentType` (`video/mp4` or `video/webm`). Returns `id`, `public_id`, `uploadId`, `partSize` (64 MiB) and `partCount` |
| POST | `/videos/:id/upload/parts` | 200 | Body `partNumbers` (up to 100 per call). Returns presigned `PUT` URLs (1 h) and the parts already stored, so an interrupted upload can resume |
| POST | `/videos/:id/upload/complete` | 202 | Body `parts` (`partNumber` + `etag`). Checks that the stored parts add up to `sizeBytes` (`422 UPLOAD_SIZE_MISMATCH` otherwise), completes the multipart upload, sets the video to `processing` and enqueues the job |
| GET | `/videos/:id` | 200 | Status, metadata, `failureReason`, and a presigned `thumbnailUrl` (only when `ready`) |
| GET | `/videos/:publicId/stream` | 302 | Redirects to a presigned `GET` URL (1 h). The storage serves it with HTTP Range (`206 Partial Content`) |
| GET | `/videos/:publicId/download` | 302 | Redirects to a presigned `GET` URL (15 min) with `Content-Disposition: attachment` and the original filename |

The video bytes never pass through the API: the client sends each part straight to storage and plays the video from storage. Stream and download only resolve `ready` videos and send `Cache-Control: no-store`. Other error codes: `UPLOAD_NOT_IN_PROGRESS` (409, video is no longer `draft`) and `INVALID_PART_NUMBER` (400).

### Unique URL

`public_id` is an 11-character base64url string from 8 random bytes (`public-id.util.ts`), backed by the unique index `IDX_videos_public_id`. On a collision, `VideosService` generates a new id and tries the insert again, up to 3 attempts in total.

### Status lifecycle and worker

`draft` → (`upload/complete`) → `processing` → `ready` | `failed`

- The `process-video` job on the `video-processing` queue carries `{ videoId }` with `jobId = videoId`, 3 attempts and exponential backoff (10 s base).
- The worker runs ffprobe on a presigned internal URL to read duration, dimensions, codecs and the real container (`mp4`/`mov` → `video/mp4`; `webm` with VP8/VP9/AV1 → `video/webm`). It then extracts one JPEG frame at about 10% of the duration (the first frame when shorter than 1 s), stores it as the thumbnail and sets the video to `ready`.
- `failureReason`: `UNSUPPORTED_FORMAT` and `CORRUPT_FILE` are permanent (BullMQ `UnrecoverableError`, no retry). Any other error is retried and, after the last attempt, becomes `PROCESSING_ERROR`.
- Every worker write is conditional on `status = processing`, so a redelivered or late job never overwrites a terminal video.
- MinIO expires multipart uploads left unfinished for 24 h (`MINIO_API_STALE_UPLOADS_EXPIRY`).

### Configuration

- Storage (`storage.config.ts`): `S3_ENDPOINT` (internal, `http://minio:9000`), `S3_PUBLIC_ENDPOINT` (the host the client reaches; signs the part, thumbnail, stream and download URLs), `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`
- Queue (`queue.config.ts`): `QUEUE_HOST` (`valkey`), `QUEUE_PORT`, `QUEUE_PREFIX`

### Testing videos

- `test/setup-test-env.ts` (in both Jest configs) points tests at `S3_TEST_BUCKET` and `QUEUE_TEST_PREFIX` and signs URLs against the internal endpoint, so tests never touch dev objects and a running `video-worker` never consumes test jobs.
- Storage, queue and media tests use the real MinIO, Valkey and ffmpeg from Compose. Shared helpers: `src/test/storage.ts` (`emptyTestBucket`), `src/test/media.ts` (generates test media with `ffmpeg -f lavfi`, no committed binaries), `test/helpers/e2e-app.ts` and `test/helpers/video-fixtures.ts`.
- `test/videos-pipeline.e2e-spec.ts` boots `AppModule` and `WorkerModule` in the same process and runs upload → processing → stream end to end.

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
