---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.5
target_file: nestjs-project/test/videos-create.e2e-spec.ts
---

# POST /videos Test Plan

## Application Overview

`POST /videos` starts an upload: it automatically pre-registers the video as a `draft` owned by the caller's channel and opens a direct-to-storage S3 multipart upload, returning `id`, `public_id`, `uploadId`, `partSize` (64 MiB) and `partCount` so the client can send up to 10 GiB without bytes passing through the API. The route requires a valid access token and is excluded from the global auth throttler.

## Test Scenarios

### 1. Draft pre-registration

**Setup:** `beforeAll` — `Test.createTestingModule({ imports: [AppModule] }).compile()`, then apply the same global `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`) and `DomainExceptionFilter` / `ValidationExceptionFilter` as `main.ts`. `beforeEach` — `cleanAllTables(dataSource)`, empty the test bucket (`S3_TEST_BUCKET`), and create a confirmed user via `POST /auth/register` → `GET /auth/confirm-email` → `POST /auth/login`, keeping its `access_token` and channel id. `afterAll` — `app.close()`.

#### 1.1. creates-draft-and-returns-upload-session

**Covers AC:** #1, #2
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. POST /videos with `Authorization: Bearer <access_token>` and body `{ "filename": "Minhas Férias.mp4", "sizeBytes": 134217729, "contentType": "video/mp4" }`
    - expect: status `201`
    - expect: body has `id` (uuid), `public_id` matching `^[A-Za-z0-9_-]{11}$`, non-empty `uploadId`, `partSize: 67108864` and `partCount: 3`
  2. Query the `videos` row by the returned `id`
    - expect: `status = draft`, `channel_id` equals the caller's channel id, `title = "Minhas Férias"`, `originalFilename = "Minhas Férias.mp4"`, `sizeBytes = 134217729`, `mimeType = "video/mp4"`, `uploadId` equal to the response `uploadId`

### 2. Validation and authentication

**Setup:** same as group 1.

#### 2.1. rejects-size-above-10-gib

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. POST /videos with a valid token and body `{ "filename": "big.mp4", "sizeBytes": 10737418241, "contentType": "video/mp4" }`
    - expect: status `400`
    - expect: body `error: "VALIDATION_ERROR"`
    - expect: no row is created in `videos`

#### 2.2. rejects-content-type-outside-allowlist

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. POST /videos with a valid token and body `{ "filename": "clip.avi", "sizeBytes": 1024, "contentType": "video/x-msvideo" }`
    - expect: status `400`
    - expect: body `error: "VALIDATION_ERROR"`

#### 2.3. requires-authentication

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. POST /videos without `Authorization` and with a valid body
    - expect: status `401`
    - expect: no row is created in `videos`

### 3. Throttling exemption

**Setup:** same as group 1.

#### 3.1. is-not-throttled-by-auth-limit

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. Send 12 sequential POST /videos requests with a valid token and valid bodies within the same minute
    - expect: all 12 responses have status `201`
    - expect: no response has status `429`
