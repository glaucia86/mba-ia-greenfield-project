import { Injectable } from '@nestjs/common';
import { ExecFileError, runExecFile } from './exec-file';
import { classifyFormat, FfprobeOutput, VideoMimeType } from './media-format';
import { CorruptFileError } from './media.errors';

export interface ProbeResult {
  durationMs: number;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string | null;
  mimeType: VideoMimeType;
}

const FFPROBE_TIMEOUT_MS = 60_000;

// ffprobe failures caused by the transport (storage unreachable, HTTP error)
// are transient and must stay retryable instead of being reported as corrupt.
const TRANSIENT_INPUT_ERROR =
  /HTTP error|Server returned|Connection refused|Connection timed out|Failed to resolve|Network is unreachable|I\/O error/i;

@Injectable()
export class FfprobeAdapter {
  // `input` is a local path or an HTTP(S) URL (ffprobe reads it with Range
  // requests, so the source is never downloaded in full).
  async probe(input: string): Promise<ProbeResult> {
    const output = await this.runFfprobe(input);

    const video = output.streams?.find((s) => s.codec_type === 'video');
    if (!video?.codec_name || !video.width || !video.height) {
      throw new CorruptFileError('No decodable video stream found');
    }
    const mimeType = classifyFormat(output);
    const seconds = Number(output.format?.duration ?? video.duration);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      throw new CorruptFileError('Video duration could not be determined');
    }
    const audio = output.streams?.find((s) => s.codec_type === 'audio');

    return {
      durationMs: Math.round(seconds * 1000),
      width: video.width,
      height: video.height,
      videoCodec: video.codec_name,
      audioCodec: audio?.codec_name ?? null,
      mimeType,
    };
  }

  private async runFfprobe(input: string): Promise<FfprobeOutput> {
    let stdout: Buffer;
    try {
      ({ stdout } = await runExecFile(
        'ffprobe',
        [
          '-v',
          'error',
          '-print_format',
          'json',
          '-show_format',
          '-show_streams',
          input,
        ],
        FFPROBE_TIMEOUT_MS,
      ));
    } catch (err) {
      if (
        err instanceof ExecFileError &&
        err.exitedWithError &&
        !TRANSIENT_INPUT_ERROR.test(err.stderr)
      ) {
        throw new CorruptFileError(err.message);
      }
      throw err;
    }

    try {
      return JSON.parse(stdout.toString('utf8')) as FfprobeOutput;
    } catch {
      throw new CorruptFileError('ffprobe output is not valid JSON');
    }
  }
}
