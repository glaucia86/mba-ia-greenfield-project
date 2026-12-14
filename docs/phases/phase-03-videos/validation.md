---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-12T02:48:30-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-12T02:48:16-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-11T18:13:36-03:00"
issues:
  - id: IC-1
    status: resolved
    summary: "Libraries empty in all 15 TDs while TD-01/03/05/14 decisions imply npm packages"
    resolved_by: "phase-03-videos/TD-01, TD-02, TD-03, TD-05, TD-14"
  - id: AMB-1
    status: resolved
    summary: "Phase 03 has no Out of scope; boundary with Fase 04 video management undefined"
    resolved_by: phase-03-videos/TD-11
  - id: AMB-2
    status: resolved
    summary: "Affected subprojects not named (nestjs-project API+worker? next-frontend client?)"
    resolved_by: phase-03-videos/TD-08
  - id: AMB-3
    status: resolved
    summary: "Draft pre-registration payload and video ownership (user vs channel) undefined"
    resolved_by: phase-03-videos/TD-05
  - id: AMB-4
    status: resolved
    summary: "Which metadata (beyond duration) the worker extracts and persists is undefined"
    resolved_by: phase-03-videos/TD-09
  - id: AMB-5
    status: resolved
    summary: "TD-05 upload parameters only 'suggested'; 10GB enforcement point undefined"
    resolved_by: phase-03-videos/TD-05
  - id: AMB-6
    status: resolved
    summary: "TD-12 retry parameters and permanent-vs-transient failure classification undefined"
    resolved_by: phase-03-videos/TD-12
  - id: AMB-7
    status: resolved
    summary: "TD-02 bucket bootstrap left open: one-shot init service vs app-side bootstrap"
    resolved_by: phase-03-videos/TD-02
  - id: AMB-8
    status: resolved
    summary: "TD-14 stream vs download routes, Content-Disposition, URL TTL, non-ready behavior"
    resolved_by: phase-03-videos/TD-14
  - id: AMB-9
    status: resolved
    summary: "Declared draft fields vs ffprobe-derived metadata: source of truth on mismatch"
    resolved_by: "phase-03-videos/TD-05, TD-09"
  - id: ICC-1
    status: resolved
    summary: "TD-05 per-part presign calls vs phase-02-auth/TD-08 throttler (APP_GUARD is global)"
    resolved_by: phase-03-videos/TD-05
  - id: ICC-2
    status: resolved
    summary: "TD-14 browser-facing stream/download redirect vs inherited strict-BFF model"
    resolved_by: phase-03-videos/TD-14
  - id: OQ-1
    status: resolved
    summary: "Research open point — who may stream/download a ready video during Phase 03"
    resolved_by: phase-03-videos/TD-14
  - id: OQ-2
    status: resolved
    summary: "Research open point — cleanup of abandoned drafts / incomplete multipart uploads"
    resolved_by: phase-03-videos/TD-02
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

_None._

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._ _(UI Inventory absent — phase has no UI scope; check not applicable.)_

## Resolved Issues

- **IC-1** _(resolved_by phase-03-videos/TD-01, TD-02, TD-03, TD-05, TD-14)_ — Libraries empty in all 15 TDs while TD-01/03/05/14 decisions imply npm packages. Append revision: `bullmq@6.7.12`, `@nestjs/bullmq@^11.0.5` (TD-01); `@aws-sdk/client-s3@3.1184.0`, `@aws-sdk/s3-request-presigner@3.1184.0` (TD-03/05/14); images `valkey/valkey:8-alpine` and `cgr.dev/chainguard/minio` pinned by digest recorded in prose (TD-01/02). Versions respect the 7-day release-age policy; `library-refs.md` created.
- **AMB-1** _(resolved_by phase-03-videos/TD-11)_ — Phase 03 has no Out of scope; boundary with Fase 04 video management undefined. Revision lists Fase 04/05 items as out of scope (plus deletion, transcoding/HLS, reprocess endpoint, screens) and adds owner-only `GET /videos/{id}` to scope.
- **AMB-2** _(resolved_by phase-03-videos/TD-08)_ — Affected subprojects not named. Revision fixes `nestjs-project` only (API, worker entrypoint, migration, Compose services); S3 bucket CORS (`PUT` + exposed `ETag`) noted for the future frontend upload phase.
- **AMB-3** _(resolved_by phase-03-videos/TD-05)_ — Draft pre-registration payload and video ownership undefined. Revision: `POST /videos` with `filename`, `sizeBytes` (≤10 GiB), `contentType`; owner `videos.channel_id`; title defaults to filename (≤100 chars); `public_id` generated at draft.
- **AMB-4** _(resolved_by phase-03-videos/TD-09)_ — Metadata beyond duration undefined. Revision: `durationMs`, `width`, `height`, `videoCodec`, `audioCodec` (nullable), `mimeType`, `sizeBytes` (bigint + number transformer).
- **AMB-5** _(resolved_by phase-03-videos/TD-05)_ — Upload parameters only "suggested"; 10GB enforcement point undefined. Revision: 64 MiB parts; on-demand `POST /videos/{id}/upload/parts` (≤100 per call, TTL 1h) returning uploaded parts for resume; `complete` checks the `ListParts` total against the declared size (422 on mismatch, stays `draft`).
- **AMB-6** _(resolved_by phase-03-videos/TD-12)_ — Retry parameters and failure classification undefined. Revision: 3 attempts, exponential 10s base; `UnrecoverableError` for permanent errors; `failureReason` codes; bounded auto-removal.
- **AMB-7** _(resolved_by phase-03-videos/TD-02)_ — Bucket bootstrap left open. Revision: one-shot Compose init service (`mc`) creates the main and test buckets; app never creates buckets.
- **AMB-8** _(resolved_by phase-03-videos/TD-14)_ — Stream vs download contract undefined. Revision: `/videos/{publicId}/stream` (302, TTL 1h) and `/download` (302, TTL 15 min, attachment with RFC 6266 filename); `Cache-Control: no-store`; 404 `VIDEO_NOT_FOUND` for not found/not ready/not owner; presigned `thumbnailUrl` in owner GET.
- **AMB-9** _(resolved_by phase-03-videos/TD-05, TD-09)_ — Declared draft fields vs ffprobe-derived metadata: source of truth on mismatch. Revisions: the draft persists `originalFilename`, `sizeBytes`, `mimeType` (from declared `contentType`) and `uploadId`, non-null from creation; `complete` verifies the real size and the worker never rewrites `sizeBytes` (TD-05). The worker writes the probe-derived fields and overwrites `mimeType` with the detected format when it is in the allowlist; outside the allowlist fails as `UNSUPPORTED_FORMAT` (TD-09).
- **ICC-1** _(resolved_by phase-03-videos/TD-05)_ — Global `ThrottlerGuard` (10 req/60s, confirmed in `auth.module.ts`) would throttle video routes. Revision: `@SkipThrottle()` on `VideosController`; scoping the throttler to `AuthController` becomes a separate bugfix task.
- **ICC-2** _(resolved_by phase-03-videos/TD-14)_ — Browser-facing redirect vs strict-BFF. Revision: future frontend reaches the routes via BFF Route Handlers passing the 302 through (`redirect: 'manual'`); backend contract unchanged.
- **OQ-1** _(resolved_by phase-03-videos/TD-14)_ — Who may stream/download a ready video in Phase 03. Revision: owner-only (private by default); Fase 04 adds visibility, Fase 05 opens anonymous access without route changes.
- **OQ-2** _(resolved_by phase-03-videos/TD-02)_ — Cleanup of abandoned drafts / incomplete multipart uploads. Revision: MinIO `MINIO_API_STALE_UPLOADS_EXPIRY=24h` set explicitly (MinIO rejects the `AbortIncompleteMultipartUpload` lifecycle rule); production S3 lifecycle rule via IaC; draft-row purge becomes a separate task.
