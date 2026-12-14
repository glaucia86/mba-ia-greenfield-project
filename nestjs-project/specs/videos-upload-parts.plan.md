---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.6
target_file: nestjs-project/test/videos-upload-parts.e2e-spec.ts
---

# POST /videos/{id}/upload/parts Test Plan

## Application Overview

`POST /videos/{id}/upload/parts` signs short-lived (1 h) presigned `UploadPart` URLs on demand for up to 100 part numbers of a `draft` video, and returns the parts already stored (`ListParts`) so an interrupted 10 GiB upload can resume. Only the owner may call it; non-owners get 404, part numbers above the video's `partCount` get `INVALID_PART_NUMBER`, and videos no longer in `draft` get `UPLOAD_NOT_IN_PROGRESS`.

## Test Scenarios

### 1. Part URL signing and resume

**Setup:** `beforeAll` — `Test.createTestingModule({ imports: [AppModule] }).compile()` with the global `ValidationPipe` and `DomainExceptionFilter` / `ValidationExceptionFilter` from `main.ts`. `beforeEach` — `cleanAllTables(dataSource)`, empty the test bucket, create two confirmed users (`owner`, `other`) via register → confirm-email → login, and as `owner` call `POST /videos` with `{ "filename": "clip.mp4", "sizeBytes": 134217729, "contentType": "video/mp4" }` (partCount 3), keeping the returned `id`. Inside the test container `S3_PUBLIC_ENDPOINT` resolves to the internal MinIO endpoint (`test/setup-test-env.ts`), so presigned URLs are reachable with `fetch`. `afterAll` — `app.close()`.

#### 1.1. signs-requested-part-urls

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. POST /videos/{id}/upload/parts as `owner` with body `{ "partNumbers": [1, 2] }`
    - expect: status `200`
    - expect: `parts` has 2 entries with `partNumber` 1 and 2, each `url` using the host of `storage.publicEndpoint`
    - expect: `uploadedParts` is an empty array

#### 1.2. lists-uploaded-parts-for-resume

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. POST /videos/{id}/upload/parts as `owner` with `{ "partNumbers": [1] }` and `PUT` a 64 MiB buffer to `parts[0].url` with `fetch`
    - expect: the `PUT` returns status `200` with an `ETag` header
  2. POST /videos/{id}/upload/parts again with `{ "partNumbers": [2] }`
    - expect: status `200`
    - expect: `uploadedParts` contains `{ partNumber: 1, etag: <ETag from step 1>, size: 67108864 }`

### 2. Ownership, state and validation

**Setup:** same as group 1.

#### 2.1. hides-video-from-non-owner

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. POST /videos/{id}/upload/parts as `other` with `{ "partNumbers": [1] }`
    - expect: status `404`
    - expect: body `error: "VIDEO_NOT_FOUND"`

#### 2.2. rejects-part-number-above-part-count

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. POST /videos/{id}/upload/parts as `owner` with `{ "partNumbers": [4] }` (video `partCount` is 3)
    - expect: status `400`
    - expect: body `error: "INVALID_PART_NUMBER"`

#### 2.3. rejects-video-not-in-draft

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. Set the video's `status` to `processing` directly through the `Video` repository
    - expect: the row now has `status = processing`
  2. POST /videos/{id}/upload/parts as `owner` with `{ "partNumbers": [1] }`
    - expect: status `409`
    - expect: body `error: "UPLOAD_NOT_IN_PROGRESS"`

#### 2.4. rejects-more-than-100-part-numbers

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. POST /videos/{id}/upload/parts as `owner` with `partNumbers` containing 101 distinct integers
    - expect: status `400`
    - expect: body `error: "VALIDATION_ERROR"`
