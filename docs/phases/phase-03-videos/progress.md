# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 4/13 completed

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
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.6 — Endpoint POST /videos/{id}/upload/parts (URLs de parte sob demanda e retomada)
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.7 — Endpoint POST /videos/{id}/upload/complete e publicação do job de processamento
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.8 — Infra: entrypoint do worker de vídeo e serviço Compose
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.9 — Implementar adaptadores de ffprobe e ffmpeg
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.10 — Implementar `VideoProcessor`: extração de metadados, thumbnail e falhas
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.11 — Endpoint GET /videos/{id} (status, metadados e thumbnail do dono)
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.12 — Endpoints GET /videos/{publicId}/stream e /download (redirect presignado)
- **Status:** pending
- **Tests:** no tests
- **Observations:** none

### SI-03.13 — Verificar o pipeline ponta a ponta com worker in-process
- **Status:** pending
- **Tests:** no tests
- **Observations:** none
