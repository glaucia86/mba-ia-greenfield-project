---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.12
target_file: nestjs-project/test/videos-stream-download.e2e-spec.ts
---

# GET /videos/{publicId}/stream and /download Test Plan

## Application Overview

`GET /videos/{publicId}/stream` and `GET /videos/{publicId}/download` deliver a `ready` video through its unique public URL by answering `302` with a presigned GET on the storage server (stream TTL 1 h; download TTL 15 min with `Content-Disposition: attachment` and the original filename, RFC 6266), always with `Cache-Control: no-store`. The storage server answers `Range` requests with `206`, so playback does not need a full download. In Phase 03 only the owner may use these routes; anything else gets 404, and anonymous calls get 401.

## Test Scenarios

### 1. Streaming

**Setup:** `beforeAll` — `Test.createTestingModule({ imports: [AppModule] }).compile()` with the global `ValidationPipe` and exception filters from `main.ts`. `beforeEach` — `cleanAllTables(dataSource)`, empty the test bucket, create two confirmed users (`owner`, `other`), and seed for `owner` a `ready` video (`originalFilename: "Vídeo de Férias.mp4"`, `sizeBytes: 4096`) through the `Video` repository, writing 4096 known bytes to `videos/{id}/source` via `StorageService.putObject`. Requests use supertest without following redirects; the `Location` is fetched with `fetch` (inside the container `S3_PUBLIC_ENDPOINT` resolves to the internal MinIO endpoint). `afterAll` — `app.close()`.

#### 1.1. redirects-owner-to-presigned-stream

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. GET /videos/{publicId}/stream as `owner`
    - expect: status `302`
    - expect: `Location` header uses the host of `storage.publicEndpoint` and targets `videos/{id}/source`
    - expect: `Cache-Control: no-store`

#### 1.2. storage-serves-range-requests

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. GET /videos/{publicId}/stream as `owner` and `fetch` the `Location` with header `Range: bytes=0-99`
    - expect: status `206`
    - expect: the body has exactly 100 bytes equal to the first 100 bytes written to the source object

### 2. Download

**Setup:** same as group 1.

#### 2.1. download-sets-attachment-with-original-filename

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. GET /videos/{publicId}/download as `owner`
    - expect: status `302` with `Cache-Control: no-store`
  2. `fetch` the `Location`
    - expect: status `200`
    - expect: `Content-Disposition` starts with `attachment` and contains `filename*=UTF-8''V%C3%ADdeo%20de%20F%C3%A9rias.mp4`

### 3. Access control

**Setup:** same as group 1.

#### 3.1. hides-video-not-ready

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. Set the seeded video's `status` to `processing` through the `Video` repository, then GET /videos/{publicId}/stream as `owner`
    - expect: status `404`
    - expect: body `error: "VIDEO_NOT_FOUND"`

#### 3.2. hides-video-from-non-owner

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. GET /videos/{publicId}/stream as `other`
    - expect: status `404` with body `error: "VIDEO_NOT_FOUND"`
  2. GET /videos/{publicId}/download as `other`
    - expect: status `404` with body `error: "VIDEO_NOT_FOUND"`

#### 3.3. requires-authentication

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. GET /videos/{publicId}/stream without `Authorization`
    - expect: status `401`
  2. GET /videos/{publicId}/download without `Authorization`
    - expect: status `401`
