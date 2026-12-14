import { Injectable } from '@nestjs/common';
import { runExecFile } from './exec-file';

const FFMPEG_TIMEOUT_MS = 120_000;
const THUMBNAIL_POSITION_RATIO = 0.1;
const MIN_DURATION_FOR_OFFSET_MS = 1000;

// ~10% of the duration; very short videos (< 1 s) use the first frame.
export function thumbnailPositionSeconds(durationMs: number): number {
  return durationMs < MIN_DURATION_FOR_OFFSET_MS
    ? 0
    : (durationMs * THUMBNAIL_POSITION_RATIO) / 1000;
}

@Injectable()
export class ThumbnailAdapter {
  // `input` is a local path or an HTTP(S) URL; returns one JPEG frame.
  async extractFrame(input: string, durationMs: number): Promise<Buffer> {
    const position = thumbnailPositionSeconds(durationMs).toFixed(3);
    const { stdout } = await runExecFile(
      'ffmpeg',
      [
        '-v',
        'error',
        '-ss',
        position,
        '-i',
        input,
        '-frames:v',
        '1',
        '-f',
        'image2',
        '-c:v',
        'mjpeg',
        'pipe:1',
      ],
      FFMPEG_TIMEOUT_MS,
    );
    if (stdout.length === 0) {
      throw new Error(`ffmpeg produced no frame at ${position}s`);
    }
    return stdout;
  }
}
