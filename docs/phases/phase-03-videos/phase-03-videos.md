---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-12T02:48:30-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-12T02:48:30-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-12T02:48:16-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-11T18:13:36-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Deliver the "Upload e Processamento de Vídeos" phase in `nestjs-project`: object storage for videos and thumbnails, a background processing queue, direct-to-storage upload of files up to 10GB with automatic draft pre-registration, automatic post-upload processing (duration and metadata extraction plus thumbnail generation from a frame), a unique non-conflicting URL per video, and streaming and download of processed videos — so that upload de até 10GB, processamento automático, streaming e URLs únicas are functional.

---

## Step Implementations

### SI-03.1 — Infra: serviços Compose de fila e storage e imagem com FFmpeg

**Description:** Sobe a infraestrutura local da fase — Valkey para a fila, MinIO para o storage com criação idempotente dos buckets — e adiciona FFmpeg/ffprobe à imagem de desenvolvimento, antes de qualquer código de aplicação.

**Technical actions:**

1. Adicionar ao `nestjs-project/compose.yaml` o serviço `valkey` (`valkey/valkey:8-alpine`, pinado por digest na implementação, healthcheck `valkey-cli ping`) (per `phase-03-videos/TD-01`)
2. Adicionar o serviço `minio` (`cgr.dev/chainguard/minio` pinado por digest, `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD` vindos do `.env`, `MINIO_API_STALE_UPLOADS_EXPIRY=24h`, API na porta 9000) (per `phase-03-videos/TD-02`)
3. Adicionar o serviço one-shot `minio-init` (imagem do MinIO client `mc` pinada por digest, verificada com `docker manifest inspect`) que aguarda o `minio`, faz `mc alias set` e cria com `mc mb --ignore-existing` o bucket principal e o bucket de teste (per `phase-03-videos/TD-02`, `phase-03-videos/TD-15`)
4. Fazer `nestjs-api` depender de `valkey` (`service_healthy`) e de `minio-init` (`service_completed_successfully`); declarar `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD`, `S3_BUCKET` e `S3_TEST_BUCKET` em `.env.example` (sem valores secretos reais) e no `.env` local
5. Instalar `ffmpeg` (que inclui `ffprobe`) no `nestjs-project/Dockerfile.dev` via `apt install` (per `phase-03-videos/TD-09`)

**Tests:** _(empty — Infra)_

**Dependencies:** none

**Acceptance criteria:**

- `docker compose ps` mostra `valkey` como `healthy`, `minio` em execução e `minio-init` finalizado com exit code 0
- Após `docker compose up -d`, o bucket principal e o bucket de teste existem no MinIO; rodar `docker compose up minio-init` de novo termina com exit code 0 sem erro de bucket já existente
- `docker compose exec nestjs-api ffprobe -version` e `docker compose exec nestjs-api ffmpeg -version` retornam exit code 0
- `docker compose exec valkey valkey-cli ping` responde `PONG`

---

### SI-03.2 — Infra: dependências e namespaces de configuração `storage` e `queue`

**Description:** Instala as bibliotecas decididas e cria os namespaces de configuração tipados de storage e fila, incluindo o isolamento de testes (bucket e prefixo dedicados), seguindo a convenção `registerAs` + Joi herdada da Fase 01.

**Technical actions:**

1. Instalar dentro do container `bullmq@6.7.12`, `@nestjs/bullmq@^11.0.5`, `@aws-sdk/client-s3@3.1184.0` e `@aws-sdk/s3-request-presigner@3.1184.0` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-03`)
2. Criar `src/config/storage.config.ts` — `registerAs('storage')` com `endpoint` (`S3_ENDPOINT`, nome do serviço Compose), `publicEndpoint` (`S3_PUBLIC_ENDPOINT`, usado só para presign), `region`, `accessKey`, `secretKey`, `bucket`; adicionar as chaves `S3_*` ao `envValidationSchema` (per `phase-03-videos/TD-03`)
3. Criar `src/config/queue.config.ts` — `registerAs('queue')` com `host` (`QUEUE_HOST=valkey`), `port` e `prefix` (`QUEUE_PREFIX`); adicionar as chaves `QUEUE_*` ao `envValidationSchema` (per `phase-03-videos/TD-01`)
4. Extrair as opções de `ConfigModule.forRoot` do `AppModule` para `src/config/config-module.options.ts` (incluindo `storageConfig` e `queueConfig` no `load`), para serem reutilizadas pelo entrypoint do worker; declarar as novas chaves em `.env.example` e `.env` (per `phase-03-videos/TD-08`)
5. Criar `test/setup-test-env.ts` e registrá-lo em `setupFiles` do Jest unitário/integração (`package.json`) e do `test/jest-e2e.json`, após `dotenv/config`: sobrescreve `S3_BUCKET` por `S3_TEST_BUCKET`, `QUEUE_PREFIX` por `QUEUE_TEST_PREFIX` e `S3_PUBLIC_ENDPOINT` por `S3_ENDPOINT` (per `phase-03-videos/TD-15`, `phase-03-videos/TD-03`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `envValidationSchema` (chaves `S3_*` / `QUEUE_*`) | Integration: chaves obrigatórias rejeitam ausência, defaults aplicados | `src/config/env.validation.integration-spec.ts` |

**Dependencies:** SI-03.1 — os nomes de serviço `minio`/`valkey` e os buckets referenciados pelas variáveis precisam existir

**Acceptance criteria:**

- Remover `S3_BUCKET` do ambiente faz a aplicação falhar na inicialização com erro de validação Joi citando a chave
- Com o `.env` completo, `docker compose exec nestjs-api npx tsc --noEmit` termina com exit code 0 e a API inicializa sem erros de configuração
- Dentro de uma execução Jest, `storage.bucket` resolve para o valor de `S3_TEST_BUCKET`, `queue.prefix` para `QUEUE_TEST_PREFIX` e `storage.publicEndpoint` para `S3_ENDPOINT`
- `npm ls bullmq @nestjs/bullmq @aws-sdk/client-s3 @aws-sdk/s3-request-presigner` dentro do container lista exatamente as versões fixadas

---

### SI-03.3 — Implementar `StorageModule` com clientes S3 interno e público

**Description:** Entrega o serviço de armazenamento de arquivos (vídeos e thumbnails) sobre a API S3, com o endpoint interno para I/O e o público apenas para presign, isolando todo acesso ao storage num módulo próprio.

**Technical actions:**

1. Criar `src/storage/storage.module.ts` — provê dois `S3Client` por tokens de injeção (`STORAGE_INTERNAL_CLIENT` com `storage.endpoint`, `STORAGE_PUBLIC_CLIENT` com `storage.publicEndpoint`), ambos com `forcePathStyle: true`; exporta `StorageService` (per `phase-03-videos/TD-03`)
2. Criar `src/storage/storage-keys.ts` — `sourceKey(videoId)` → `videos/{videoId}/source` e `thumbnailKey(videoId)` → `videos/{videoId}/thumbnail.jpg` (per `phase-03-videos/TD-04`)
3. Criar `src/storage/storage.service.ts` com as operações multipart: `createMultipartUpload(key, contentType)`, `presignUploadPart(key, uploadId, partNumber, expiresIn)` (cliente público), `listParts(key, uploadId)` (paginando até o fim), `completeMultipartUpload(key, uploadId, parts)` e `abortMultipartUpload(key, uploadId)` (per `phase-03-videos/TD-05`)
4. Adicionar a `StorageService` as operações de objeto: `presignGetObject(key, expiresIn, { endpoint: 'public' | 'internal', contentDisposition? })` (usa `ResponseContentDisposition` quando informado) e `putObject(key, body, contentType)` (per `phase-03-videos/TD-14`, `phase-03-videos/TD-10`)
5. Propagar erros do SDK sem capturá-los silenciosamente — o serviço não traduz falhas de storage em sucesso nem em `null`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration: multipart round-trip, `listParts`, presign GET com `Range` e `Content-Disposition` contra o bucket de teste real | `src/storage/storage.service.integration-spec.ts` |
| `StorageModule` | Unit: compilation test | `src/storage/storage.module.spec.ts` |

**Dependencies:** SI-03.1 — MinIO e bucket de teste em execução; SI-03.2 — SDK instalado e `storageConfig` disponível

**Acceptance criteria:**

- `createMultipartUpload` → `PUT` HTTP em duas URLs de `presignUploadPart` → `listParts` retorna as duas partes com `ETag` e tamanho → `completeMultipartUpload` cria o objeto com o tamanho somado
- URLs geradas pelo cliente público usam o host de `storage.publicEndpoint`; URLs `internal` usam o host de `storage.endpoint`
- `GET` numa URL de `presignGetObject` com `Range: bytes=0-99` retorna `206` com exatamente 100 bytes
- URL de `presignGetObject` com `contentDisposition` retorna o header `Content-Disposition` com o valor informado
- `abortMultipartUpload` remove o upload: `listParts` subsequente falha com erro de upload inexistente

---

### SI-03.4 — Criar entidade `Video` e migração `videos`

**Description:** Modela o vídeo com seu ciclo de processamento, dono (canal) e identificador público único, base para o pré-cadastro do rascunho e para a URL única por vídeo.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` conforme `### Data Model → Video`: enum `VideoStatus` (`draft`, `processing`, `ready`, `failed`), propriedades e colunas exatamente como na tabela, transformer numérico em `sizeBytes`, `@ManyToOne(() => Channel)` + `@JoinColumn({ name: 'channel_id' })` sem inverso em `Channel` (per `phase-03-videos/TD-11`, `phase-03-videos/TD-05`, `phase-03-videos/TD-09`)
2. Criar a migração `CreateVideos` em `src/database/migrations/` — enum `video_status`, tabela `videos`, FK `channel_id` → `channels(id)`, índice único em `public_id`, índice em `channel_id`; `down()` remove a tabela e depois o enum (per `phase-03-videos/TD-13`)
3. Criar `src/videos/public-id.util.ts` — `generatePublicId()` com `randomBytes(8).toString('base64url')` (11 caracteres base64url, sem dependência externa) (per `phase-03-videos/TD-13`)
4. Criar `src/videos/videos.module.ts` com `TypeOrmModule.forFeature([Video])` e registrá-lo no `AppModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: unique `public_id`, FK `channel_id`, default `status = draft`, `sizeBytes` bigint como number, enum rejeita valor inválido | `src/videos/entities/video.entity.integration-spec.ts` |
| Migração `CreateVideos` | Integration: `up` cria tabela/enum, `down` remove ambos | `src/database/migrations.integration-spec.ts` |
| `generatePublicId` | Unit: 11 caracteres no alfabeto base64url | `src/videos/public-id.util.spec.ts` |
| `VideosModule` | Unit: compilation test | `src/videos/videos.module.spec.ts` |

**Dependencies:** none — depende apenas das entidades `Channel`/`User` entregues na Fase 02

**Acceptance criteria:**

- `npm run migration:run` cria a tabela `videos` e o tipo `video_status`; `npm run migration:revert` remove ambos
- Inserir dois vídeos com o mesmo `public_id` — o segundo falha por violação de unicidade
- Inserir um vídeo com `channel_id` inexistente falha por violação de FK
- Inserir um vídeo sem `status` persiste `status = draft`
- Persistir `sizeBytes = 10737418240` e reler o registro devolve o número `10737418240` (tipo `number`)

---

### SI-03.5 — Endpoint POST /videos (pré-cadastro do rascunho e início do multipart)

**Route:** POST /videos
**Test Specs:** see `nestjs-project/specs/videos-create.plan.md`
**Authorization:** Authenticated (cria o rascunho no canal do próprio chamador)

**Description:** Ao iniciar o upload, pré-cadastra automaticamente o vídeo como rascunho no canal do usuário e abre o upload multipart direto ao storage, devolvendo o necessário para o cliente enviar até 10GB sem passar bytes pela API.

**Technical actions:**

1. Adicionar `findByUserId(userId)` ao `ChannelsService` (o lookup de canal pertence ao `ChannelsModule`, já exportado) para resolver o canal dono a partir de `JwtPayload.sub`
2. Criar `src/videos/dto/create-video.dto.ts` (`filename`, `sizeBytes`, `contentType` conforme `#### Validation Rules — Video upload`) e `src/videos/dto/create-video-response.dto.ts` (`id`, `public_id`, `uploadId`, `partSize`, `partCount`, conforme `### API Contracts → POST /videos`) (per `phase-03-videos/TD-07`)
3. Criar `src/videos/videos.service.ts` com `createDraft(userId, dto)`: gera `id` com `randomUUID()`, deriva `title` (filename sem extensão, truncado em 100), chama `StorageService.createMultipartUpload(sourceKey(id), contentType)`, persiste o rascunho com `generatePublicId()` regenerando em colisão do índice único (até 3 tentativas) e, se a persistência falhar, chama `abortMultipartUpload` e relança o erro; `partSize` fixo `67108864` em `src/videos/videos.constants.ts` (per `phase-03-videos/TD-05`, `phase-03-videos/TD-13`)
4. Criar `src/videos/videos.controller.ts` com `@SkipThrottle()` na classe e `POST /videos` (201) delegando ao service via `@CurrentUser()`; decoradores `@ApiOperation`/`@ApiResponse` (201, 400, 401); `VideosModule` importa `StorageModule` e `ChannelsModule` (per `phase-03-videos/TD-05`, `openapi-docs-nestjs/TD-01`)
5. Regenerar e commitar `nestjs-project/openapi.json` com `npm run openapi:export` (per `openapi-docs-nestjs/TD-02`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.createDraft` | Unit: derivação de `title` (truncamento, nome sem extensão), retry em colisão de `public_id`, `abortMultipartUpload` quando a persistência falha (mock repo/storage) | `src/videos/videos.service.spec.ts` |
| `VideosService.createDraft` | Integration: rascunho persistido com `channel_id` do chamador e `uploadId` válido no bucket de teste | `src/videos/videos.service.integration-spec.ts` |
| `ChannelsService.findByUserId` | Integration: retorna o canal 1:1 do usuário | `src/channels/channels.service.integration-spec.ts` |

Cobertura HTTP (status, validação, auth) fica no spec externo gerado por `/plan-test-specs`.

**Dependencies:** SI-03.3 — `StorageService` para o multipart; SI-03.4 — entidade `Video`, `generatePublicId` e `VideosModule`

**Acceptance criteria:**

- `POST /videos` com `{ filename: "Minhas Férias.mp4", sizeBytes: 134217729, contentType: "video/mp4" }` retorna `201` com `id`, `public_id` de 11 caracteres base64url, `uploadId`, `partSize: 67108864` e `partCount: 3`
- Após a criação, o registro em `videos` tem `status = draft`, `channel_id` igual ao canal do chamador, `title = "Minhas Férias"`, `originalFilename`, `sizeBytes`, `mimeType = video/mp4` e `uploadId` preenchidos
- `POST /videos` com `sizeBytes: 10737418241` retorna `400` com `error: "VALIDATION_ERROR"`
- `POST /videos` com `contentType: "video/x-msvideo"` retorna `400` com `error: "VALIDATION_ERROR"`
- `POST /videos` sem `Authorization` retorna `401`
- Doze chamadas válidas seguidas em menos de 60 s retornam todas `201` (nenhum `429`)

---

### SI-03.6 — Endpoint POST /videos/{id}/upload/parts (URLs de parte sob demanda e retomada)

**Route:** POST /videos/{id}/upload/parts
**Test Specs:** see `nestjs-project/specs/videos-upload-parts.plan.md`
**Authorization:** Owner (não-dono recebe 404)

**Description:** Assina sob demanda URLs de curta duração para as partes do upload e informa as partes já enviadas, permitindo que o upload de até 10GB seja retomado sem reiniciar.

**Technical actions:**

1. Adicionar a `src/common/exceptions/domain.exception.ts` as exceções `VideoNotFoundException` (`VIDEO_NOT_FOUND`, 404), `UploadNotInProgressException` (`UPLOAD_NOT_IN_PROGRESS`, 409) e `InvalidPartNumberException` (`INVALID_PART_NUMBER`, 400), conforme `### Error Catalog` (per `phase-02-auth/TD-07`)
2. Criar `src/videos/dto/request-upload-parts.dto.ts` (`partNumbers`) e `src/videos/dto/upload-parts-response.dto.ts` (`parts: { partNumber, url }[]`, `uploadedParts: { partNumber, etag, size }[]`), conforme `### API Contracts → POST /videos/{id}/upload/parts`
3. Adicionar ao `VideosService` o helper `findOwnedOrFail(userId, id)` (busca por `id` + `channel_id` do chamador; ausente ou de outro canal → `VideoNotFoundException`) e `getUploadParts(userId, id, partNumbers)`: exige `status = draft` (senão `UploadNotInProgressException`), rejeita número acima de `ceil(sizeBytes / partSize)` com `InvalidPartNumberException`, assina cada parte com TTL 3600 s no cliente público e anexa `listParts` (per `phase-03-videos/TD-05`, `phase-03-videos/TD-03`)
4. Adicionar a rota `POST /videos/:id/upload/parts` (200, `ParseUUIDPipe`) ao `VideosController` com `@ApiOperation`/`@ApiResponse` (200, 400, 401, 404, 409) (per `openapi-docs-nestjs/TD-01`)
5. Regenerar e commitar `nestjs-project/openapi.json` com `npm run openapi:export` (per `openapi-docs-nestjs/TD-02`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getUploadParts` / `findOwnedOrFail` | Unit: vídeo inexistente, de outro canal, fora de `draft`, número de parte acima de `partCount` (mock repo/storage) | `src/videos/videos.service.spec.ts` |
| `VideosService.getUploadParts` | Integration: URL assinada aceita `PUT` no bucket de teste e a chamada seguinte lista a parte em `uploadedParts` | `src/videos/videos.service.integration-spec.ts` |

Cobertura HTTP (status, validação, auth) fica no spec externo gerado por `/plan-test-specs`.

**Dependencies:** SI-03.5 — rascunho com `uploadId`, `VideosService` e `VideosController`

**Acceptance criteria:**

- `POST /videos/{id}/upload/parts` com `{ partNumbers: [1, 2] }` pelo dono de um rascunho retorna `200` com duas entradas em `parts`, cada `url` apontando para o host de `S3_PUBLIC_ENDPOINT`
- Um `PUT` com o conteúdo da parte em `parts[0].url` armazena a parte; repetir a chamada retorna `uploadedParts` com `partNumber: 1`, `etag` e `size` da parte enviada
- O mesmo request feito por outro usuário autenticado retorna `404` com `error: "VIDEO_NOT_FOUND"`
- `partNumbers` com um valor acima do `partCount` do vídeo retorna `400` com `error: "INVALID_PART_NUMBER"`
- Para um vídeo com `status = processing`, o request retorna `409` com `error: "UPLOAD_NOT_IN_PROGRESS"`
- `partNumbers` com 101 itens retorna `400` com `error: "VALIDATION_ERROR"`

---

### SI-03.7 — Endpoint POST /videos/{id}/upload/complete e publicação do job de processamento

**Route:** POST /videos/{id}/upload/complete
**Test Specs:** see `nestjs-project/specs/videos-upload-complete.plan.md`
**Authorization:** Owner (não-dono recebe 404)

**Description:** Recebe o sinal de conclusão do upload, verifica o tamanho real contra o declarado, fecha o multipart e dispara o processamento automático publicando o job na fila em segundo plano.

**Technical actions:**

1. Criar `src/queue/video-processing.contract.ts` — nome da fila `video-processing`, job `process-video`, payload `{ videoId }` e opções `attempts: 3`, `backoff: { type: 'exponential', delay: 10000 }`, `removeOnComplete: { age: 3600, count: 1000 }`, `removeOnFail: { age: 86400 }`; registrar `BullModule.forRootAsync` (conexão `queue.host`/`queue.port`, `prefix: queue.prefix`) no `AppModule` e `BullModule.registerQueue({ name: 'video-processing' })` no `VideosModule` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-12`, `phase-03-videos/TD-15`)
2. Adicionar `UploadSizeMismatchException` (`UPLOAD_SIZE_MISMATCH`, 422) a `src/common/exceptions/domain.exception.ts`; criar `src/videos/dto/complete-upload.dto.ts` (`parts: { partNumber, etag }[]`, validação aninhada) e `src/videos/dto/complete-upload-response.dto.ts` (`id`, `status`)
3. Adicionar `completeUpload(userId, id, parts)` ao `VideosService`: `findOwnedOrFail`; `status ≠ draft` → `UploadNotInProgressException`; soma de `listParts` ≠ `sizeBytes` → `UploadSizeMismatchException` sem alterar o vídeo; `completeMultipartUpload` com as partes em ordem crescente (per `phase-03-videos/TD-05`, `phase-03-videos/TD-06`)
4. Na sequência de `completeUpload`, atualizar `status` para `processing` com `UPDATE ... WHERE id = :id AND status = 'draft'` (0 linhas afetadas → `UploadNotInProgressException`, protege chamadas concorrentes) e então `queue.add('process-video', { videoId }, { ...opções, jobId: videoId })`; falha em `queue.add` propaga o erro (sem captura silenciosa) (per `phase-03-videos/TD-11`, `phase-03-videos/TD-01`)
5. Adicionar a rota `POST /videos/:id/upload/complete` (202, `ParseUUIDPipe`) ao `VideosController` com `@ApiOperation`/`@ApiResponse` (202, 400, 401, 404, 409, 422) e regenerar `nestjs-project/openapi.json` (per `openapi-docs-nestjs/TD-01`, `openapi-docs-nestjs/TD-02`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.completeUpload` | Unit: tamanho divergente mantém `draft` e não publica job, fora de `draft` → 409, update condicional sem linhas → 409, job publicado com `jobId = videoId` (mock repo/storage/queue) | `src/videos/videos.service.spec.ts` |
| `VideosService.completeUpload` | Integration: com MinIO e Valkey reais (prefixo de teste), o objeto `videos/{videoId}/source` existe e há job `process-video` com `jobId = videoId` na fila | `src/videos/videos.service.integration-spec.ts` |
| `VideosModule` | Unit: compilation test com `BullModule.registerQueue` | `src/videos/videos.module.spec.ts` |

Cobertura HTTP (status, validação, auth) fica no spec externo gerado por `/plan-test-specs`.

**Dependencies:** SI-03.6 — `findOwnedOrFail`, exceções de vídeo e partes enviadas pelo fluxo de URLs; SI-03.2 — `queueConfig` e BullMQ instalados

**Acceptance criteria:**

- Com todas as partes enviadas, `POST /videos/{id}/upload/complete` com a lista `{ partNumber, etag }` retorna `202` com `{ id, status: "processing" }`
- Após o `202`, o vídeo tem `status = processing`, o objeto `videos/{id}/source` existe com `sizeBytes` bytes e a fila `video-processing` contém um job `process-video` com `jobId` igual ao `id` do vídeo
- Com uma parte faltando, a chamada retorna `422` com `error: "UPLOAD_SIZE_MISMATCH"` e o vídeo continua `draft`; após enviar a parte faltante, uma nova chamada retorna `202`
- Uma segunda chamada de `complete` para o mesmo vídeo retorna `409` com `error: "UPLOAD_NOT_IN_PROGRESS"` e não cria outro job
- A chamada feita por outro usuário autenticado retorna `404` com `error: "VIDEO_NOT_FOUND"`

---

### SI-03.8 — Infra: entrypoint do worker de vídeo e serviço Compose

**Description:** Cria o container isolado do worker de vídeo no mesmo codebase, com entrypoint próprio sem HTTP, compartilhando entidade, configuração e migrações com a API.

**Technical actions:**

1. Criar `src/worker/worker.module.ts` — importa `ConfigModule.forRoot` com as opções de `src/config/config-module.options.ts`, `TypeOrmModule.forRootAsync` (mesma fábrica `databaseConfig` do `AppModule`), `TypeOrmModule.forFeature([Video])`, `BullModule.forRootAsync` (`queueConfig`) + `registerQueue({ name: 'video-processing' })` e `StorageModule`; não importa controllers nem `AuthModule` (per `phase-03-videos/TD-08`)
2. Criar `src/worker.ts` — `NestFactory.createApplicationContext(WorkerModule)` com `enableShutdownHooks()` (sem `listen`) (per `phase-03-videos/TD-08`)
3. Adicionar ao `package.json` os scripts `start:worker:dev` (`nest start --watch --entryFile worker`) e `start:worker:prod` (`node dist/worker`)
4. Adicionar ao `compose.yaml` o serviço `video-worker` — mesmo `build`/volume do `nestjs-api`, `command: npm run start:worker:dev`, `depends_on` `db` (`service_healthy`), `valkey` (`service_healthy`) e `minio-init` (`service_completed_successfully`), sem portas publicadas (per `phase-03-videos/TD-08`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `WorkerModule` | Unit: compilation test | `src/worker/worker.module.spec.ts` |

**Dependencies:** SI-03.2 — `config-module.options.ts` e `queueConfig`; SI-03.3 — `StorageModule`; SI-03.4 — entidade `Video`

**Acceptance criteria:**

- `docker compose up -d video-worker` deixa o container em execução e os logs mostram o contexto Nest inicializado sem servidor HTTP
- O serviço `video-worker` não publica portas (`docker compose port video-worker 3000` não retorna mapeamento)
- `docker compose stop video-worker` encerra o processo de forma limpa (exit code 0)
- Com uma variável obrigatória de storage ausente, o `video-worker` falha na inicialização com o mesmo erro de validação Joi da API

---

### SI-03.9 — Implementar adaptadores de ffprobe e ffmpeg

**Description:** Encapsula FFmpeg do sistema atrás de adaptadores tipados — extração de duração e metadados com validação de formato e captura do frame da thumbnail — mantendo o processo filho fora da lógica de negócio do worker.

**Technical actions:**

1. Criar `src/worker/media/media.errors.ts` — erros de domínio `UnsupportedFormatError` (formato fora da allowlist) e `CorruptFileError` (ffprobe falha, saída não parseável ou nenhum stream de vídeo), cada um carregando o `failureReason` correspondente (`UNSUPPORTED_FORMAT` / `CORRUPT_FILE`) (per `phase-03-videos/TD-12`)
2. Criar `src/worker/media/media-format.ts` — `classifyFormat(probe)`: família mp4 (`format_name` contendo `mp4`/`mov`) → `video/mp4`; `matroska,webm` com codec de vídeo `vp8`/`vp9`/`av1` → `video/webm`; qualquer outro → `UnsupportedFormatError` (per `phase-03-videos/TD-07`)
3. Criar `src/worker/media/ffprobe.adapter.ts` — executa `ffprobe -v error -print_format json -show_format -show_streams <input>` via `execFile` de `node:child_process` com timeout, aceita caminho local ou URL HTTP (leituras com Range), e devolve `{ durationMs, width, height, videoCodec, audioCodec | null, mimeType }` tipado (per `phase-03-videos/TD-09`, `phase-03-videos/TD-10`)
4. Criar `src/worker/media/thumbnail.adapter.ts` — `extractFrame(input, durationMs)`: posição em 10% da duração (`0s` quando a duração é menor que 1 s), `ffmpeg -ss <t> -i <input> -frames:v 1 -f image2 -c:v mjpeg pipe:1`, retorna `Buffer` JPEG (per `phase-03-videos/TD-09`)
5. Criar `src/worker/media/media.module.ts` exportando os dois adaptadores; os testes geram vídeos curtos em diretório temporário com `ffmpeg -f lavfi` (sem binários commitados)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `classifyFormat` | Unit: mp4, webm vp9, matroska com h264, avi | `src/worker/media/media-format.spec.ts` |
| `FfprobeAdapter` | Integration: ffprobe real sobre mp4 h264/aac, webm sem áudio, avi e arquivo corrompido gerados no teste | `src/worker/media/ffprobe.adapter.integration-spec.ts` |
| `ThumbnailAdapter` | Integration: ffmpeg real extrai JPEG em 10% e em `0s` para vídeo curto | `src/worker/media/thumbnail.adapter.integration-spec.ts` |

**Dependencies:** SI-03.1 — `ffmpeg`/`ffprobe` instalados na imagem

**Acceptance criteria:**

- Sondar um mp4 de 2 s, 320×240, h264/aac retorna `durationMs` entre 1900 e 2100, `width: 320`, `height: 240`, `videoCodec: "h264"`, `audioCodec: "aac"`, `mimeType: "video/mp4"`
- Sondar um webm vp9 sem áudio retorna `audioCodec: null` e `mimeType: "video/webm"`
- Sondar um avi lança `UnsupportedFormatError`; sondar bytes aleatórios lança `CorruptFileError`
- A extração do frame de um vídeo de 2 s retorna bytes que começam com `FF D8` (JPEG) capturados em 0,2 s; para um vídeo de 0,5 s a captura ocorre em `0s`

---

### SI-03.10 — Implementar `VideoProcessor`: extração de metadados, thumbnail e falhas

**Description:** Processa automaticamente cada vídeo enviado — extrai duração e metadados, gera a thumbnail a partir de um frame e conclui em `ready` — aplicando a política de retry com falha terminal classificada.

**Technical actions:**

1. Criar `src/worker/video-processing.service.ts` — único escritor do worker sobre `videos`: `findProcessable(videoId)` (retorna o vídeo apenas se `status = processing`), `markReady(videoId, metadata)` (grava `durationMs`, `width`, `height`, `videoCodec`, `audioCodec`, sobrescreve `mimeType` com o formato detectado e define `status = ready`; não altera `sizeBytes`/`originalFilename`) e `markFailed(videoId, failureReason)` (per `phase-03-videos/TD-09`, `phase-03-videos/TD-11`, `phase-03-videos/TD-12`)
2. Criar `src/worker/video.processor.ts` — `@Processor('video-processing')` estendendo `WorkerHost`; `process(job)`: carrega via `findProcessable` (vídeo ausente ou fora de `processing` → retorna sem efeito, reentrega idempotente), gera URL `presignGetObject(sourceKey, 900, { endpoint: 'internal' })`, sonda com `FfprobeAdapter`, extrai o frame com `ThumbnailAdapter`, grava com `putObject(thumbnailKey, jpeg, 'image/jpeg')` e chama `markReady` (per `phase-03-videos/TD-10`, `phase-03-videos/TD-04`, `phase-03-videos/TD-01`)
3. Em `process`, converter `UnsupportedFormatError`/`CorruptFileError` em `UnrecoverableError` do BullMQ com o `failureReason` como mensagem; demais erros são relançados para o retry com backoff (per `phase-03-videos/TD-12`)
4. Adicionar `@OnWorkerEvent('failed')` ao `VideoProcessor`: quando o erro é `UnrecoverableError` ou `job.attemptsMade >= job.opts.attempts`, chama `markFailed` com o código do erro (`UNSUPPORTED_FORMAT`/`CORRUPT_FILE`) ou `PROCESSING_ERROR` (per `phase-03-videos/TD-12`)
5. Registrar `VideoProcessingService`, `VideoProcessor` e `MediaModule` no `WorkerModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessor` | Unit: mapeamento para `UnrecoverableError`, detecção de falha terminal vs. tentativa intermediária, retorno idempotente fora de `processing` (mock service/adapters/storage) | `src/worker/video.processor.spec.ts` |
| `VideoProcessingService` | Integration: `markReady` grava metadados sem tocar `sizeBytes`; `markFailed` grava `failureReason`; `findProcessable` ignora vídeos fora de `processing` | `src/worker/video-processing.service.integration-spec.ts` |

**Dependencies:** SI-03.7 — contrato do job `process-video` e vídeos em `processing`; SI-03.8 — `WorkerModule`; SI-03.9 — adaptadores de mídia

**Acceptance criteria:**

- Um job para um vídeo em `processing` com um mp4 válido termina com `status = ready`, `durationMs`, `width`, `height`, `videoCodec` preenchidos e o objeto `videos/{id}/thumbnail.jpg` existindo com `Content-Type: image/jpeg`
- Um vídeo declarado `video/mp4` cujo arquivo real é webm vp9 termina `ready` com `mimeType = video/webm` e `sizeBytes` inalterado
- Um arquivo avi termina com `status = failed` e `failureReason = UNSUPPORTED_FORMAT` após uma única tentativa (o job não é reexecutado)
- Uma falha de leitura do storage é tentada 3 vezes e, ao esgotar, o vídeo fica `failed` com `failureReason = PROCESSING_ERROR`
- Reentregar o job de um vídeo já `ready` não altera o registro nem regrava a thumbnail

---

### SI-03.11 — Endpoint GET /videos/{id} (status, metadados e thumbnail do dono)

**Route:** GET /videos/{id}
**Test Specs:** see `nestjs-project/specs/videos-get.plan.md`
**Authorization:** Owner (não-dono recebe 404)

**Description:** Torna o pipeline assíncrono observável pelo dono do vídeo: status de processamento, metadados extraídos, motivo de falha e a thumbnail gerada quando o vídeo está pronto.

**Technical actions:**

1. Criar `src/videos/dto/video-response.dto.ts` com os campos de `### API Contracts → GET /videos/{id}` (`id`, `public_id`, `title`, `status`, `originalFilename`, `sizeBytes`, `mimeType`, `durationMs`, `width`, `height`, `videoCodec`, `audioCodec`, `failureReason`, `thumbnailUrl`, `created_at`, `updated_at`) (per `phase-03-videos/TD-11`)
2. Adicionar `findOwnedDetail(userId, id)` ao `VideosService`: `findOwnedOrFail` e, apenas quando `status = ready`, `thumbnailUrl` via `presignGetObject(thumbnailKey(id), 3600, { endpoint: 'public' })`; caso contrário `thumbnailUrl: null` (per `phase-03-videos/TD-14`, `phase-03-videos/TD-04`)
3. Adicionar a rota `GET /videos/:id` (200, `ParseUUIDPipe`) ao `VideosController` com `@ApiOperation`/`@ApiResponse` (200, 400, 401, 404) (per `openapi-docs-nestjs/TD-01`)
4. Regenerar e commitar `nestjs-project/openapi.json` com `npm run openapi:export` (per `openapi-docs-nestjs/TD-02`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.findOwnedDetail` | Unit: `thumbnailUrl` presente só em `ready`, campos de metadados nulos antes do processamento (mock repo/storage) | `src/videos/videos.service.spec.ts` |

Cobertura HTTP (status, validação, auth) fica no spec externo gerado por `/plan-test-specs`.

**Dependencies:** SI-03.6 — `findOwnedOrFail`; SI-03.10 — vídeos chegam a `ready` com thumbnail e a `failed` com `failureReason`

**Acceptance criteria:**

- `GET /videos/{id}` pelo dono de um vídeo `ready` retorna `200` com os metadados preenchidos e `thumbnailUrl` cujo `GET` responde `200` com `Content-Type: image/jpeg`
- `GET /videos/{id}` de um vídeo `draft` retorna `200` com `status: "draft"`, `thumbnailUrl: null` e `durationMs`, `width`, `height`, `videoCodec`, `audioCodec` nulos
- `GET /videos/{id}` de um vídeo `failed` retorna `failureReason` com o código gravado pelo worker
- A mesma chamada feita por outro usuário autenticado retorna `404` com `error: "VIDEO_NOT_FOUND"`
- `GET /videos/not-a-uuid` retorna `400` com `error: "VALIDATION_ERROR"`

---

### SI-03.12 — Endpoints GET /videos/{publicId}/stream e /download (redirect presignado)

**Route:** GET /videos/{publicId}/stream, GET /videos/{publicId}/download
**Test Specs:** see `nestjs-project/specs/videos-stream-download.plan.md`
**Authorization:** Owner, apenas para vídeos `ready` (demais casos recebem 404)

**Description:** Entrega reprodução via streaming e download do vídeo pela URL única (`public_id`), redirecionando para o storage, que atende `Range`/206, sem passar bytes pela API.

**Technical actions:**

1. Criar `src/videos/content-disposition.util.ts` — `buildAttachmentDisposition(originalFilename)` gera `attachment; filename="<fallback ASCII>"; filename*=UTF-8''<percent-encoded>` (RFC 6266) (per `phase-03-videos/TD-14`)
2. Adicionar ao `VideosService` o helper `findOwnedReadyByPublicIdOrFail(userId, publicId)` (busca por `public_id` + `channel_id` do chamador + `status = ready`; qualquer falha → `VideoNotFoundException`) e os métodos `getStreamUrl` (presign GET de `sourceKey`, TTL 3600 s, endpoint público) e `getDownloadUrl` (TTL 900 s, `contentDisposition` do util) (per `phase-03-videos/TD-14`, `phase-03-videos/TD-13`)
3. Adicionar ao `VideosController` as rotas `GET /videos/:publicId/stream` e `GET /videos/:publicId/download` com `@Redirect()` (302, retornando `{ url }`) e `@Header('Cache-Control', 'no-store')`, delegando ao service (per `phase-03-videos/TD-14`)
4. Documentar as rotas com `@ApiOperation`/`@ApiResponse` (302 com header `Location`, 401, 404) e regenerar `nestjs-project/openapi.json` (per `openapi-docs-nestjs/TD-01`, `openapi-docs-nestjs/TD-02`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `buildAttachmentDisposition` | Unit: nome ASCII, nome com acentos, aspas e barras no nome | `src/videos/content-disposition.util.spec.ts` |
| `VideosService.getStreamUrl` / `getDownloadUrl` | Unit: vídeo não `ready`, de outro canal ou inexistente → `VideoNotFoundException`; TTLs 3600/900 e `contentDisposition` repassados ao storage (mock repo/storage) | `src/videos/videos.service.spec.ts` |

Cobertura HTTP (status, validação, auth) fica no spec externo gerado por `/plan-test-specs`.

**Dependencies:** SI-03.6 — padrão de lookup por dono e `VideoNotFoundException`; SI-03.10 — vídeos chegam a `ready`

**Acceptance criteria:**

- `GET /videos/{publicId}/stream` pelo dono de um vídeo `ready` retorna `302` com `Location` no host de `S3_PUBLIC_ENDPOINT` e `Cache-Control: no-store`
- Seguir o `Location` do stream com `Range: bytes=0-99` retorna `206` com 100 bytes do vídeo original
- Seguir o `Location` de `GET /videos/{publicId}/download` retorna o header `Content-Disposition` com `attachment` e o nome original (inclusive caracteres não ASCII em `filename*`)
- Para um vídeo em `processing`, `GET /videos/{publicId}/stream` retorna `404` com `error: "VIDEO_NOT_FOUND"`
- As duas rotas chamadas por outro usuário autenticado retornam `404` com `error: "VIDEO_NOT_FOUND"`; sem `Authorization` retornam `401`

---

### SI-03.13 — Verificar o pipeline ponta a ponta com worker in-process

**Description:** Prova o fluxo completo da fase — pré-cadastro, upload multipart direto ao storage, conclusão, processamento automático com thumbnail e streaming — exercitando a fila e o storage reais de forma determinística ao lado de um worker de desenvolvimento ativo.

**Technical actions:**

1. Criar `test/helpers/video-fixtures.ts` — gera em diretório temporário, com `ffmpeg -f lavfi`, um mp4 h264/aac de 2 s e um avi curto, e os divide em partes para o upload (per `phase-03-videos/TD-15`)
2. Criar `test/videos-pipeline.e2e-spec.ts` — sobe a aplicação HTTP a partir do `AppModule` reproduzindo os pipes/filtros globais do `main.ts` e, no mesmo processo, um contexto do `WorkerModule` com `VideoProcessor`, ambos com o bucket e o prefixo de fila de teste de `test/setup-test-env.ts` (per `phase-03-videos/TD-15`, `phase-03-videos/TD-08`)
3. Isolar o estado entre testes: limpar `videos` via `dataSource.query`, remover objetos do bucket de teste e `obliterate` da fila `video-processing` com o prefixo de teste em `afterEach`; fechar app, contexto do worker e conexões em `afterAll`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Pipeline upload → processamento → stream | E2E: fluxo feliz até `ready` e stream com `Range`; arquivo avi termina `failed` com `UNSUPPORTED_FORMAT` | `test/videos-pipeline.e2e-spec.ts` |

**Dependencies:** SI-03.7 — conclusão do upload e publicação do job; SI-03.10 — `VideoProcessor`; SI-03.11 — leitura de status; SI-03.12 — stream

**Acceptance criteria:**

- O fluxo `POST /videos` → `POST /videos/{id}/upload/parts` → `PUT` das partes → `POST /videos/{id}/upload/complete` leva o vídeo a `status: "ready"` em `GET /videos/{id}` com `durationMs` entre 1900 e 2100 e `thumbnailUrl` não nulo
- Após `ready`, `GET /videos/{publicId}/stream` seguido do `Location` com `Range: bytes=0-1023` retorna `206` com 1024 bytes
- O mesmo fluxo com um arquivo avi termina com `status: "failed"` e `failureReason: "UNSUPPORTED_FORMAT"` em `GET /videos/{id}`
- Com o serviço `video-worker` de desenvolvimento em execução, os jobs criados pela suíte são consumidos apenas pelo worker in-process (o vídeo de teste nunca é processado pelo container)

---

## Technical Specifications

### Data Model

#### Video

Table `videos`. Entity properties use the identifiers fixed in the TDs verbatim; camelCase properties map to snake_case columns via `@Column({ name })`, matching every existing table (`channels.user_id`, `created_at`).

| Field | Column | Type | Constraints |
|-------|--------|------|-------------|
| id | id | uuid | PK, generated — internal identifier, never used in public routes (per phase-03-videos/TD-13) |
| public_id | public_id | varchar(11) | unique, not null — random 11-char base64url generated at draft creation; unique-index collision regenerates (per phase-03-videos/TD-13, TD-05) |
| channel_id | channel_id | uuid | FK → `channels.id`, not null, indexed — owner is the uploader's 1:1 channel (per phase-03-videos/TD-05) |
| title | title | varchar(100) | not null — defaults to the filename without extension, truncated to 100 chars (per phase-03-videos/TD-05) |
| status | status | enum `video_status` (`draft`, `processing`, `ready`, `failed`) | not null, default `draft` — processing lifecycle only, not publication (per phase-03-videos/TD-11) |
| originalFilename | original_filename | varchar(255) | not null — set at draft; feeds the download `Content-Disposition` (per phase-03-videos/TD-05, TD-14) |
| sizeBytes | size_bytes | bigint | not null — declared at draft (1 byte to 10 GiB), verified at `complete`, never rewritten by the worker; number transformer (pg returns bigint as string; 10 GiB < 2^53) (per phase-03-videos/TD-05, TD-09) |
| mimeType | mime_type | varchar(50) | not null — set from the declared `contentType` at draft; overwritten by the worker with the ffprobe-detected format when it is in the allowlist (per phase-03-videos/TD-05, TD-09, TD-07) |
| uploadId | upload_id | text | not null — S3 multipart `UploadId` created at draft; used by `upload/parts` and `complete` (per phase-03-videos/TD-05) |
| durationMs | duration_ms | integer | nullable until `ready` (per phase-03-videos/TD-09) |
| width | width | integer | nullable until `ready` (per phase-03-videos/TD-09) |
| height | height | integer | nullable until `ready` (per phase-03-videos/TD-09) |
| videoCodec | video_codec | varchar(50) | nullable until `ready` (per phase-03-videos/TD-09) |
| audioCodec | audio_codec | varchar(50) | nullable — stays null for audio-less files (per phase-03-videos/TD-09) |
| failureReason | failure_reason | varchar(32) | nullable — set only when `status = failed`; one of `UNSUPPORTED_FORMAT` \| `CORRUPT_FILE` \| `PROCESSING_ERROR` (per phase-03-videos/TD-12) |
| created_at | created_at | timestamp | `@CreateDateColumn()` (existing entity convention) |
| updated_at | updated_at | timestamp | `@UpdateDateColumn()` (existing entity convention) |

**Relations:** `Video` many-to-one `Channel` via `channel_id` (owning side on `Video`, `@JoinColumn({ name: 'channel_id' })`). No inverse `videos` collection is added to `Channel` — `ChannelsModule` stays free of the videos domain (Single Responsibility).
**Indexes:** unique on `public_id`; non-unique on `channel_id`.
**Migration:** creates enum type `video_status` and table `videos` with the FK to `channels(id)`; `down()` drops the table, then the enum type.

#### Object storage layout

Single private bucket; deterministic per-video prefixes make worker retries idempotent (per phase-03-videos/TD-04). Tests use a dedicated bucket created by the same Compose init service (per phase-03-videos/TD-15, TD-02 revision).

| Object | Key | Written by |
|--------|-----|-----------|
| Source video | `videos/{videoId}/source` | Client, via presigned multipart part URLs (per phase-03-videos/TD-05) |
| Thumbnail | `videos/{videoId}/thumbnail.jpg` | Worker — single JPEG frame at ~10% of duration, falling back to `0s` for very short videos (per phase-03-videos/TD-09) |

### API Contracts

All endpoints below require `Authorization: Bearer <access_token>` (global JWT guard inherited from phase-02-auth/TD-02; anonymous calls get 401) and live on `VideosController`, which carries `@SkipThrottle()` because `ThrottlerGuard` is a global `APP_GUARD` (per phase-03-videos/TD-05 revision ICC-1). Domain errors use the inherited envelope `{ statusCode, error, message }` (per phase-02-auth/TD-07); request validation errors use `400 VALIDATION_ERROR`. Each endpoint is documented in OpenAPI with explicit `@ApiOperation` / `@ApiResponse` decorators and the export is regenerated (per openapi-docs-nestjs/TD-01, TD-02).

#### POST /videos (SI-03.4)

**Request headers:**
- Authorization: Bearer <access_token>
- Content-Type: application/json

**Request body:**
- filename: string, required — original file name, 1–255 characters
- sizeBytes: integer, required — 1 to 10737418240 (10 GiB)
- contentType: string, required — `video/mp4` or `video/webm` (per phase-03-videos/TD-07)

**Response 201:**
- id: string (uuid)
- public_id: string — 11-char base64url
- uploadId: string — S3 multipart upload id
- partSize: integer — fixed 67108864 (64 MiB)
- partCount: integer — `ceil(sizeBytes / partSize)`, at most 160

**Error responses:**
- 400 VALIDATION_ERROR: when the body fails validation (missing field, size out of range, content type outside the allowlist)
- 401 Unauthorized: when the access token is missing or invalid

**Side effects:** creates the `draft` row owned by the caller's channel (`title` = filename without extension, ≤100 chars; `originalFilename`, `sizeBytes`, `mimeType` = `contentType`, `uploadId`) and starts the multipart upload for key `videos/{videoId}/source` (per phase-03-videos/TD-05).

---

#### POST /videos/{id}/upload/parts (SI-03.5)

**Request headers:**
- Authorization: Bearer <access_token>
- Content-Type: application/json

**Path parameters:**
- id: string (uuid), required

**Request body:**
- partNumbers: integer[], required — 1 to 100 unique items, each between 1 and the video's `partCount`

**Response 200:**
- parts: array of `{ partNumber: integer, url: string }` — presigned `UploadPart` URLs signed against the public endpoint, TTL 3600 s (per phase-03-videos/TD-05, TD-03)
- uploadedParts: array of `{ partNumber: integer, etag: string, size: integer }` — parts already stored (`ListParts`), so the client can resume

**Error responses:**
- 400 VALIDATION_ERROR: when `id` is not a uuid or `partNumbers` fails validation
- 401 Unauthorized: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when the video does not exist or is not owned by the caller's channel
- 409 UPLOAD_NOT_IN_PROGRESS: when the video is no longer `draft`
- 400 INVALID_PART_NUMBER: when a requested part number exceeds the video's `partCount`

---

#### POST /videos/{id}/upload/complete (SI-03.6)

**Request headers:**
- Authorization: Bearer <access_token>
- Content-Type: application/json

**Path parameters:**
- id: string (uuid), required

**Request body:**
- parts: array of `{ partNumber: integer, etag: string }`, required — 1 to 160 items, ascending unique `partNumber` (per phase-03-videos/TD-06)

**Response 202:**
- id: string (uuid)
- status: `processing`

**Error responses:**
- 400 VALIDATION_ERROR: when `id` is not a uuid or `parts` fails validation
- 401 Unauthorized: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when the video does not exist or is not owned by the caller's channel
- 409 UPLOAD_NOT_IN_PROGRESS: when the video is no longer `draft` (e.g., `complete` already called)
- 422 UPLOAD_SIZE_MISMATCH: when the `ListParts` total differs from the declared `sizeBytes`; the video stays `draft` so the client can upload the missing parts and retry (per phase-03-videos/TD-05)

**Side effects:** `CompleteMultipartUpload`, status `draft → processing`, enqueue `process-video` with `jobId = videoId` (per phase-03-videos/TD-06, TD-01, TD-11).

---

#### GET /videos/{id} (SI-03.8)

**Request headers:**
- Authorization: Bearer <access_token>

**Path parameters:**
- id: string (uuid), required

**Response 200:**
- id: string (uuid)
- public_id: string
- title: string
- status: `draft` | `processing` | `ready` | `failed`
- originalFilename: string
- sizeBytes: integer
- mimeType: string
- durationMs: integer | null
- width: integer | null
- height: integer | null
- videoCodec: string | null
- audioCodec: string | null
- failureReason: `UNSUPPORTED_FORMAT` | `CORRUPT_FILE` | `PROCESSING_ERROR` | null
- thumbnailUrl: string | null — presigned GET for `videos/{videoId}/thumbnail.jpg`, TTL 3600 s, only when `ready` (per phase-03-videos/TD-14, TD-11)
- created_at: string (ISO-8601)
- updated_at: string (ISO-8601)

**Error responses:**
- 400 VALIDATION_ERROR: when `id` is not a uuid
- 401 Unauthorized: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when the video does not exist or is not owned by the caller's channel

---

#### GET /videos/{publicId}/stream (SI-03.9)

**Request headers:**
- Authorization: Bearer <access_token>

**Path parameters:**
- publicId: string, required — the video's `public_id` (per phase-03-videos/TD-13)

**Response 302:**
- `Location`: presigned GET for `videos/{videoId}/source`, TTL 3600 s; the storage server answers `Range` requests with 206 (per phase-03-videos/TD-14)
- `Cache-Control: no-store`

**Error responses:**
- 401 Unauthorized: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when no video has this `public_id`, it is not `ready`, or it is not owned by the caller's channel (per phase-03-videos/TD-14)

---

#### GET /videos/{publicId}/download (SI-03.9)

**Request headers:**
- Authorization: Bearer <access_token>

**Path parameters:**
- publicId: string, required — the video's `public_id`

**Response 302:**
- `Location`: presigned GET for `videos/{videoId}/source`, TTL 900 s, with `ResponseContentDisposition: attachment; filename*=UTF-8''{encoded originalFilename}` (RFC 6266) (per phase-03-videos/TD-14)
- `Cache-Control: no-store`

**Error responses:**
- 401 Unauthorized: when the access token is missing or invalid
- 404 VIDEO_NOT_FOUND: when no video has this `public_id`, it is not `ready`, or it is not owned by the caller's channel

---

#### Validation Rules — Video upload

- `filename`: required string, trimmed, 1–255 characters
- `sizeBytes`: required integer, 1 ≤ value ≤ 10737418240
- `contentType`: required, one of `video/mp4`, `video/webm`
- `partNumbers`: required array, 1–100 unique integers ≥ 1; values above the video's `partCount` rejected by the service as 400 INVALID_PART_NUMBER
- `parts`: required array, 1–160 items; each `partNumber` integer ≥ 1 (unique, ascending), each `etag` non-empty string
- `id` path params: `ParseUUIDPipe` (invalid → 400 VALIDATION_ERROR via the inherited validation filter)

### Authorization Matrix

Phase 03 is private by default: every video route is owner-only; a non-owner gets 404 (never 403) so video existence does not leak. Fase 04 adds visibility/publication and Fase 05 opens anonymous access without changing these routes (per phase-03-videos/TD-14 revision OQ-1, TD-11). Ownership = `video.channel_id` equals the caller's channel id, checked in `VideosService` (not in the controller).

| Endpoint | Anonymous | Authenticated (non-owner) | Owner |
|----------|-----------|---------------------------|-------|
| POST /videos | ✗ (401) | ✓ (creates a draft in the caller's own channel) | — |
| POST /videos/{id}/upload/parts | ✗ (401) | ✗ (404) | ✓ |
| POST /videos/{id}/upload/complete | ✗ (401) | ✗ (404) | ✓ |
| GET /videos/{id} | ✗ (401) | ✗ (404) | ✓ |
| GET /videos/{publicId}/stream | ✗ (401) | ✗ (404) | ✓ (only when `ready`) |
| GET /videos/{publicId}/download | ✗ (401) | ✗ (404) | ✓ (only when `ready`) |

### Error Catalog

Envelope inherited from phase-02-auth/TD-07: `{ statusCode, error, message }`, emitted by the existing `DomainExceptionFilter` for `DomainException` subclasses; validation failures keep the existing `400 VALIDATION_ERROR` shape. New domain exceptions are added to `src/common/exceptions/domain.exception.ts`.

| errorCode | HTTP | Trigger |
|-----------|------|---------|
| VIDEO_NOT_FOUND | 404 | Video id / `public_id` does not exist, is not owned by the caller's channel, or (stream/download only) is not `ready` |
| UPLOAD_NOT_IN_PROGRESS | 409 | `upload/parts` or `upload/complete` called on a video whose status is not `draft` |
| INVALID_PART_NUMBER | 400 | `upload/parts` requests a part number greater than the video's `partCount` |
| UPLOAD_SIZE_MISMATCH | 422 | `upload/complete` finds that the `ListParts` total differs from the declared `sizeBytes`; video stays `draft` |
| VALIDATION_ERROR | 400 | Request body / path parameter fails DTO or pipe validation (inherited) |

**Processing failure reasons** — persisted in `videos.failure_reason` by the worker, never returned as HTTP errors; surfaced through `GET /videos/{id}` (per phase-03-videos/TD-12):

| failureReason | Trigger | Retried |
|---------------|---------|---------|
| UNSUPPORTED_FORMAT | ffprobe detects a container/format outside the mp4/webm allowlist (per phase-03-videos/TD-07, TD-09) | No — thrown as `UnrecoverableError` |
| CORRUPT_FILE | ffprobe cannot parse the file or finds no video stream | No — thrown as `UnrecoverableError` |
| PROCESSING_ERROR | Any other failure (storage read, ffmpeg frame extraction, thumbnail upload) after all attempts are exhausted | Yes — up to 3 attempts |

### Events/Messages

#### process-video (queue `video-processing`)

**Payload:**

```json
{ "videoId": "uuid" }
```

**Job options:** `jobId = videoId` (deduplication), `attempts: 3`, `backoff: { type: 'exponential', delay: 10000 }` (10s, 20s), bounded `removeOnComplete` / `removeOnFail` (per phase-03-videos/TD-01, TD-12).
**Producer:** `VideosService` on `POST /videos/{id}/upload/complete`, after the status moves to `processing` (per phase-03-videos/TD-06, TD-08)
**Consumer:** `VideoProcessor` (`@Processor('video-processing')`, `WorkerHost`) in `WorkerModule`, running in the separate worker entrypoint / Compose service (per phase-03-videos/TD-08)
**Trigger:** upload completion confirmed by the owner; the payload carries only `videoId` and the worker reloads state from the DB (per phase-03-videos/TD-01)
**Processing:** ffprobe reads the source through a presigned internal-endpoint URL (Range reads, no full download — per phase-03-videos/TD-10) → validate format against the allowlist → extract `durationMs`, `width`, `height`, `videoCodec`, `audioCodec`, detected `mimeType` → ffmpeg extracts one JPEG frame at ~10% of duration (fallback `0s`) → upload to `videos/{videoId}/thumbnail.jpg` → status `ready` (per phase-03-videos/TD-09, TD-11).
**Failure handling:** permanent errors throw `UnrecoverableError` (no retry); on the terminal failure (`UnrecoverableError` or `attemptsMade >= attempts`) the worker sets `status = failed` and `failureReason` (per phase-03-videos/TD-12).
**Delivery semantics:** at-least-once (BullMQ stalled-job recovery may redeliver); processing is idempotent because object keys are deterministic and the DB write is a single status/metadata update (per phase-03-videos/TD-01, TD-04)
**Test isolation:** tests use a dedicated queue prefix and bucket and run the processor in-process, so a live dev worker never consumes test jobs (per phase-03-videos/TD-15)

---

## Dependency Map

```
SI-03.1 (root) — Compose: valkey, minio, minio-init; ffmpeg na imagem
├── SI-03.2 — depends on SI-03.1 (variáveis apontam para serviços e buckets existentes)
│   └── SI-03.3 — depends on SI-03.1, SI-03.2 (SDK, storageConfig e MinIO no ar)
│       └── SI-03.5 — depends on SI-03.3, SI-03.4 (multipart + entidade Video)
│           └── SI-03.6 — depends on SI-03.5 (rascunho com uploadId, service e controller)
│               └── SI-03.7 — depends on SI-03.6, SI-03.2 (lookup por dono, partes enviadas, queueConfig)
│                   └── SI-03.10 — depends on SI-03.7, SI-03.8, SI-03.9 (contrato do job, WorkerModule, adaptadores)
│                       ├── SI-03.11 — depends on SI-03.6, SI-03.10 (lookup por dono; vídeos ready/failed)
│                       ├── SI-03.12 — depends on SI-03.6, SI-03.10 (lookup por dono; vídeos ready)
│                       └── SI-03.13 — depends on SI-03.7, SI-03.10, SI-03.11, SI-03.12 (pipeline completo)
├── SI-03.8 — depends on SI-03.2, SI-03.3, SI-03.4 (config compartilhada, StorageModule, entidade Video)
└── SI-03.9 — depends on SI-03.1 (ffmpeg/ffprobe instalados)
SI-03.4 (root, independent) — entidade Video + migração (usa apenas Channel/User da Fase 02)
```

---

## Deliverables

- [ ] SI-03.1 — Infra: serviços Compose de fila e storage e imagem com FFmpeg
- [ ] SI-03.2 — Infra: dependências e namespaces de configuração `storage` e `queue`
- [ ] SI-03.3 — Implementar `StorageModule` com clientes S3 interno e público
- [ ] SI-03.4 — Criar entidade `Video` e migração `videos`
- [ ] SI-03.5 — Endpoint POST /videos (pré-cadastro do rascunho e início do multipart)
- [ ] SI-03.6 — Endpoint POST /videos/{id}/upload/parts (URLs de parte sob demanda e retomada)
- [ ] SI-03.7 — Endpoint POST /videos/{id}/upload/complete e publicação do job de processamento
- [ ] SI-03.8 — Infra: entrypoint do worker de vídeo e serviço Compose
- [ ] SI-03.9 — Implementar adaptadores de ffprobe e ffmpeg
- [ ] SI-03.10 — Implementar `VideoProcessor`: extração de metadados, thumbnail e falhas
- [ ] SI-03.11 — Endpoint GET /videos/{id} (status, metadados e thumbnail do dono)
- [ ] SI-03.12 — Endpoints GET /videos/{publicId}/stream e /download (redirect presignado)
- [ ] SI-03.13 — Verificar o pipeline ponta a ponta com worker in-process

**Full test suites:**

- [ ] Backend tests pass (`cd nestjs-project && docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] E2E tests pass (`cd nestjs-project && docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type/compilation checks pass (`cd nestjs-project && docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`cd nestjs-project && docker compose exec nestjs-api npm run lint`)
- [ ] Project builds successfully, emitting both `dist/main.js` and `dist/worker.js` (`cd nestjs-project && docker compose exec nestjs-api npm run build`)
