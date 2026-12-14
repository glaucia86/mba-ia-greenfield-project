import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type TestMediaKind = 'mp4' | 'webm' | 'avi' | 'corrupt';

export interface TestMediaOptions {
  durationSeconds?: number;
  width?: number;
  height?: number;
}

const ENCODING_ARGS: Record<Exclude<TestMediaKind, 'corrupt'>, string[]> = {
  mp4: ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac'],
  webm: ['-c:v', 'libvpx-vp9', '-an'],
  avi: ['-c:v', 'mpeg4', '-an'],
};

const EXTENSIONS: Record<TestMediaKind, string> = {
  mp4: 'mp4',
  webm: 'webm',
  avi: 'avi',
  corrupt: 'mp4',
};

export async function createMediaDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'streamtube-media-'));
}

export async function removeMediaDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

// Generates a short synthetic video with ffmpeg's lavfi sources; `corrupt`
// writes random bytes instead.
export async function generateTestMedia(
  dir: string,
  kind: TestMediaKind,
  { durationSeconds = 2, width = 320, height = 240 }: TestMediaOptions = {},
): Promise<string> {
  const output = join(dir, `${kind}-${durationSeconds}s.${EXTENSIONS[kind]}`);
  if (kind === 'corrupt') {
    await writeFile(output, randomBytes(64 * 1024));
    return output;
  }
  await execFileAsync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `testsrc=duration=${durationSeconds}:size=${width}x${height}:rate=25`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:duration=${durationSeconds}`,
    '-shortest',
    ...ENCODING_ARGS[kind],
    output,
  ]);
  return output;
}
