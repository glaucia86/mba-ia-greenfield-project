---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.7
target_file: nestjs-project/test/videos-upload-complete.e2e-spec.ts
---

# POST /videos/{id}/upload/complete Test Plan

## Application Overview

`POST /videos/{id}/upload/complete` receives the owner's completion signal with the `{ partNumber, etag }` list, checks that the stored parts add up to the declared `sizeBytes`, completes the S3 multipart upload, moves the video from `draft` to `processing` and publishes a `process-video` job (`jobId = videoId`) on the `video-processing` queue. A size mismatch returns `UPLOAD_SIZE_MISMATCH` and keeps the video in `draft`; repeated completion returns `UPLOAD_NOT_IN_PROGRESS`.

## Test Scenarios

### 1. Upload completion

**Setup:** `beforeAll` — `Test.createTestingModule({ imports: [AppModule] }).compile()` with the global `ValidationPipe` and exception filters from `main.ts`; obtain the `video-processing` queue via `getQueueToken('video-processing')` (test prefix from `QUEUE_TEST_PREFIX`). `beforeEach` — `cleanAllTables(dataSource)`, empty the test bucket, `obliterate({ force: true })` the test queue, create two confirmed users (`owner`, `other`), and as `owner` create a video with `{ "filename": "clip.mp4", "sizeBytes": 70000000, "contentType": "video/mp4" }` (partCount 2: 67108864 + 2891136 bytes), get both part URLs and `PUT` the matching buffers with `fetch`, keeping each `ETag`. No worker runs in this suite, so jobs stay in the queue. `afterAll` — close the queue and `app.close()`.

#### 1.1. completes-upload-and-returns-processing

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. POST /videos/{id}/upload/complete as `owner` with `{ "parts": [{ "partNumber": 1, "etag": "<etag1>" }, { "partNumber": 2, "etag": "<etag2>" }] }`
    - expect: status `202`
    - expect: body `{ "id": <id>, "status": "processing" }`

#### 1.2. persists-processing-and-enqueues-job

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. Complete the upload as in 1.1
    - expect: status `202`
  2. Inspect the database, storage and queue
    - expect: the `videos` row has `status = processing`
    - expect: `HeadObject` on `videos/{id}/source` in the test bucket reports `ContentLength` 70000000
    - expect: `queue.getJob(<id>)` returns a job named `process-video` with data `{ videoId: <id> }`

#### 1.3. rejects-size-mismatch-and-allows-retry

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. Create a second video as `owner` with the same body, upload only part 1, then POST /videos/{id2}/upload/complete with only `{ partNumber: 1 }`
    - expect: status `422`
    - expect: body `error: "UPLOAD_SIZE_MISMATCH"`
    - expect: the `videos` row for `id2` still has `status = draft` and `queue.getJob(<id2>)` returns nothing
  2. Upload part 2 for `id2` and call complete again with both parts
    - expect: status `202` with `status: "processing"`

### 2. Idempotency and ownership

**Setup:** same as group 1.

#### 2.1. rejects-second-completion

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. Complete the upload as in 1.1
    - expect: status `202`
  2. POST /videos/{id}/upload/complete again with the same body
    - expect: status `409`
    - expect: body `error: "UPLOAD_NOT_IN_PROGRESS"`
    - expect: the queue holds exactly one job for `<id>`

#### 2.2. hides-video-from-non-owner

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-13T19:16:27Z

**Steps:**
  1. POST /videos/{id}/upload/complete as `other` with both parts
    - expect: status `404`
    - expect: body `error: "VIDEO_NOT_FOUND"`
    - expect: the video stays `draft`
