import { readFile } from 'node:fs/promises';
import {
  createMediaDir,
  generateTestMedia,
  removeMediaDir,
} from '../../src/test/media';
import { PART_SIZE_BYTES } from '../../src/videos/videos.constants';

export interface VideoFixture {
  filename: string;
  bytes: Buffer;
  parts: Buffer[];
}

export interface VideoFixtures {
  mp4: VideoFixture;
  avi: VideoFixture;
}

function splitIntoParts(bytes: Buffer, partSize = PART_SIZE_BYTES): Buffer[] {
  const parts: Buffer[] = [];
  for (let offset = 0; offset < bytes.length; offset += partSize) {
    parts.push(bytes.subarray(offset, offset + partSize));
  }
  return parts;
}

async function toFixture(
  path: string,
  filename: string,
): Promise<VideoFixture> {
  const bytes = await readFile(path);
  return { filename, bytes, parts: splitIntoParts(bytes) };
}

// Generates a 2 s h264/aac mp4 and a short avi with `ffmpeg -f lavfi` in a
// temporary directory and splits each into upload parts of PART_SIZE_BYTES.
export async function createVideoFixtures(): Promise<VideoFixtures> {
  const dir = await createMediaDir();
  try {
    const mp4 = await generateTestMedia(dir, 'mp4', { durationSeconds: 2 });
    const avi = await generateTestMedia(dir, 'avi', { durationSeconds: 1 });
    return {
      mp4: await toFixture(mp4, 'pipeline.mp4'),
      avi: await toFixture(avi, 'pipeline.avi'),
    };
  } finally {
    await removeMediaDir(dir);
  }
}
