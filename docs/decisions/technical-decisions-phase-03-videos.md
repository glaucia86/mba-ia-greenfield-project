---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-11
scope_description: "Backend foundation for video upload and processing: queue technology, local S3-compatible storage, storage access and key layout, 10GB direct-to-storage upload protocol, upload-completion trigger, accepted formats, video worker topology, FFmpeg integration and thumbnail policy, video status lifecycle and failure policy, unique public video identifier, streaming/download delivery, and test isolation for the async pipeline."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — receives the `videos` module (pre-registration, upload orchestration, streaming/download endpoints), the `videos` table migration, the storage and queue integrations, the video worker entrypoint, and the new Compose services (object storage, queue, worker). Every TD below covers this subproject.
- `next-frontend/` — no open decision in this document: Phase 03 has no screen capability in `docs/project-plan.md`, and the video UI is explicitly out of this phase's scope. The `Cross-layer` TDs (TD-05, TD-06, TD-07, TD-13, TD-14) fix the HTTP contract that a future frontend phase (Fase 05 player/download) will consume; no frontend-side choice is made here.

_Inherited constraints (not reopened):_

- `phase-01-configuracao-base/TD-01..TD-04` — `@nestjs/config` with namespaced `registerAs` factories and Joi `validationSchema`; new storage/queue settings follow this pattern.
- `phase-02-auth/TD-02` — custom global JWT guard with `@Public()` opt-out; `phase-02-auth/TD-06` — class-validator DTOs; `phase-02-auth/TD-07` — `{ statusCode, error, message }` domain error envelope.
- `openapi-docs-nestjs/TD-01..TD-03` — `@nestjs/swagger` + CLI plugin, exported `openapi.json`.
- Architecture (`docs/diagrams/software-arch.mermaid`): the API publishes jobs to the queue, the worker reads/saves in storage and updates the DB, and the frontend streams from object storage. Storage is S3-compatible (S3 in production, a local S3-compatible server in Docker), so the storage *product* is not reopened; only how it is run locally and used.

---

## TD-01: Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The project plan and the architecture diagram leave the message queue as "TBD". Video processing jobs need retries with backoff, recovery when a worker crashes mid-job, and deduplication per video. The queue must run as a real service in the Compose stack (the challenge's acceptance criteria require storage, queue and worker to come up via `docker compose`). Installed stack: NestJS 11.1, Node 24 (container), PostgreSQL 17, `pg` 8.

**Options:**

### Option A: BullMQ 6 on a Redis-compatible server (Valkey/Redis) via `@nestjs/bullmq`
- Jobs live in a dedicated in-memory datastore container. `@nestjs/bullmq` provides `BullModule.forRootAsync`/`registerQueue` (producer in the API) and `@Processor` + `WorkerHost` (consumer in the worker).
- **Pros:** Redis is BullMQ's default, most battle-tested backend (per BullMQ docs). Built-in attempts + exponential backoff, stalled-job recovery, job-id deduplication, events. Official NestJS integration (peer range covers NestJS 11 and bullmq 6). Separate queue container satisfies the "queue up in Compose" criterion unambiguously.
- **Cons:** New infrastructure service to operate (persistence/`noeviction` config). Redis 8 ships under RSALv2/SSPLv1/AGPLv3; Valkey (BSD-3, BullMQ-compatible) avoids that question but is one more name to know.

### Option B: BullMQ 6 with the PostgreSQL backend
- Same BullMQ API, but jobs stored in PostgreSQL (`createPostgresBackend`, passed through `@nestjs/bullmq`'s `backendFactory`). Requires running BullMQ's schema migrations once.
- **Pros:** No new container: reuses the existing `db`. Same Queue/Worker API as Option A, so moving to Redis later only swaps the backend factory.
- **Cons:** Backend released with bullmq 6.0.0 on 2026-07-30 (~4 months old). BullMQ docs still call Redis "the most battle-tested option". Queue load shares PostgreSQL connections (`max_connections`) with the app. There is no dedicated queue service in Compose, which weakens the "real queue up in Compose" evidence.

### Option C: pg-boss 12
- PostgreSQL-native job queue (`SKIP LOCKED`), with retries (`retryLimit`, `retryBackoff`), dead-letter queues and singleton policies.
- **Pros:** Mature PostgreSQL queue. No new infrastructure. DLQ is a first-class concept.
- **Cons:** No official NestJS module, so providers and the worker lifecycle are wired by hand. It manages its own schema outside TypeORM migrations. Same "no dedicated queue service" weakness as B. Stalled/progress semantics are poorer than BullMQ's.

### Option D: RabbitMQ (AMQP)
- Dedicated message broker container. NestJS `@nestjs/microservices` RMQ transport or `amqplib`.
- **Pros:** True broker with durable queues, a management UI, and protocol-level acks.
- **Cons:** Retries with backoff and DLQ must be built from dead-letter exchanges and TTLs. Job state and deduplication must be tracked separately. This is the heaviest container and the most code for a single job type.

**Recommendation:** **Option A (BullMQ 6 + Valkey via `@nestjs/bullmq`)**. BullMQ gives the exact primitives this phase needs (attempts/backoff for TD-12, stalled-job recovery when FFmpeg crashes, `jobId = videoId` deduplication) through an official NestJS module. A dedicated Valkey container makes the queue an explicit, independently observable Compose service. Option B is a credible lower-infra alternative with the same API, but its backend is too new for the queue to be the phase's riskiest component. Job payload carries only `{ videoId }` and the worker reloads state from the DB.

**Decision:** A (BullMQ 6 + Valkey via `@nestjs/bullmq`)

**Libraries:** `bullmq@6.7.12`, `@nestjs/bullmq@^11.0.5`

**Revisions:**

- 2026-12-12 — Libraries pinned (IC-1): `bullmq@6.7.12` (6.7.13 is under 7 days old) and `@nestjs/bullmq@^11.0.5` (same major as the installed `@nestjs/*` 11 line; peer range accepts bullmq 6). Queue server image `valkey/valkey:8-alpine`, pinned by digest at implementation. Rationale: Libraries field omitted at research; versions respect the 7-day release-age policy and the installed NestJS major.

---

## TD-02: Local S3-Compatible Storage Server

**Scope:** Repo-wide

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The project targets S3 in production and "MinIO in Docker" locally. Verified on 2026-12-11: the MinIO community repository is archived and distributed as source only. `minio/minio` (Docker Hub) and `quay.io/minio/minio` no longer resolve (`docker manifest inspect` fails for both). The Compose service therefore needs a different image source. The application code only talks to the S3 API (TD-03), so this choice affects `compose.yaml`, `.env.example` and test setup, not domain code.

**Options:**

### Option A: MinIO server from Chainguard (`cgr.dev/chainguard/minio`)
- Chainguard publishes a free, regularly rebuilt image containing the MinIO server binary (AGPL-3.0). Free tier exposes only `:latest`.
- **Pros:** Keeps the "MinIO" named in the project docs and challenge, with an identical S3 API and console behavior. Image pulls today. Minimal and CVE-patched.
- **Cons:** Only `:latest` is free, so reproducibility requires pinning by digest (`image@sha256:…`). MinIO upstream is archived, so feature evolution stops. The image has no shell, so bucket bootstrap needs a separate init step.

### Option B: MinIO built from source (local Dockerfile)
- `go install github.com/minio/minio@<tag>` inside a multi-stage Dockerfile kept in the repo.
- **Pros:** Fully pinned, reproducible version. No third-party registry dependency.
- **Cons:** Slow first build (Go toolchain). Builds from an archived repository with no security updates. Adds a Dockerfile to maintain only to obtain a dev dependency.

### Option C: SeaweedFS (`chrislusf/seaweedfs`, S3 gateway)
- Apache-2.0 distributed object store with an S3-compatible gateway (`weed server -s3`) in a single container.
- **Pros:** Actively maintained, permissive license, versioned image tags available.
- **Cons:** Diverges from "MinIO" in docs and challenge text. S3 compatibility is broad but not identical (multipart, presign and CORS edge cases must be verified). The configuration model is unfamiliar.

**Recommendation:** **Option A (Chainguard MinIO, pinned by digest)**. It honors the project's "MinIO locally / S3 in production" premise with zero application-side divergence. The two drawbacks (no tag pinning, archived upstream) are acceptable for a dev-only dependency: digest pinning restores reproducibility, and the code is portable because it uses only the S3 API. A one-shot init service (or app-side bootstrap) creates the bucket(s).

**Decision:** A (MinIO server from Chainguard, pinned by digest)

**Libraries:** —

**Revisions:**

- 2026-12-12 — MinIO image recorded (IC-1): `cgr.dev/chainguard/minio`, pinned by digest at implementation; no npm library (the app talks S3 via TD-03). Rationale: Libraries field omitted at research.
- 2026-12-12 — Bucket provisioning fixed (AMB-7): a one-shot Compose init service (MinIO client `mc`) idempotently creates the main bucket and the dedicated test bucket (TD-15); `nestjs-api` and the worker wait on it via `depends_on: condition: service_completed_successfully`. The application never creates buckets (no `CreateBucket` permission; production buckets come from IaC). Rationale: least privilege and parity with production provisioning.
- 2026-12-12 — Orphan multipart cleanup delegated to storage (OQ-2): MinIO does not support the `AbortIncompleteMultipartUpload` lifecycle rule (NotImplemented) but expires stale multipart uploads natively, so Compose sets `MINIO_API_STALE_UPLOADS_EXPIRY=24h` explicitly; production S3 uses an `AbortIncompleteMultipartUpload` (1 day) lifecycle rule owned by IaC. Purging abandoned `draft` rows is out of scope and becomes a separate task. Rationale: zero application code for a concern no Phase 03 capability mandates.

---

## TD-03: S3 Client SDK and Presigning Endpoint Topology

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de armazenamento de arquivos (vídeos e thumbnails)", "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** API and worker both talk to storage. Presigned URLs (TD-05, TD-14) embed the host they were signed for, and the signature covers that host. Inside Docker, services must use the Compose service name (e.g. `http://storage:9000`, per `CLAUDE.md`). An external client, however, cannot resolve that name, so a URL signed for the internal host is unusable outside the network. Both the SDK and the endpoint layout are fixed in config, compose and code, so they must stay consistent.

**Options:**

### Option A: AWS SDK v3 (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`) with split internal/public endpoints
- One `S3Client` on the internal endpoint (`S3_ENDPOINT`, service name) for server-side operations. A second client configured with `S3_PUBLIC_ENDPOINT` is used only for presigning (an offline computation with no network call). `forcePathStyle: true` for MinIO.
- **Pros:** Same SDK that talks to real S3 in production, with no code change. First-class presigning for `UploadPart`, `GetObject` (with `ResponseContentDisposition`) and others. Modular, typed, actively released. Respects the Docker service-name rule for all container-to-container traffic.
- **Cons:** Two endpoint env keys to keep coherent. Large dependency surface (modular, but many packages).

### Option B: MinIO JS SDK (`minio`) with split endpoints
- MinIO's own S3-compatible client, which also works against S3.
- **Pros:** Compact API (`presignedUrl`, `fPutObject`). Bucket-policy helpers.
- **Cons:** Ties the code to a vendor whose community product is archived (TD-02). Lower parity with the S3 API surface (multipart presign ergonomics). Weaker fit for "S3 in production".

**Recommendation:** **Option A (AWS SDK v3 with split endpoints)**. It is the production-target SDK, so local MinIO and real S3 run the same code path. The split endpoint (internal for I/O, public only for presigning) solves the Docker host-resolution problem without breaking the service-name rule. Tests running inside the container set `S3_PUBLIC_ENDPOINT` to the internal service name (see TD-15).

**Decision:** A (AWS SDK v3 with split internal/public endpoints)

**Libraries:** `@aws-sdk/client-s3@3.1184.0`, `@aws-sdk/s3-request-presigner@3.1184.0`

**Revisions:**

- 2026-12-12 — Libraries pinned (IC-1): `@aws-sdk/client-s3@3.1184.0`, `@aws-sdk/s3-request-presigner@3.1184.0` (both packages on the same version; 3.1189.0 is under 7 days old). Rationale: Libraries field omitted at research; version respects the 7-day release-age policy.

---

## TD-04: Bucket and Object Key Organization

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de armazenamento de arquivos (vídeos e thumbnails)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The API writes original-video keys at upload init, the worker writes thumbnails, and delivery endpoints presign reads. The key scheme is persisted in the `videos` table (`storage key` and `thumbnail key` columns required by the challenge), so it is a contract between API, worker and DB.

**Options:**

### Option A: Single private bucket, per-video prefixes
- One bucket (e.g. `videos`), keys `videos/{videoId}/original` and `videos/{videoId}/thumbnail.jpg`. Every read goes through a presigned URL.
- **Pros:** One bucket to bootstrap and configure. All assets of a video share a prefix, so future deletion (Phase 04+) is a prefix delete. Keys are deterministic from `videoId`, which makes worker reruns idempotent (overwrite). Private by default.
- **Cons:** Thumbnails also need presigning, so there are no stable public thumbnail URLs.

### Option B: Two buckets (originals private, thumbnails public-read)
- `videos` (private, presigned access) and `thumbnails` (anonymous read policy). Keys `{videoId}/…`.
- **Pros:** Thumbnails get stable, cacheable public URLs, which suits future listing grids (Fase 07).
- **Cons:** Two buckets, a public bucket policy, and per-bucket config. A public-read policy is storage-server-specific and must be replicated in production.

**Recommendation:** **Option A (single private bucket, per-video prefixes)**. Phase 03 has no listing UI that would benefit from public thumbnail URLs, and keeping everything private avoids storage-specific bucket policies (TD-02 portability). Deterministic `videos/{videoId}/…` keys make retries (TD-12) idempotent. Option B can be revisited when Fase 07 grids need cacheable thumbnails.

**Decision:** A (Single private bucket, per-video prefixes)

---

## TD-05: Large File Upload Protocol (10GB)

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload"

**Context:** Uploads up to 10GB must not tie up the API. `docs/project-plan.md` (Pontos de Atenção) also asks for uploads that can resume after a connection failure. Two approaches are excluded upfront. A single presigned `PUT` is capped at 5GB by S3, so it fails the requirement. Streaming the file through the API (Multer → S3) holds API connections for the entire transfer and cannot resume. The protocol defines the client↔API↔storage handshake, so it binds the backend and any future client.

**Options:**

### Option A: Presigned S3 multipart upload (direct-to-storage)
- `POST /videos` pre-registers the draft and calls `CreateMultipartUpload`. The API returns `uploadId`, part size, part count and presigned `UploadPart` URLs (batched or on demand). The client `PUT`s parts straight to storage, collecting ETags, then calls the API to complete (TD-06).
- **Pros:** Zero video bytes cross the API, which only does small JSON calls. Parallel parts. Resume is native (`ListParts` shows uploaded parts and the client re-sends only the missing ones). Works identically on MinIO and S3. Fits the diagram's direct client↔storage edge.
- **Cons:** The client orchestrates parts and ETags (more client logic). Browser clients need storage CORS exposing `ETag`. Abandoned multipart uploads need cleanup (lifecycle rule or abort on failure). Presigned URLs need a TTL policy.

### Option B: tus resumable protocol via `@tus/server` + `@tus/s3-store`
- A tus endpoint mounted in the NestJS (Express) app. The client uses `tus-js-client`/Uppy. The S3 store forwards chunks to S3 multipart.
- **Pros:** Open, standardized resumable protocol with mature clients. A hook (`onUploadFinish`) gives a server-side completion event. Size limit enforced server-side (`maxSize`).
- **Cons:** All 10GB stream through the API process (bandwidth, sockets, CPU), which contradicts "without holding the API during the upload". Multi-instance needs a shared locker and KV cache. Adds a second protocol stack beside REST.

**Recommendation:** **Option A (presigned S3 multipart)**. It is the only option where the API never touches video bytes, which is the core requirement of this phase, and it still delivers resumability through `ListParts`. Suggested parameters: a fixed part size (e.g. 64 MiB, so 10GB ≈ 160 parts, well under the 10,000-part limit), short-lived part URLs, and a `max size = 10GB` check at pre-registration. Depends on TD-03 (presigning endpoint) and TD-04 (keys).

**Decision:** A (Presigned S3 multipart upload, direct-to-storage)

**Libraries:** `@aws-sdk/client-s3@3.1184.0`, `@aws-sdk/s3-request-presigner@3.1184.0`

**Revisions:**

- 2026-12-12 — Libraries pinned (IC-1): `@aws-sdk/client-s3@3.1184.0`, `@aws-sdk/s3-request-presigner@3.1184.0` (multipart commands + `getSignedUrl` for part URLs). Rationale: Libraries field omitted at research.
- 2026-12-12 — Pre-registration contract fixed (AMB-3): authenticated `POST /videos` takes `filename`, `sizeBytes` (1 byte to 10 GiB) and `contentType` (`video/mp4` or `video/webm`, TD-07). The video is owned by the uploader's channel (`videos.channel_id`, resolved from the user's 1:1 channel). `title` defaults to the filename without extension, truncated to 100 chars. `public_id` (TD-13) is generated at draft creation (unique-index collision regenerates). The response returns the video id, `public_id`, `uploadId`, `partSize` and `partCount`. Rationale: videos belong to channels (Fase 04 channel listing/public page) and title editing is Fase 04 scope.
- 2026-12-12 — Multipart parameters fixed (AMB-5): fixed part size 64 MiB (10 GiB = 160 parts). Part URLs are signed on demand via owner-only `POST /videos/{id}/upload/parts` with `partNumbers[]` (max 100 per call, TTL 1h); the same response lists already-uploaded parts (`ListParts`) so clients can resume. `complete` (TD-06) checks that the `ListParts` total equals the declared `sizeBytes` before `CompleteMultipartUpload` and enqueueing; on mismatch it returns 422 with a domain code and the video stays `draft` so the client can retry. The real container format is verified by ffprobe (TD-07). Rationale: honors this TD's short-lived URLs and ListParts resumability.
- 2026-12-12 — Throttling on video routes (ICC-1): `ThrottlerGuard` is registered as a global `APP_GUARD` (10 req/60s) in `AuthModule`, so `VideosController` carries `@SkipThrottle()` (same pattern as `AppController`). A separate bugfix task scopes the throttler to `AuthController` as phase-02-auth/TD-08 intended, then removes the skip. Rationale: avoids mixing a Phase 02 bugfix into Phase 03 while keeping uploads unthrottled.
- 2026-12-12 — Draft persistence and source of truth fixed (AMB-9): the draft row persists `originalFilename`, `sizeBytes`, `mimeType` (from the declared `contentType`) and the multipart `uploadId`, all non-null from creation. `complete` verifies the real size (`ListParts`) against `sizeBytes`, which the worker never rewrites. The declared `contentType` is only a hint (see TD-09). Rationale: one writer per field; `originalFilename` feeds TD-14's download `Content-Disposition` and `uploadId` feeds `upload/parts` and `complete`.

---

## TD-06: Upload Completion Trigger (How Processing Starts)

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance"

**Context:** After the bytes land in storage, something must finalize the object, move the video from `draft` to `processing` (TD-11) and enqueue the job (TD-01). The trigger defines an API endpoint (or not) and the event source for the queue. Depends on TD-05.

**Options:**

### Option A: Explicit client call — `POST /videos/{id}/upload/complete`
- The client sends the part list (`PartNumber` + `ETag`). The API calls `CompleteMultipartUpload`, verifies the object (`HeadObject` size), updates the status and enqueues `{ videoId }` with `jobId = videoId`.
- **Pros:** Deterministic, synchronous, easy to test end-to-end. Ownership and state are checked in the API. Storage-agnostic. The enqueue happens right after a committed status change.
- **Cons:** If the client never calls complete, the video stays `draft` (needs a cleanup policy). There is a small window between the DB update and the enqueue (mitigated by ordering and idempotent `jobId`).

### Option B: Storage event notifications (bucket notification → queue)
- The storage server emits `ObjectCreated` events (webhook/AMQP/Redis target), and a listener enqueues processing.
- **Pros:** Decoupled from client behavior. Processing starts even if the client disappears after the last part.
- **Cons:** `CompleteMultipartUpload` must still be issued by someone, so the client call is not actually removed. Notification config is server-specific (MinIO vs S3 → SQS/EventBridge), which breaks TD-02 portability. Harder to test deterministically.

**Recommendation:** **Option A (explicit complete call)**. With direct multipart uploads the client must signal completion anyway (it holds the ETags), so routing that signal through the API keeps state transitions, ownership checks and enqueueing in one service-layer transaction boundary. It stays portable across MinIO and S3.

**Decision:** A (Explicit client call — `POST /videos/{id}/upload/complete`)

---

## TD-07: Accepted Input Formats and Playback Compatibility

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Reprodução via streaming (sem necessidade de download completo)"

**Context:** Phase 03 streams the uploaded file as-is (no transcoding capability exists in the phase), and browsers natively play only some containers and codecs (MP4/H.264-AAC, WebM/VP9-Opus). Accepting any format means some "ready" videos will not play in a browser. Validation spans the pre-registration DTO (declared MIME/size) and worker validation (ffprobe).

**Options:**

### Option A: Accept any video ffprobe can read
- Pre-registration accepts any `video/*`. The worker only fails if ffprobe cannot parse the file.
- **Pros:** Maximum upload flexibility, with the simplest validation.
- **Cons:** Videos reach `ready` that browsers cannot stream (MKV, AVI, HEVC), so the streaming capability holds only for some videos.

### Option B: Allowlist browser-playable containers, verified by ffprobe
- Pre-registration accepts `video/mp4` and `video/webm` (declared MIME + max 10GB). The worker confirms container/codec via ffprobe and marks the video `failed` with a reason when the file does not match.
- **Pros:** Every `ready` video is streamable in a browser without transcoding. Cheap early rejection on declared MIME, with ffprobe as the authoritative check.
- **Cons:** Rejects common camera formats (MOV/MKV). A mislabelled file is rejected only after the full upload.

### Option C: Accept any format and transcode to MP4 (H.264/AAC, faststart) in the worker
- The worker re-encodes every upload into a browser-safe rendition.
- **Pros:** Universal input with a guaranteed playable output.
- **Cons:** Very CPU- and time-heavy for 10GB inputs, plus a second stored object per video. Transcoding is not a Phase 03 capability (the phase scopes duration/metadata extraction and thumbnails), so this is scope creep.

**Recommendation:** **Option B (allowlist mp4/webm + ffprobe verification)**. It makes the streaming capability true for every `ready` video without adding transcoding, which the plan does not ask for. The allowlist is a small, explicit policy that can widen later when a transcoding phase exists.

**Decision:** B (Allowlist mp4/webm, verified by ffprobe)

---

## TD-08: Video Worker Runtime Topology

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The architecture defines a separate "Video Worker (FFmpeg)" container that consumes the queue and updates DB and storage. FFmpeg work is CPU-heavy and must not degrade API latency. The topology decides code location, Compose services and how entities/config are shared.

**Options:**

### Option A: Same NestJS codebase, separate entrypoint and Compose service
- `nestjs-project` gains a worker entrypoint bootstrapping `NestFactory.createApplicationContext(WorkerModule)` (no HTTP). A new Compose service (e.g. `video-worker`) runs it from the same image, with FFmpeg installed in the image. The API registers only the queue producer; only the worker registers the `@Processor`.
- **Pros:** Process isolation (FFmpeg CPU never runs in the API process). Reuses entities, config factories, Joi validation, TypeORM data source and test tooling, with no duplication. Scales independently (`--scale video-worker=N`). Matches the diagram's separate container.
- **Cons:** The image grows by the FFmpeg package. One codebase with two entrypoints requires care so worker-only providers do not leak into `AppModule`.

### Option B: Processor inside the API process
- `@Processor` registered in `AppModule`. The API process consumes jobs and runs FFmpeg as child processes.
- **Pros:** Simplest setup: no extra service or entrypoint.
- **Cons:** Processing competes with HTTP handling for CPU and memory, which violates "sem impacto na performance". There is no separate worker container, contradicting the architecture and the challenge's "worker up in Compose".

### Option C: Separate worker subproject (`video-worker/` package)
- A standalone Node project with its own `package.json`, Dockerfile and DB/storage clients.
- **Pros:** Maximum isolation. Independent dependency tree.
- **Cons:** Duplicates the entity/schema knowledge, config and validation (two sources of truth for the `videos` table). Adds a new monorepo subproject with its own lint, test and tsc pipeline, which is heavy for one job type.

**Recommendation:** **Option A (same codebase, separate entrypoint + Compose service)**. It delivers the architecture's isolated worker container while keeping one source of truth for the `Video` entity, configuration and migrations. Single Responsibility is enforced at module level (`WorkerModule` owns processing; `VideosModule` owns HTTP + producer).

**Decision:** A (Same NestJS codebase, separate entrypoint and Compose service)

**Libraries:** —

**Revisions:**

- 2026-12-12 — Affected subprojects fixed (AMB-2): `nestjs-project` only — API `VideosModule`, worker entrypoint, `videos` migration, Compose services (Valkey, MinIO, bucket init, worker). `next-frontend` has no Phase 03 work; the Cross-layer TDs only fix the HTTP contract. Note for the future frontend upload phase: the production S3 bucket needs CORS allowing `PUT` from the frontend origin and exposing `ETag` (MinIO has no bucket-level CORS; it is global, default `*`). Rationale: Phase 03 has no screen capability.

---

## TD-09: FFmpeg Integration and Thumbnail Frame Policy

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The worker must extract duration and metadata (ffprobe) and render one thumbnail frame (ffmpeg). The classic Node wrapper `fluent-ffmpeg` is now marked **deprecated** on npm ("Package no longer supported"). The thumbnail frame choice depends on duration, so it is decided together.

**Options:**

### Option A: System FFmpeg (apt package in the image) + `node:child_process` (`execFile`/`spawn`)
- `ffprobe -v error -print_format json -show_format -show_streams <input>` parsed into a typed result. `ffmpeg -ss <t> -i <input> -frames:v 1 …` produces the JPEG thumbnail. A thin typed adapter is injected via a DI token so it can be mocked in unit tests.
- **Pros:** No third-party wrapper and no deprecated dependency. ffprobe's JSON output is a stable, documented contract. Argument arrays (`execFile`) avoid shell injection. The binary version is fixed by the image.
- **Cons:** We own argument building, exit-code/stderr handling and timeouts (small but real code).

### Option B: `fluent-ffmpeg`
- Fluent JS API wrapping ffmpeg/ffprobe binaries.
- **Pros:** Familiar API with abundant examples.
- **Cons:** Deprecated and unmaintained on npm. Adds an unsupported dependency to a greenfield phase. Still requires the system binaries.

### Option C: npm-shipped binaries (`ffmpeg-static`/`ffprobe-static`) + `child_process`
- Same invocation as A, but binaries come from npm packages instead of the OS image.
- **Pros:** Binary pinned in `package-lock.json`. No Dockerfile change.
- **Cons:** Large platform-specific downloads in `node_modules` (bind-mounted from a Windows host into a Linux container, so the wrong-platform binary risk is real). Static binaries lag behind upstream.

**Recommendation:** **Option A (system FFmpeg + `child_process` adapter)**. It avoids a deprecated wrapper and platform-binary pitfalls of the bind-mounted `node_modules`, and ffprobe's JSON is a clean typed boundary. Thumbnail policy: a single JPEG frame taken at ~10% of the duration (falling back to `0s` for very short videos), stored at the deterministic key from TD-04.

**Decision:** A (System FFmpeg + `node:child_process` adapter; thumbnail at ~10% of duration)

**Libraries:** —

**Revisions:**

- 2026-12-12 — Persisted metadata fixed (AMB-4): on `ready` the worker stores `durationMs` (int), `width` (int), `height` (int), `videoCodec` (varchar), `audioCodec` (varchar, nullable for audio-less files), `mimeType` (varchar) and `sizeBytes` (bigint with a number transformer — pg returns bigint as string; 10 GiB is below 2^53). All are nullable until `ready`; container format is omitted (redundant with `mimeType`) and raw ffprobe JSON is not stored. Rationale: persist only fields with a known consumer (player/grid, download, diagnostics).
- 2026-12-12 — Worker write set fixed (AMB-9): the worker writes `durationMs`, `width`, `height`, `videoCodec` and `audioCodec`, and overwrites `mimeType` with the ffprobe-detected format when it is in the TD-07 allowlist (a declared/probed mismatch inside the allowlist is not an error); a format outside the allowlist fails as `UNSUPPORTED_FORMAT`. `sizeBytes` and `originalFilename` come from the draft (TD-05) and are not rewritten; only the probe-derived fields stay nullable until `ready`. Rationale: ffprobe is the real format verification (TD-07); rejecting a playable file mislabeled by the client brings no security benefit.

---

## TD-10: Worker Access to the Source Video

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** Originals can be 10GB. ffprobe needs only the container headers, and a thumbnail needs only one seek. How the worker reads the object determines worker disk sizing, network transfer and processing latency. Depends on TD-08 and TD-09.

**Options:**

### Option A: Stream from a presigned internal URL (ffprobe/ffmpeg read over HTTP)
- The worker presigns a short-lived `GetObject` URL on the internal endpoint (`http://storage:9000`, service name) and passes it as the ffprobe/ffmpeg input. FFmpeg's HTTP input uses `Range` requests to read headers and seek.
- **Pros:** No 10GB local copy, so a small worker disk suffices. Reads only the bytes needed (headers + around the seek point), giving fast processing even for huge files.
- **Cons:** Processing depends on storage availability during the job (covered by retries, TD-12). The URL TTL must exceed the job timeout. Files with the index at the end need extra range reads (handled by FFmpeg).

### Option B: Download to a temporary file, then process locally
- `GetObject` streamed to a temp file on a worker volume. ffprobe/ffmpeg read the local file, which is then deleted.
- **Pros:** Robust to transient network issues once downloaded. Simple local-file semantics.
- **Cons:** Transfers the full 10GB just to read metadata, which costs minutes of I/O per job. Needs disk sized for `concurrency × 10GB`, plus temp-file cleanup on crashes.

**Recommendation:** **Option A (stream via presigned internal URL)**. Phase 03 processing reads metadata and one frame, so downloading whole 10GB files would waste I/O and disk. Range-based reads keep the worker lightweight and fast, and storage hiccups are absorbed by the retry policy in TD-12.

**Decision:** A (Stream from a presigned internal URL)

---

## TD-11: Video Status Lifecycle

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** The `videos` table needs a status reflecting upload and processing ("rascunho → processando → pronto/erro"). Fase 04 introduces a separate editorial flow ("Fluxo de rascunho → publicação") and visibility. The Phase 03 status must not collide with that future concept.

**Options:**

### Option A: Single processing-lifecycle enum `draft → processing → ready | failed`
- `draft` = pre-registered at upload init (upload in progress). `processing` = upload completed and job enqueued. `ready` = metadata + thumbnail stored. `failed` = terminal processing failure (with an error reason). Publication/visibility stays out of this column (Fase 04 adds its own field).
- **Pros:** Mirrors the phase's wording exactly. One column, simple guards (only `ready` videos are deliverable). Transitions are owned by two actors (API: `draft → processing`; worker: `processing → ready | failed`).
- **Cons:** "draft" here means *upload pending*, while Fase 04's "rascunho" means *unpublished*. The column's documented semantics must state this to avoid overloading.

### Option B: Two orthogonal fields now (`processing_status` + publication state)
- `processing_status` (`uploading`, `processing`, `ready`, `failed`) plus a publication field defaulting to draft/unpublished.
- **Pros:** No terminology collision with Fase 04, whose flow plugs into the existing field.
- **Cons:** Introduces a Fase 04 concept (publication) with no Phase 03 capability to justify it. The publication column would have no transitions in this phase (dead schema).

**Recommendation:** **Option A (single processing-lifecycle enum)**. It matches the Phase 03 capabilities without pre-building Fase 04. The semantic collision is handled by defining the column strictly as *processing lifecycle* and leaving publication to Fase 04's own field, which a later migration can add without touching this enum.

**Decision:** A (Single processing-lifecycle enum `draft → processing → ready | failed`)

**Libraries:** —

**Revisions:**

- 2026-12-12 — Phase boundary fixed (AMB-1): out of scope for Phase 03 — video metadata editing (title/description/category/custom thumbnail), visibility, draft-to-publication flow, channel management panel/listing and deletion (Fase 04); player, anonymous access and download button UI (Fase 05); transcoding/HLS, a reprocess endpoint and any screen. In scope addition: owner-only `GET /videos/{id}` returning status, metadata, `failureReason` and a presigned `thumbnailUrl` when `ready` (TD-14), which makes the async pipeline observable. Rationale: boundary derived from the Fase 04/05 capabilities in project-plan.md.

---

## TD-12: Processing Failure and Retry Policy

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** Processing can fail transiently (storage/DB hiccup, worker crash) or permanently (corrupt file, disallowed codec per TD-07). The policy defines job options, what the DB shows during retries, and when a video becomes `failed`. Depends on TD-01 and TD-11.

**Options:**

### Option A: Automatic retries with exponential backoff, then terminal `failed`
- Job options: a small number of attempts (e.g. 3) with exponential backoff. The status stays `processing` during retries, and the worker sets `failed` + reason only when attempts are exhausted. Permanent errors (invalid media) skip remaining retries (BullMQ `UnrecoverableError`). The job is idempotent (deterministic keys, TD-04).
- **Pros:** Absorbs transient faults automatically. Stalled-job recovery covers worker crashes. Permanent failures surface immediately. The DB always reflects the final truth.
- **Cons:** Needs a transient-vs-permanent error classification in the worker. Failed jobs need retention settings to avoid growing the queue.

### Option B: Fail fast (single attempt)
- Any error sets `failed` immediately.
- **Pros:** Simplest. Predictable.
- **Cons:** Transient infrastructure blips permanently fail videos that would succeed on retry, and Phase 03 has no reprocess capability to recover them.

### Option C: Retries + dead-letter queue + manual reprocess endpoint
- As A, plus exhausted jobs moved to a DLQ and an endpoint to re-enqueue failed videos.
- **Pros:** Operational recovery path for failed videos.
- **Cons:** A reprocess endpoint is not a Phase 03 capability (extrapolation). A DLQ duplicates BullMQ's built-in failed set.

**Recommendation:** **Option A (retries with backoff → terminal `failed`)**. It handles the realistic failure modes of a 10GB pipeline with BullMQ's native features and keeps the DB authoritative. Option C's reprocess endpoint can be proposed as a separate task if needed, since it has no capability in this phase.

**Decision:** A (Automatic retries with exponential backoff, then terminal `failed`)

**Libraries:** —

**Revisions:**

- 2026-12-12 — Retry parameters fixed (AMB-6): `attempts: 3`, exponential backoff with 10s base (10s, 20s). Permanent errors (format outside the allowlist, corrupt file, no video stream) are thrown as BullMQ `UnrecoverableError` and go straight to failed. On final failure the video is set to `failed` with `failureReason` as a short code (`UNSUPPORTED_FORMAT` | `CORRUPT_FILE` | `PROCESSING_ERROR`). `removeOnComplete`/`removeOnFail` are bounded so Valkey memory stays flat. Rationale: metadata + one frame takes seconds; transient faults are short blips; deterministic failures must not be retried.

---

## TD-13: Unique Public Video Identifier (URL)

**Scope:** Cross-layer

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Each video needs a unique, URL-safe identifier that never collides. `docs/project-plan.md` asks for a "URL curta e única" (Pontos de Atenção). The identifier appears in API routes and in every future frontend link (Fase 05 watch page, unlisted sharing in Fase 04/05), so it is a backend↔frontend contract. Existing tables use UUID primary keys.

**Options:**

### Option A: Use the UUID primary key in URLs
- `/videos/{uuid}`.
- **Pros:** Already unique, with no extra column or generation logic.
- **Cons:** Not short (36 chars), so it fails the plan's "curta" goal. It exposes the internal PK and couples public URLs to the storage identity.

### Option B: Random short ID in a dedicated unique column (YouTube-style)
- `public_id` = 11 chars of base64url from `crypto.randomBytes` (~66 bits), unique index, regenerate-and-retry on the (astronomically rare) unique violation.
- **Pros:** Short, non-sequential, non-enumerable. No new dependency (Node `crypto`). The database guarantees uniqueness. Keeps the UUID PK internal.
- **Cons:** One extra column + index. Needs retry-on-conflict logic. Note that `nanoid` would be the usual helper, but v6 is ESM-only while the project compiles to CommonJS.

### Option C: Sqids/Hashids encoding of a sequential integer
- Encode an auto-increment sequence into a short string.
- **Pros:** Short, collision-free by construction.
- **Cons:** Decodable, so it reveals creation order and allows enumeration (bad for future unlisted videos). Requires a sequence column beside the UUID PK and a new dependency.

**Recommendation:** **Option B (random 11-char base64url `public_id` with unique index)**. It satisfies "short and never conflicting" with a database-enforced guarantee, stays non-enumerable for Fase 04/05 unlisted videos, and needs no dependency. Public routes address videos by `public_id`, while the UUID stays internal.

**Decision:** B (Random 11-char base64url `public_id` with unique index)

---

## TD-14: Streaming and Download Delivery

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Playback must start without downloading the whole file, and users must be able to download the file. S3-compatible storage natively answers HTTP `Range` requests with `206 Partial Content`, which is what HTML5 video players use for progressive playback and seeking. The diagram already draws "Frontend → Object Storage: Streams". Delivery defines the API endpoints and response semantics the future player consumes. Depends on TD-03, TD-07, TD-13.

**Options:**

### Option A: API issues short-lived presigned URLs (redirect), storage serves the bytes
- `GET /videos/{publicId}/stream` → `302` to a presigned `GetObject` URL. Storage handles `Range`/`206`. `GET /videos/{publicId}/download` → `302` to a presigned URL with `ResponseContentDisposition: attachment; filename="…"`. The API checks that the video is `ready` before presigning.
- **Pros:** Zero video bytes through the API, matching the diagram. `Range`/`206` and caching are handled by the storage server. Download reuses the same mechanism with a header override. Works identically on S3.
- **Cons:** URLs are bearer links until expiry (TTL policy needed). The API cannot count bytes or views served (no Phase 03 capability needs it).

### Option B: API proxies bytes with its own Range handling
- The API parses `Range`, calls `GetObject` with that range, and pipes the stream with `206`/`Content-Range` (`StreamableFile`).
- **Pros:** Full control per request (auth on every chunk, future view counting). Storage stays fully internal.
- **Cons:** Every streamed byte of every viewer goes through the API, which conflicts with "sem impacto na performance". We own Range-parsing edge cases.

### Option C: Adaptive streaming (HLS/DASH) produced by the worker
- The worker transcodes into segmented renditions + playlist, and the player fetches segments from storage.
- **Pros:** Best UX (adaptive bitrate), CDN-friendly.
- **Cons:** Requires transcoding (heavy CPU and storage). Not a Phase 03 capability. Adds a playlist/segment model.

**Recommendation:** **Option A (presigned redirect, storage-served Range/206)**. It fulfils both streaming and download with one mechanism, keeps the API out of the byte path, and relies on the storage server's native `Range` support. Combined with TD-07 (browser-playable formats only), every `ready` video plays progressively in a standard HTML5 player.

**Decision:** A (Presigned redirect; storage serves Range/206)

**Libraries:** `@aws-sdk/client-s3@3.1184.0`, `@aws-sdk/s3-request-presigner@3.1184.0`

**Revisions:**

- 2026-12-12 — Libraries pinned (IC-1): `@aws-sdk/client-s3@3.1184.0`, `@aws-sdk/s3-request-presigner@3.1184.0` (`GetObjectCommand` + `getSignedUrl`). Rationale: Libraries field omitted at research.
- 2026-12-12 — Phase 03 access rule fixed (OQ-1): stream, download and thumbnail are owner-only (global JWT guard + ownership check in the service); anyone else gets 404. Fase 04 adds visibility/publication and Fase 05 opens anonymous access (`@Public()` + visibility rule) without changing routes. Rationale: private by default; `ready` is not `published` (TD-11) and anonymous access is a Fase 05 deliverable.
- 2026-12-12 — Delivery contract fixed (AMB-8): `GET /videos/{publicId}/stream` returns 302 to a presigned GET (TTL 1h); `GET /videos/{publicId}/download` returns 302 (TTL 15 min) with `ResponseContentDisposition: attachment` using the original filename (RFC 6266 `filename*` encoding). 302 responses carry `Cache-Control: no-store`. Not found, not `ready` or not owner returns 404 `VIDEO_NOT_FOUND`. The owner `GET /videos/{id}` includes a presigned `thumbnailUrl` (TTL 1h) when `ready`. Rationale: every Range request revalidates the signature (playback needs a longer TTL) while a download is validated only at start.
- 2026-12-12 — Frontend consumption path fixed (ICC-2): the future frontend phase reaches these routes only through BFF Route Handlers that call NestJS with `fetch(..., { redirect: 'manual' })` and pass the 302 through, so bytes flow storage to browser and NestJS stays non-public. The backend contract is unchanged. Rationale: keeps the inherited strict-BFF model intact.

---

## TD-15: Test Isolation for Queue, Storage and Worker

**Scope:** Backend

**Capability:** Transversal — covers: "Serviço de armazenamento de arquivos (vídeos e thumbnails)", "Serviço de processamento em segundo plano (filas)", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** Tests must exercise real infrastructure from Compose (per the testing policy: no mocking of what Compose can run). Verified constraints: integration/e2e suites use the same `streamtube` database as development (`src/test/create-test-data-source.ts`, `.env`) and clean tables between specs. If test jobs land on the queue consumed by the long-running Compose `video-worker`, that worker would process them concurrently with test cleanup (races, flaky FK errors). Test traffic also runs inside the `nestjs-api` container, where a `localhost` public storage endpoint is unreachable (TD-03).

**Options:**

### Option A: Dedicated test namespaces + in-process worker in tests
- Test env overrides a queue prefix/name and a test bucket (e.g. `QUEUE_PREFIX=test`, `S3_BUCKET=videos-test`, `S3_PUBLIC_ENDPOINT=http://storage:9000`). Pipeline tests boot the worker's processor inside the Jest process (`Test.createTestingModule` with `WorkerModule`). The Compose worker never sees test jobs. A tiny media fixture drives ffprobe/ffmpeg for real.
- **Pros:** Real Valkey, storage and FFmpeg in every pipeline test. Deterministic: the test owns the only consumer of its queue. No dependency on Compose worker state.
- **Cons:** Test-specific env plumbing (dotenv does not override already-set vars, so the setup order matters). Bucket bootstrap and cleanup in test setup.

### Option B: Shared namespaces, stop the Compose worker during tests
- Tests use the default queue/bucket, and the developer/CI stops `video-worker` before running suites.
- **Pros:** No extra env keys.
- **Cons:** Relies on a manual or CI step, so forgetting it produces flaky tests that contend with a live worker. Dev data and test data mix in the same bucket.

### Option C: Mock queue and storage in e2e, real infra only in narrow integration tests
- E2E asserts that "a job was enqueued"; processor integration tests call FFmpeg on local files.
- **Pros:** Fast, isolated e2e.
- **Cons:** Never proves the real enqueue → worker → DB/storage flow. Contradicts the project/challenge rule against mocking infrastructure available in Compose.

**Recommendation:** **Option A (test namespaces + in-process worker)**. It is the only option that exercises the real end-to-end pipeline while staying deterministic next to a live development worker that shares the same database. The extra env keys are part of the same canonical config set introduced for storage and queue.

**Decision:** A (Dedicated test namespaces + in-process worker in tests)

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|----------------|--------|
| TD-01 | Backend | Queue Technology | BullMQ 6 + Valkey via `@nestjs/bullmq` | A (BullMQ 6 + Valkey via `@nestjs/bullmq`) |
| TD-02 | Repo-wide | Local S3-Compatible Storage Server | Chainguard MinIO image pinned by digest | A (MinIO server from Chainguard, pinned by digest) |
| TD-03 | Backend | S3 Client SDK and Presigning Endpoint Topology | AWS SDK v3 with split internal/public endpoints | A (AWS SDK v3 with split internal/public endpoints) |
| TD-04 | Backend | Bucket and Object Key Organization | Single private bucket, `videos/{videoId}/…` keys | A (Single private bucket, per-video prefixes) |
| TD-05 | Cross-layer | Large File Upload Protocol (10GB) | Presigned S3 multipart (direct-to-storage) | A (Presigned S3 multipart upload, direct-to-storage) |
| TD-06 | Cross-layer | Upload Completion Trigger | Explicit `POST /videos/{id}/upload/complete` | A (Explicit client call — `POST /videos/{id}/upload/complete`) |
| TD-07 | Cross-layer | Accepted Input Formats and Playback Compatibility | Allowlist mp4/webm + ffprobe verification | B (Allowlist mp4/webm, verified by ffprobe) |
| TD-08 | Backend | Video Worker Runtime Topology | Same codebase, separate entrypoint + Compose service | A (Same NestJS codebase, separate entrypoint and Compose service) |
| TD-09 | Backend | FFmpeg Integration and Thumbnail Frame Policy | System FFmpeg + `child_process` adapter; frame at ~10% | A (System FFmpeg + `node:child_process` adapter; thumbnail at ~10% of duration) |
| TD-10 | Backend | Worker Access to the Source Video | Stream via presigned internal URL (Range reads) | A (Stream from a presigned internal URL) |
| TD-11 | Backend | Video Status Lifecycle | Single enum `draft → processing → ready / failed` | A (Single processing-lifecycle enum `draft → processing → ready / failed`) |
| TD-12 | Backend | Processing Failure and Retry Policy | Retries with exponential backoff → terminal `failed` | A (Automatic retries with exponential backoff, then terminal `failed`) |
| TD-13 | Cross-layer | Unique Public Video Identifier (URL) | Random 11-char base64url `public_id`, unique index | B (Random 11-char base64url `public_id` with unique index) |
| TD-14 | Cross-layer | Streaming and Download Delivery | Presigned redirect; storage serves Range/206 | A (Presigned redirect; storage serves Range/206) |
| TD-15 | Backend | Test Isolation for Queue, Storage and Worker | Test namespaces + in-process worker | A (Dedicated test namespaces + in-process worker in tests) |

---

## Research Notes (verified 2026-12-11)

- npm registry (queried from the `nestjs-api` container): `bullmq` 6.7.13 (PostgreSQL backend since 6.0.0, 2026-07-30); `@nestjs/bullmq` 12.0.2 (peer: NestJS 10–12, bullmq 3–6; 11.0.5 also accepts bullmq 6); `pg-boss` 12.41.0 (Node ≥ 22.12); `@aws-sdk/client-s3` / `@aws-sdk/s3-request-presigner` 3.1189.0; `@tus/server` 2.4.7, `@tus/s3-store` 2.1.0; `fluent-ffmpeg` 2.1.3 — **deprecated**; `nanoid` 6.0.2 — ESM-only (`"type": "module"`). Exact versions are pinned later by `/plan-resolve` (`library-refs.md`), preferring releases at least 7 days old.
- Container runtime: Node v24.24.0; `ffmpeg` is **not** installed in the current `Dockerfile.dev` image (relevant to TD-08/TD-09).
- Container images (`docker manifest inspect`): `minio/minio` and `quay.io/minio/minio` fail; `cgr.dev/chainguard/minio:latest`, `chrislusf/seaweedfs`, `valkey/valkey:8-alpine`, `redis:8-alpine` resolve.
- S3 limits (AWS docs): single `PUT` ≤ 5 GB; multipart parts 5 MiB–5 GiB, ≤ 10,000 parts, last part may be smaller.
- Sources: BullMQ docs (`docs.bullmq.io`, PostgreSQL backend guide), `@nestjs/bullmq` source/docs, pg-boss docs, AWS SDK v3 repo, tus-node-server docs (all via context7), MinIO GitHub README, Chainguard image directory, AWS S3 user guide.

## Open Points for `/plan-context`

- **Access rules for stream/download in Phase 03:** the project overview grants anonymous viewing, but visibility (public/unlisted) and publication arrive in Fase 04/05. The plan's Authorization Matrix must state who may stream/download a `ready` video during Phase 03 (e.g., public read for `ready` videos vs. owner-only until Fase 04).
- **Abandoned drafts / incomplete multipart uploads:** TD-05/TD-06 leave `draft` rows and orphan multipart uploads when a client never completes. No Phase 03 capability mandates cleanup, so decide in the plan whether a lifecycle rule or abort-on-failure belongs here or becomes a separate task.
