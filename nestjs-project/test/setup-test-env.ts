// Runs after `dotenv/config` in every Jest run (unit, integration and e2e).
// Points storage and queue at dedicated test namespaces so a running dev
// worker never consumes test jobs and tests never touch dev objects, and
// presigns against the internal endpoint so URLs resolve inside the container.
if (process.env.S3_TEST_BUCKET) {
  process.env.S3_BUCKET = process.env.S3_TEST_BUCKET;
}
if (process.env.QUEUE_TEST_PREFIX) {
  process.env.QUEUE_PREFIX = process.env.QUEUE_TEST_PREFIX;
}
if (process.env.S3_ENDPOINT) {
  process.env.S3_PUBLIC_ENDPOINT = process.env.S3_ENDPOINT;
}
