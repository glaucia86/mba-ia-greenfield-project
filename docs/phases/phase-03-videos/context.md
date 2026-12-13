---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-11T18:13:36-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-12T02:48:16-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-11T18:13:36-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-11T18:13:36-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-11T18:13:36-03:00"
  docs/phases/phase-02-auth-frontend/context.md: "2026-12-11T18:13:36-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-11T18:13:36-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities** (literal, `docs/project-plan.md`):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** _Not specified._

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** _None explicitly named in this phase block._ (No subproject paths or `Subprojetos:` line present; storage/queue services imply backend + worker, but project-plan.md does not state them.)

**Deferred subprojects:** _None._

**Sequencing notes:** Depende de: Fase 01, Fase 02

**Neighbors (for boundary detection only):**

- **Phase 02:** Cadastro, Login e Gerenciamento de Conta — Depende de: Fase 01
- **Phase 04:** Gerenciamento de Vídeos e Canal — Depende de: Fase 02, Fase 03

**Open points carried from research** (verbatim from `docs/decisions/technical-decisions-phase-03-videos.md` → `## Open Points for /plan-context`; to be surfaced by `/plan-validate` as `OQ-N`):

- **Access rules for stream/download in Phase 03:** the project overview grants anonymous viewing, but visibility (public/unlisted) and publication arrive in Fase 04/05. The plan's Authorization Matrix must state who may stream/download a `ready` video during Phase 03 (e.g., public read for `ready` videos vs. owner-only until Fase 04).
- **Abandoned drafts / incomplete multipart uploads:** TD-05/TD-06 leave `draft` rows and orphan multipart uploads when a client never completes. No Phase 03 capability mandates cleanup, so decide in the plan whether a lifecycle rule or abort-on-failure belongs here or becomes a separate task.

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries | Renders in | Capability |
|-----|--------|-------|-------|--------|----------|-----------|------------|------------|
| phase-03-videos/TD-01 | phase | Backend | Queue Technology | decided | A (BullMQ 6 + Valkey via `@nestjs/bullmq`) | bullmq@6.7.12, @nestjs/bullmq@^11.0.5 | — | Serviço de processamento em segundo plano (filas) |
|     └─ Last revision: 2026-12-12 — Libraries pinned (IC-1): bullmq@6.7.12 and @nestjs/bullmq@^11.0.5; Valkey 8-alpine image pinned by digest | | | | | | | | |
| phase-03-videos/TD-02 | phase | Repo-wide | Local S3-Compatible Storage Server | decided | A (MinIO Chainguard, pinned by digest) | — | — | Serviço de armazenamento de arquivos (vídeos e thumbnails) |
|     └─ Last revision: 2026-12-12 — Orphan multipart cleanup delegated to storage (OQ-2): MinIO stale-uploads expiry 24h; S3 lifecycle via IaC | | | | | | | | |
| phase-03-videos/TD-03 | phase | Backend | S3 Client SDK and Presigning Endpoint Topology | decided | A (AWS SDK v3, split internal/public endpoints) | @aws-sdk/client-s3@3.1184.0, @aws-sdk/s3-request-presigner@3.1184.0 | — | Transversal — storage, upload 10GB, streaming, download |
|     └─ Last revision: 2026-12-12 — Libraries pinned (IC-1): @aws-sdk/client-s3@3.1184.0 and s3-request-presigner@3.1184.0 | | | | | | | | |
| phase-03-videos/TD-04 | phase | Backend | Bucket and Object Key Organization | decided | A (single private bucket, per-video prefixes) | — | — | Transversal — storage, thumbnail generation |
| phase-03-videos/TD-05 | phase | Cross-layer | Large File Upload Protocol (10GB) | decided | A (presigned S3 multipart, direct-to-storage) | @aws-sdk/client-s3@3.1184.0, @aws-sdk/s3-request-presigner@3.1184.0 | — | Transversal — upload 10GB, pré-cadastro rascunho |
|     └─ Last revision: 2026-12-12 — Draft persistence fixed (AMB-9): originalFilename, sizeBytes, mimeType, uploadId non-null at draft | | | | | | | | |
| phase-03-videos/TD-06 | phase | Cross-layer | Upload Completion Trigger | decided | A (`POST /videos/{id}/upload/complete`) | — | — | Transversal — processamento automático, upload 10GB |
| phase-03-videos/TD-07 | phase | Cross-layer | Accepted Input Formats and Playback Compatibility | decided | B (allowlist mp4/webm, verified by ffprobe) | — | — | Transversal — upload 10GB, streaming |
| phase-03-videos/TD-08 | phase | Backend | Video Worker Runtime Topology | decided | A (same codebase, separate entrypoint + Compose svc) | — | — | Transversal — filas, processamento, thumbnail |
|     └─ Last revision: 2026-12-12 — Affected subprojects fixed (AMB-2): nestjs-project only; S3 CORS note for future frontend phase | | | | | | | | |
| phase-03-videos/TD-09 | phase | Backend | FFmpeg Integration and Thumbnail Frame Policy | decided | A (system FFmpeg + `node:child_process`; frame ~10%) | — | — | Transversal — processamento, thumbnail |
|     └─ Last revision: 2026-12-12 — Worker write set fixed (AMB-9): probe overwrites mimeType within allowlist; sizeBytes from draft | | | | | | | | |
| phase-03-videos/TD-10 | phase | Backend | Worker Access to the Source Video | decided | A (stream from presigned internal URL) | — | — | Transversal — processamento, thumbnail |
| phase-03-videos/TD-11 | phase | Backend | Video Status Lifecycle | decided | A (`draft → processing → ready \| failed`) | — | — | Transversal — pré-cadastro rascunho, processamento |
|     └─ Last revision: 2026-12-12 — Phase boundary fixed (AMB-1): Fase 04/05 items out; owner-only GET /videos/{id} in | | | | | | | | |
| phase-03-videos/TD-12 | phase | Backend | Processing Failure and Retry Policy | decided | A (exponential backoff retries → terminal `failed`) | — | — | Processamento automático do vídeo (duração e metadados) |
|     └─ Last revision: 2026-12-12 — Retry parameters fixed (AMB-6): attempts 3, backoff 10s/20s, UnrecoverableError, failureReason codes | | | | | | | | |
| phase-03-videos/TD-13 | phase | Cross-layer | Unique Public Video Identifier (URL) | decided | B (random 11-char base64url `public_id`, unique idx) | — | — | URL única por vídeo, sem conflito com outros vídeos |
| phase-03-videos/TD-14 | phase | Cross-layer | Streaming and Download Delivery | decided | A (presigned redirect; storage serves Range/206) | @aws-sdk/client-s3@3.1184.0, @aws-sdk/s3-request-presigner@3.1184.0 | — | Transversal — streaming, download |
|     └─ Last revision: 2026-12-12 — Frontend consumption path fixed (ICC-2): BFF Route Handlers pass 302 through with redirect: 'manual' | | | | | | | | |
| phase-03-videos/TD-15 | phase | Backend | Test Isolation for Queue, Storage and Worker | decided | A (dedicated test namespaces + in-process worker) | — | — | Transversal — storage, filas, processamento |

_Source files:_

- phase-03-videos — `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase, related_phases: [3])

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-02, phase-03-videos/TD-03, phase-03-videos/TD-04, phase-03-videos/TD-15 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-08, phase-03-videos/TD-15 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-03, phase-03-videos/TD-05, phase-03-videos/TD-06, phase-03-videos/TD-07 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-05, phase-03-videos/TD-11 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-06, phase-03-videos/TD-08, phase-03-videos/TD-09, phase-03-videos/TD-10, phase-03-videos/TD-11, phase-03-videos/TD-12, phase-03-videos/TD-15 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-04, phase-03-videos/TD-08, phase-03-videos/TD-09, phase-03-videos/TD-10 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-13 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-03, phase-03-videos/TD-07, phase-03-videos/TD-14 |
| Download do vídeo pelo usuário | phase-03-videos/TD-03, phase-03-videos/TD-14 |

## Decisions Detail

_(current-phase TDs only — from decisions-detail-reader)_

### phase-03-videos/TD-01

**Recommendation:** BullMQ gives the exact primitives this phase needs (attempts/backoff for TD-12, stalled-job recovery when FFmpeg crashes, `jobId = videoId` deduplication) through an official NestJS module. A dedicated Valkey container makes the queue an explicit, independently observable Compose service. Option B is a credible lower-infra alternative with the same API, but its backend is too new for the queue to be the phase's riskiest component. Job payload carries only `{ videoId }` and the worker reloads state from the DB.
**Libraries:** `bullmq@6.7.12`, `@nestjs/bullmq@^11.0.5`

**Revisions:**
- 2026-12-12 — Libraries pinned (IC-1): `bullmq@6.7.12` (6.7.13 is under 7 days old) and `@nestjs/bullmq@^11.0.5` (same major as the installed `@nestjs/*` 11 line; peer range accepts bullmq 6). Queue server image `valkey/valkey:8-alpine`, pinned by digest at implementation. Rationale: Libraries field omitted at research; versions respect the 7-day release-age policy and the installed NestJS major.

### phase-03-videos/TD-02

**Recommendation:** It honors the project's "MinIO locally / S3 in production" premise with zero application-side divergence. The two drawbacks (no tag pinning, archived upstream) are acceptable for a dev-only dependency: digest pinning restores reproducibility, and the code is portable because it uses only the S3 API. A one-shot init service (or app-side bootstrap) creates the bucket(s).
**Libraries:** —

**Revisions:**
- 2026-12-12 — MinIO image recorded (IC-1): `cgr.dev/chainguard/minio`, pinned by digest at implementation; no npm library (the app talks S3 via TD-03). Rationale: Libraries field omitted at research.
- 2026-12-12 — Bucket provisioning fixed (AMB-7): a one-shot Compose init service (MinIO client `mc`) idempotently creates the main bucket and the dedicated test bucket (TD-15); `nestjs-api` and the worker wait on it via `depends_on: condition: service_completed_successfully`. The application never creates buckets (no `CreateBucket` permission; production buckets come from IaC). Rationale: least privilege and parity with production provisioning.
- 2026-12-12 — Orphan multipart cleanup delegated to storage (OQ-2): MinIO does not support the `AbortIncompleteMultipartUpload` lifecycle rule (NotImplemented) but expires stale multipart uploads natively, so Compose sets `MINIO_API_STALE_UPLOADS_EXPIRY=24h` explicitly; production S3 uses an `AbortIncompleteMultipartUpload` (1 day) lifecycle rule owned by IaC. Purging abandoned `draft` rows is out of scope and becomes a separate task. Rationale: zero application code for a concern no Phase 03 capability mandates.

### phase-03-videos/TD-03

**Recommendation:** It is the production-target SDK, so local MinIO and real S3 run the same code path. The split endpoint (internal for I/O, public only for presigning) solves the Docker host-resolution problem without breaking the service-name rule. Tests running inside the container set `S3_PUBLIC_ENDPOINT` to the internal service name (see TD-15).
**Libraries:** `@aws-sdk/client-s3@3.1184.0`, `@aws-sdk/s3-request-presigner@3.1184.0`

**Revisions:**
- 2026-12-12 — Libraries pinned (IC-1): `@aws-sdk/client-s3@3.1184.0`, `@aws-sdk/s3-request-presigner@3.1184.0` (both packages on the same version; 3.1189.0 is under 7 days old). Rationale: Libraries field omitted at research; version respects the 7-day release-age policy.

### phase-03-videos/TD-04

**Recommendation:** Phase 03 has no listing UI that would benefit from public thumbnail URLs, and keeping everything private avoids storage-specific bucket policies (TD-02 portability). Deterministic `videos/{videoId}/…` keys make retries (TD-12) idempotent. Option B can be revisited when Fase 07 grids need cacheable thumbnails.
**Libraries:** —

### phase-03-videos/TD-05

**Recommendation:** It is the only option where the API never touches video bytes, which is the core requirement of this phase, and it still delivers resumability through `ListParts`. Suggested parameters: a fixed part size (e.g. 64 MiB, so 10GB ≈ 160 parts, well under the 10,000-part limit), short-lived part URLs, and a `max size = 10GB` check at pre-registration. Depends on TD-03 (presigning endpoint) and TD-04 (keys).
**Libraries:** `@aws-sdk/client-s3@3.1184.0`, `@aws-sdk/s3-request-presigner@3.1184.0`

**Revisions:**
- 2026-12-12 — Libraries pinned (IC-1): `@aws-sdk/client-s3@3.1184.0`, `@aws-sdk/s3-request-presigner@3.1184.0` (multipart commands + `getSignedUrl` for part URLs). Rationale: Libraries field omitted at research.
- 2026-12-12 — Pre-registration contract fixed (AMB-3): authenticated `POST /videos` takes `filename`, `sizeBytes` (1 byte to 10 GiB) and `contentType` (`video/mp4` or `video/webm`, TD-07). The video is owned by the uploader's channel (`videos.channel_id`, resolved from the user's 1:1 channel). `title` defaults to the filename without extension, truncated to 100 chars. `public_id` (TD-13) is generated at draft creation (unique-index collision regenerates). The response returns the video id, `public_id`, `uploadId`, `partSize` and `partCount`. Rationale: videos belong to channels (Fase 04 channel listing/public page) and title editing is Fase 04 scope.
- 2026-12-12 — Multipart parameters fixed (AMB-5): fixed part size 64 MiB (10 GiB = 160 parts). Part URLs are signed on demand via owner-only `POST /videos/{id}/upload/parts` with `partNumbers[]` (max 100 per call, TTL 1h); the same response lists already-uploaded parts (`ListParts`) so clients can resume. `complete` (TD-06) checks that the `ListParts` total equals the declared `sizeBytes` before `CompleteMultipartUpload` and enqueueing; on mismatch it returns 422 with a domain code and the video stays `draft` so the client can retry. The real container format is verified by ffprobe (TD-07). Rationale: honors this TD's short-lived URLs and ListParts resumability.
- 2026-12-12 — Throttling on video routes (ICC-1): `ThrottlerGuard` is registered as a global `APP_GUARD` (10 req/60s) in `AuthModule`, so `VideosController` carries `@SkipThrottle()` (same pattern as `AppController`). A separate bugfix task scopes the throttler to `AuthController` as phase-02-auth/TD-08 intended, then removes the skip. Rationale: avoids mixing a Phase 02 bugfix into Phase 03 while keeping uploads unthrottled.
- 2026-12-12 — Draft persistence and source of truth fixed (AMB-9): the draft row persists `originalFilename`, `sizeBytes`, `mimeType` (from the declared `contentType`) and the multipart `uploadId`, all non-null from creation. `complete` verifies the real size (`ListParts`) against `sizeBytes`, which the worker never rewrites. The declared `contentType` is only a hint (see TD-09). Rationale: one writer per field; `originalFilename` feeds TD-14's download `Content-Disposition` and `uploadId` feeds `upload/parts` and `complete`.

### phase-03-videos/TD-06

**Recommendation:** With direct multipart uploads the client must signal completion anyway (it holds the ETags), so routing that signal through the API keeps state transitions, ownership checks and enqueueing in one service-layer transaction boundary. It stays portable across MinIO and S3.
**Libraries:** —

### phase-03-videos/TD-07

**Recommendation:** It makes the streaming capability true for every `ready` video without adding transcoding, which the plan does not ask for. The allowlist is a small, explicit policy that can widen later when a transcoding phase exists.
**Libraries:** —

### phase-03-videos/TD-08

**Recommendation:** It delivers the architecture's isolated worker container while keeping one source of truth for the `Video` entity, configuration and migrations. Single Responsibility is enforced at module level (`WorkerModule` owns processing; `VideosModule` owns HTTP + producer).
**Libraries:** —

**Revisions:**
- 2026-12-12 — Affected subprojects fixed (AMB-2): `nestjs-project` only — API `VideosModule`, worker entrypoint, `videos` migration, Compose services (Valkey, MinIO, bucket init, worker). `next-frontend` has no Phase 03 work; the Cross-layer TDs only fix the HTTP contract. Note for the future frontend upload phase: the production S3 bucket needs CORS allowing `PUT` from the frontend origin and exposing `ETag` (MinIO has no bucket-level CORS; it is global, default `*`). Rationale: Phase 03 has no screen capability.

### phase-03-videos/TD-09

**Recommendation:** It avoids a deprecated wrapper and platform-binary pitfalls of the bind-mounted `node_modules`, and ffprobe's JSON is a clean typed boundary. Thumbnail policy: a single JPEG frame taken at ~10% of the duration (falling back to `0s` for very short videos), stored at the deterministic key from TD-04.
**Libraries:** —

**Revisions:**
- 2026-12-12 — Persisted metadata fixed (AMB-4): on `ready` the worker stores `durationMs` (int), `width` (int), `height` (int), `videoCodec` (varchar), `audioCodec` (varchar, nullable for audio-less files), `mimeType` (varchar) and `sizeBytes` (bigint with a number transformer — pg returns bigint as string; 10 GiB is below 2^53). All are nullable until `ready`; container format is omitted (redundant with `mimeType`) and raw ffprobe JSON is not stored. Rationale: persist only fields with a known consumer (player/grid, download, diagnostics).
- 2026-12-12 — Worker write set fixed (AMB-9): the worker writes `durationMs`, `width`, `height`, `videoCodec` and `audioCodec`, and overwrites `mimeType` with the ffprobe-detected format when it is in the TD-07 allowlist (a declared/probed mismatch inside the allowlist is not an error); a format outside the allowlist fails as `UNSUPPORTED_FORMAT`. `sizeBytes` and `originalFilename` come from the draft (TD-05) and are not rewritten; only the probe-derived fields stay nullable until `ready`. Rationale: ffprobe is the real format verification (TD-07); rejecting a playable file mislabeled by the client brings no security benefit.

### phase-03-videos/TD-10

**Recommendation:** Phase 03 processing reads metadata and one frame, so downloading whole 10GB files would waste I/O and disk. Range-based reads keep the worker lightweight and fast, and storage hiccups are absorbed by the retry policy in TD-12.
**Libraries:** —

### phase-03-videos/TD-11

**Recommendation:** It matches the Phase 03 capabilities without pre-building Fase 04. The semantic collision is handled by defining the column strictly as *processing lifecycle* and leaving publication to Fase 04's own field, which a later migration can add without touching this enum.
**Libraries:** —

**Revisions:**
- 2026-12-12 — Phase boundary fixed (AMB-1): out of scope for Phase 03 — video metadata editing (title/description/category/custom thumbnail), visibility, draft-to-publication flow, channel management panel/listing and deletion (Fase 04); player, anonymous access and download button UI (Fase 05); transcoding/HLS, a reprocess endpoint and any screen. In scope addition: owner-only `GET /videos/{id}` returning status, metadata, `failureReason` and a presigned `thumbnailUrl` when `ready` (TD-14), which makes the async pipeline observable. Rationale: boundary derived from the Fase 04/05 capabilities in project-plan.md.

### phase-03-videos/TD-12

**Recommendation:** It handles the realistic failure modes of a 10GB pipeline with BullMQ's native features and keeps the DB authoritative. Option C's reprocess endpoint can be proposed as a separate task if needed, since it has no capability in this phase.
**Libraries:** —

**Revisions:**
- 2026-12-12 — Retry parameters fixed (AMB-6): `attempts: 3`, exponential backoff with 10s base (10s, 20s). Permanent errors (format outside the allowlist, corrupt file, no video stream) are thrown as BullMQ `UnrecoverableError` and go straight to failed. On final failure the video is set to `failed` with `failureReason` as a short code (`UNSUPPORTED_FORMAT` | `CORRUPT_FILE` | `PROCESSING_ERROR`). `removeOnComplete`/`removeOnFail` are bounded so Valkey memory stays flat. Rationale: metadata + one frame takes seconds; transient faults are short blips; deterministic failures must not be retried.

### phase-03-videos/TD-13

**Recommendation:** It satisfies "short and never conflicting" with a database-enforced guarantee, stays non-enumerable for Fase 04/05 unlisted videos, and needs no dependency. Public routes address videos by `public_id`, while the UUID stays internal.
**Libraries:** —

### phase-03-videos/TD-14

**Recommendation:** It fulfils both streaming and download with one mechanism, keeps the API out of the byte path, and relies on the storage server's native `Range` support. Combined with TD-07 (browser-playable formats only), every `ready` video plays progressively in a standard HTML5 player.
**Libraries:** `@aws-sdk/client-s3@3.1184.0`, `@aws-sdk/s3-request-presigner@3.1184.0`

**Revisions:**
- 2026-12-12 — Libraries pinned (IC-1): `@aws-sdk/client-s3@3.1184.0`, `@aws-sdk/s3-request-presigner@3.1184.0` (`GetObjectCommand` + `getSignedUrl`). Rationale: Libraries field omitted at research.
- 2026-12-12 — Phase 03 access rule fixed (OQ-1): stream, download and thumbnail are owner-only (global JWT guard + ownership check in the service); anyone else gets 404. Fase 04 adds visibility/publication and Fase 05 opens anonymous access (`@Public()` + visibility rule) without changing routes. Rationale: private by default; `ready` is not `published` (TD-11) and anonymous access is a Fase 05 deliverable.
- 2026-12-12 — Delivery contract fixed (AMB-8): `GET /videos/{publicId}/stream` returns 302 to a presigned GET (TTL 1h); `GET /videos/{publicId}/download` returns 302 (TTL 15 min) with `ResponseContentDisposition: attachment` using the original filename (RFC 6266 `filename*` encoding). 302 responses carry `Cache-Control: no-store`. Not found, not `ready` or not owner returns 404 `VIDEO_NOT_FOUND`. The owner `GET /videos/{id}` includes a presigned `thumbnailUrl` (TTL 1h) when `ready`. Rationale: every Range request revalidates the signature (playback needs a longer TTL) while a download is validated only at start.
- 2026-12-12 — Frontend consumption path fixed (ICC-2): the future frontend phase reaches these routes only through BFF Route Handlers that call NestJS with `fetch(..., { redirect: 'manual' })` and pass the 302 through, so bytes flow storage to browser and NestJS stays non-public. The backend contract is unchanged. Rationale: keeps the inherited strict-BFF model intact.

### phase-03-videos/TD-15

**Recommendation:** It is the only option that exercises the real end-to-end pipeline while staying deterministic next to a live development worker that shares the same database. The extra env keys are part of the same canonical config set introduced for storage and queue.
**Libraries:** —

## Inherited Decisions Detail

_(inherited TDs from prior phases — from phases-reader — plus correlator-confirmed `openapi-docs-nestjs`; dedupe applied)_

### phase-01-configuracao-base/TD-01

**Recommendation:** Option A (@nestjs/config) — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem: the factory function can be imported as a plain function by `data-source.ts` while also serving as a DI injection token inside NestJS. Building a custom module recreates solved functionality; third-party packages carry maintenance risk.
**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Option A (Joi) — First-class integration with `@nestjs/config` via `validationSchema`, requiring zero custom wiring. Handles string-to-number coercion natively. Using a different tool for env validation vs. request validation is reasonable — env config is validated once at startup, DTOs are validated per-request. Zod is elegant but adds a third validation paradigm to the project.
**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Option B (Namespaced/grouped with registerAs) — The project roadmap explicitly calls for auth, email, and storage in upcoming phases. Namespaced configs provide clear file boundaries per domain, typed injection via `ConfigType<typeof databaseConfig>`, and natural scalability. The `registerAs()` factory is dual-purpose: DI token inside NestJS and plain importable function for `data-source.ts`. Initial files for Phase 01: `src/config/database.config.ts`, `src/config/app.config.ts`.
**Libraries:** —

### phase-01-configuracao-base/TD-04

**Recommendation:** Option A (Shared registerAs factory) — Natural outcome of choosing `@nestjs/config` with `registerAs`. The factory is already callable by design. `data-source.ts` imports it, calls `dotenv.config()`, then calls the factory. Zero duplication, minimal code, no extra abstraction.
**Libraries:** `dotenv` (transitive via `@nestjs/config`)

### phase-02-auth/TD-01

**Recommendation:** Argon2id — For a greenfield project in 2026, Argon2id is the OWASP-recommended choice. The native build dependency is a one-time Docker setup cost. The project has no legacy constraints favoring bcrypt. OWASP minimum: 19MiB memory, 2 iterations.
**Libraries:** `argon2@^0.41.x`

### phase-02-auth/TD-02

**Recommendation:** Option A (@nestjs/passport) — The project plan includes only email/password auth for now, but the plugin architecture costs little and future phases may add social login. Aligns with official NestJS docs, making onboarding and maintenance easier.
**Note:** Decision deliberately diverged from the Recommendation during implementation — custom guards were preferred over `@nestjs/passport` to keep the dependency surface smaller; social login is not on the near-term roadmap, so the plugin-architecture benefit did not justify the extra abstraction layer.
**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-03

**Recommendation:** Option A (Refresh Token Rotation) — Provides the strongest security model with automatic theft detection. The DB write overhead is acceptable for a video platform (auth refresh is infrequent vs. video operations). PostgreSQL is already in the stack, so no new infrastructure needed. Race conditions can be mitigated with a short grace period for the old token.
**Libraries:** —

### phase-02-auth/TD-04

**Recommendation:** Option B (Random Opaque Tokens in DB) — Revocability is important: when a user requests a new password reset, previous tokens should be invalidated. The DB table is trivial to implement, and the tokens table can also serve future needs (e.g., API keys). Keeps email tokens decoupled from the JWT auth system.
**Libraries:** —

### phase-02-auth/TD-05

**Recommendation:** Option A (@nestjs-modules/mailer) — Best NestJS integration with minimal boilerplate. Supports SMTP (matching the architecture diagram), works with MailHog/Mailpit for local development without external dependencies, and scales to any SMTP provider in production. Template engine support (Handlebars) simplifies email formatting. No vendor lock-in.
**Libraries:** `@nestjs-modules/mailer@^2.x`, `handlebars@^4.x`

### phase-02-auth/TD-06

**Recommendation:** Option A (class-validator + class-transformer) — This is a backend-only project (no shared schemas with frontend), so Zod's single-source-of-truth advantage is less impactful. class-validator is the documented NestJS approach, and the project already uses decorators extensively (TypeORM entities, NestJS DI). Fewer integration surprises with NestJS 11.
**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Option A (Custom Domain Exception Filter) — Provides machine-readable error codes that the Next.js frontend can switch on, without the overhead of RFC 9457's URI-based type system. The project is single-consumer (first-party frontend), so a simple `{ statusCode, error, message }` format with domain codes balances clarity and simplicity. The custom filter cost is low — two small files.
**Libraries:** —

### phase-02-auth/TD-08

**Recommendation:** Option A (@nestjs/throttler) — Native NestJS integration is decisive: the guard system allows scoping rate limiting to `AuthModule` only via module-level `APP_GUARD`, with `@SkipThrottle()` for exemptions. The project is single-instance with no distributed requirements, so in-memory storage is sufficient. Using express-rate-limit would bypass NestJS's DI and guard lifecycle for no clear benefit.
**Libraries:** `@nestjs/throttler@^6.x`

### phase-02-auth/TD-09

**Recommendation:** Option B (Opaque) — Since DB lookup is mandatory (TD-03), JWT signature adds no security value. Opaque tokens are shorter, leak no data, and are simpler to generate.
**Note:** Decision deliberately diverged from the Recommendation — JWT was kept to reuse the access-token signing/verification infrastructure (`@nestjs/jwt`), trading token size and base64-readability for a single token format across the codebase.
**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-10

**Recommendation:** Option A — The platform is a video sharing service with URL-based channel handles. A strict `[a-z0-9_]` allowlist is the simplest and most portable choice: no extra dependencies, no edge cases around hyphen positioning, and the `user_<random>` fallback provides a valid handle even for extreme email prefixes. Hyphens can always be added in a future iteration if user feedback justifies it.
**Libraries:** —

### phase-02-auth-frontend/TD-01

**Recommendation:** Three reasons. (1) **Architectural fit.** The strict-BFF model in `next-frontend-config-base/TD-03` already nominates the Route Handler as the only NestJS caller; cookie-based sessions are the natural match, and Auth.js's framework adds layers between the BFF and the cookie that buy nothing because the backend is the auth authority — Auth.js's value (DB adapters, OAuth providers, magic-link, `getServerSession` helpers) is mostly unused in this configuration. (2) **Smaller blast radius.** A ~50-LOC session helper is grep-friendly, debuggable, and test-friendly via the existing MSW+BFF integration test pattern; a misconfigured Auth.js callback is a longer fault-isolation loop. (3) **Compatibility with Next.js 16 / React 19.** Built-in `next/headers` `cookies()` is the canonical primitive both runtimes already use; Auth.js v5 versions track Next.js majors with a lag, adding compatibility risk that Option A does not have. Option C is rejected as unsafe (`localStorage` for refresh tokens) and architecturally regressive (loses RSC personalization).
**Libraries:** —

### phase-02-auth-frontend/TD-02

**Recommendation:** Three reasons. (1) **Defense in depth on the cookie content** — `httpOnly` blocks JS, encryption blocks accidental log/proxy inspection; the marginal cost is one ~3KB dep. (2) **Single cookie to manage** simplifies logout (one `session.destroy()` call) and avoids the orphan-cookie failure mode of Option A. (3) **Room to carry minimal user metadata** (`userId`, `email`, `channelSlug`) lets `app/layout.tsx` RSC render the authenticated chrome (avatar, channel name) without a per-render `/auth/me` round-trip — Phase 04+ gains compound here. Option A is a viable downgrade if the team rejects `iron-session` for any reason; the migration A→B (or B→A) is a one-Route-Handler refactor with no test changes downstream because the BFF interface is unchanged. Option C is rejected: it solves a problem (server-side revocation) the project does not have at the cost of infrastructure the project does not own.
**Libraries:** iron-session

### phase-02-auth-frontend/TD-03

**Recommendation:** The single-flight detail is non-trivial and goes in the helper from day one — tested by MSW with a "two concurrent intercepted upstream calls; one refresh expected" assertion. Option B's client-driven pattern is rejected because it doesn't replace Option A (RSC still needs server-side refresh) — adopting B means doing both. Option C's pre-emptive timer is rejected because the failure modes (multiple tabs, sleep/wake) outweigh the latency saving and force a `"use client"` shell near the root.
**Libraries:** —

### phase-02-auth-frontend/TD-04

**Recommendation:** Three reasons. (1) **Decoupled from TD-05** — works with Route Handlers OR Server Actions; the form code does not change if TD-05 is revisited later. (2) **Aligned with shadcn's canonical form primitive** — the project already commits to `radix-nova` shadcn (`components.json`); `npx shadcn@latest add form` produces react-hook-form wrappers; choosing react-hook-form means using the supported primitive instead of hand-rolling around it. (3) **Zod-first developer ergonomics match the rest of the FE foundation** — `next-frontend-config-base/TD-01` chose Zod 4 for env; the same schemas-as-source-of-truth pattern carries to forms with zero new validator paradigm. Option B is rejected for impedance with shadcn's primitive and for over-investing in progressive-enhancement that the strict-BFF model does not require. Option C is rejected for the per-field boilerplate and the loss of client-side feedback on a project that values quick, type-safe form iteration.
**Libraries:** react-hook-form, @hookform/resolvers

### phase-02-auth-frontend/TD-05

**Recommendation:** Three reasons. (1) **Strict-BFF alignment.** `next-frontend-config-base/TD-03` named Route Handlers as the BFF surface; Option A keeps every mutation visible under `app/api/**`. (2) **Test scaffold already exists** — `next-frontend/CLAUDE.md` § Testing and `next-frontend-msw-foundation` were authored for Route-Handlers-as-functions; Option A reuses them with zero invention. (3) **Single mutation surface** — Phase 02 sets the precedent for Phases 03–07; uniformity beats per-mutation idiom-picking when the cost of inconsistency compounds (Option C). Option B has real ergonomic appeal for the simplest forms but fragments the BFF surface and forces test-pattern reinvention; if the team later wants progressive enhancement for specific forms, the migration A→B is per-form and doesn't require touching unrelated routes — A is the safer default and the cheaper baseline.
**Libraries:** —

### phase-02-auth-frontend/TD-06

**Recommendation:** Two reinforcing reasons. (1) **No first-render flicker, no round-trip** — the session is delivered in the same response as the page HTML; the Client Provider hydrates with the correct initial state; users never see "Login" briefly turn into their avatar. (2) **No new BFF endpoint** — the cookie is the source of truth, RSC reads it, the Provider broadcasts it; the BFF surface stays minimal. The `router.refresh()` requirement after mid-session mutations is a small price (one line in the relevant mutation handler) for the structural benefits. Option B is rejected for the double-read-and-flicker; Option C is dominated by Option B and rejected.
**Libraries:** —

### phase-02-auth-frontend/TD-07

**Recommendation:** Three reasons. (1) **First-paint-correct** — the user sees the right outcome on the first paint, no skeleton, no flicker. (2) **Single integration pattern across both flows** — confirmation is RSC-only; reset is RSC + Client form (TD-04, TD-05 patterns reused) — both share the "RSC owns the token, Client Component owns the input" split. (3) **Email-prefetch behavior** is solved at the backend's idempotent-confirmation level (a small note for `/plan-build` to confirm; not a separate TD). Option B's Route-Handler-as-link-target adds redirects for no clean gain. Option C is dominated.
**Libraries:** —

### openapi-docs-nestjs/TD-01

**Recommendation:** é a única opção que preserva as decisões anteriores (`class-validator` em TD-06 de phase-02-auth) sem re-platform; o CLI plugin com `classValidatorShim: true` aproveita os decoradores `class-validator` existentes para inferir schemas, mantendo o boilerplate baixo. Nestia tem mérito técnico real mas o custo de migração do stack de validação inviabiliza-a sem uma decisão upstream de supersede de TD-06. Manual authoring é descartado.
**Libraries:** @nestjs/swagger
**Revisions:**

- 2026-05-12 — Esclarece que o CLI plugin (`classValidatorShim: true`) cobre apenas inferência de schemas de DTOs a partir de `class-validator`; documentação de operações, respostas tipadas por status code, contratos de erro (alinhados ao envelope de phase-02-auth/TD-07) e exemplos exigem decoradores explícitos (`@ApiOperation`, `@ApiResponse`, `@ApiBody`, `@ApiParam`, `@ApiQuery`, `@ApiExtraModels`). _Rationale:_ openapi.json gerado pelo bootstrap atual está genérico — sem detalhes de parâmetros, schemas de retorno por status, nem contratos de erro — porque a base instalada se apoiou só na introspecção automática. Esta revisão fixa que enriquecimento via decoradores explícitos faz parte da Option A escolhida, não é trabalho fora do escopo do TD.

### openapi-docs-nestjs/TD-02

**Recommendation:** o custo marginal sobre Option A é apenas um npm script (~15 linhas) e o benefício é uma fundação correta para futura integração FE (codegen offline) sem perder a UI interativa que dev/QA usam. Option B sozinho pune a experiência de desenvolvimento em dev/local; Option A sozinho compromete o pipeline de codegen futuro. Combinar é dominante.
**Libraries:** —

### openapi-docs-nestjs/TD-03

**Recommendation:** alinha com a postura defensiva já estabelecida em phase 02 e não compromete consumidores legítimos (o `openapi.json` commitado em TD-02 cumpre o papel de "spec consultável fora da UI"). Re-abrir como Option A ou C é trivial no futuro se um caso de uso de API pública aparecer.
**Libraries:** —

## Inherited Conventions

_(from phases-reader — compact list; sourced from prior phases)_

- Backend config uses `@nestjs/config` with namespaced `registerAs(name, () => ({...}))` factories — one file per domain in `src/config/`. _(from phase 01)_
- Env variables are validated by a Joi schema in `src/config/env.validation.ts`, passed to `ConfigModule.forRoot({ validationSchema, validationOptions: { allowUnknown: true, abortEarly: false } })`. _(from phase 01)_
- Config is injected into modules via `ConfigType<typeof xxxConfig>` and `@Inject(xxxConfig.KEY)`; the same factory is importable as a plain function for non-DI contexts (e.g., TypeORM CLI). _(from phase 01)_
- `data-source.ts` loads `.env` via `import 'dotenv/config'` at the top, then imports `databaseConfig` and calls it as a plain function. _(from phase 01)_
- Database connection parameters (host, port, etc.) are sourced from a single `databaseConfig` factory — never duplicated between `AppModule` and `data-source.ts`. _(from phase 01)_
- `TypeOrmModule.forRootAsync` is used (not `forRoot`), with `imports: [ConfigModule]`, `inject: [databaseConfig.KEY]`, `useFactory` returning options including `autoLoadEntities: true`, `synchronize: false`. _(from phase 01)_

## Inherited Deferred Capabilities

_(from phases-reader — informational-only; plan-validate does NOT fire issues based on unaddressed entries)_

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Telas de frontend | deferred | phase-01-configuracao-base | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| "Confirmação de conta via e-mail com link de ativação" | deferred | phase-02-auth-frontend | deferred_to_next_phase — UI landing screen de-scoped 2026-05-14; FE confirmation flow (TD-07) picked up by a future phase. BE side unchanged in `phase-02-auth`. |
| "Logout" | deferred | phase-02-auth-frontend | deferred_to_next_phase — logout button lives inside authenticated chrome (typically Phase 04). Phase 02 still implements POST `/api/auth/logout` (BFF route handler + `session.destroy()`) so the contract is ready when the chrome lands. |
| "Recuperação de senha (destination screen / set-new-password)" | deferred | phase-02-auth-frontend | deferred_to_next_phase — `/forgot-password` ships this phase sending the e-mail; the reset-password destination screen is absent from Figma → link destination remains a 404 until a later phase delivers the screen via `/screen-inventory` extension run. Documented as a known gap. |
| "Telas de cadastro, login, confirmação de conta e recuperação de senha" | deferred | phase-02-auth-frontend | a tela de confirmação da conta não será implementada nesta fase corrente, será adiada — the umbrella bullet's full coverage requires the confirmação and reset-password destination screens; both are deferred per Non-UI rows above. |

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

_(from testing-guide-nestjs-project § 3 Feature Implementation Checklist)_

### nestjs-project

| Artifact type | Required layers |
|---------------|-----------------|
| Entity (`*.entity.ts`) | Integration: constraints, defaults, `select: false` |
| Service with branching + DB | Unit: branch logic (mock repo) + Integration: DB contract |
| Service with DB only (no branching) | Integration: DB contract |
| Service with configured lib (JWT, cache) | Unit: real lib with test config |
| Service with side-effect dep (email, storage) | Integration: real capture service (Mailpit) or local adapter |
| Module with configured imports | Unit: compilation test |
| Controller | E2E only — do NOT write unit tests |
| DTO | E2E: one validation wiring test per endpoint |
| Guard (delegates to service for business logic) | E2E + Unit if complex internal logic |
| Guard (simple, delegates to Passport) | E2E only |
| Strategy (Passport) | E2E via guard |
| Pipe (custom transformation/validation) | Unit |
| Interceptor (response transform, logging) | Unit and/or E2E |
| Exception Filter | Unit + E2E |
| Middleware | E2E |
