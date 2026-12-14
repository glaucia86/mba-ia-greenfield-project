---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.11
target_file: nestjs-project/test/videos-get.e2e-spec.ts
---

# GET /videos/{id} Test Plan

## Application Overview

`GET /videos/{id}` lets the owner observe the asynchronous pipeline: processing `status`, extracted metadata, `failureReason` when processing failed, and a presigned `thumbnailUrl` (1 h) only when the video is `ready`. Non-owners get 404 and malformed ids get a validation error.

## Test Scenarios

### 1. Owner view by status

**Setup:** `beforeAll` — `Test.createTestingModule({ imports: [AppModule] }).compile()` with the global `ValidationPipe` and exception filters from `main.ts`. `beforeEach` — `cleanAllTables(dataSource)`, empty the test bucket, create two confirmed users (`owner`, `other`) and resolve `owner`'s channel id. Videos in specific states are seeded directly through the `Video` repository (no worker runs here); for the `ready` case a small JPEG is written to `videos/{id}/thumbnail.jpg` via `StorageService.putObject`. `afterAll` — `app.close()`.

#### 1.1. returns-metadata-and-thumbnail-when-ready

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. Seed a `ready` video for `owner` with `durationMs: 2000`, `width: 320`, `height: 240`, `videoCodec: "h264"`, `audioCodec: "aac"` and upload its thumbnail object
    - expect: the row and the object exist
  2. GET /videos/{id} as `owner`
    - expect: status `200`
    - expect: body includes `status: "ready"`, `durationMs: 2000`, `width: 320`, `height: 240`, `videoCodec: "h264"`, `audioCodec: "aac"`, `failureReason: null` and a non-null `thumbnailUrl`
  3. `fetch` the `thumbnailUrl`
    - expect: status `200` with `Content-Type: image/jpeg`

#### 1.2. returns-nulls-for-draft

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. Create a draft as `owner` via POST /videos, then GET /videos/{id}
    - expect: status `200`
    - expect: `status: "draft"`, `thumbnailUrl: null`, and `durationMs`, `width`, `height`, `videoCodec`, `audioCodec` all `null`
    - expect: `originalFilename`, `sizeBytes` and `mimeType` equal the values sent at creation

#### 1.3. exposes-failure-reason-when-failed

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. Seed a `failed` video for `owner` with `failureReason: "UNSUPPORTED_FORMAT"`, then GET /videos/{id}
    - expect: status `200`
    - expect: `status: "failed"`, `failureReason: "UNSUPPORTED_FORMAT"`, `thumbnailUrl: null`

### 2. Access control and validation

**Setup:** same as group 1.

#### 2.1. hides-video-from-non-owner

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. Create a draft as `owner`, then GET /videos/{id} as `other`
    - expect: status `404`
    - expect: body `error: "VIDEO_NOT_FOUND"`

#### 2.2. rejects-malformed-id

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. GET /videos/not-a-uuid as `owner`
    - expect: status `400`
    - expect: body `error: "VALIDATION_ERROR"`
