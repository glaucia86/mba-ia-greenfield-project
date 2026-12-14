import { UnsupportedFormatError } from './media.errors';

export interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  duration?: string;
}

export interface FfprobeOutput {
  format?: { format_name?: string; duration?: string };
  streams?: FfprobeStream[];
}

export type VideoMimeType = 'video/mp4' | 'video/webm';

const MP4_FORMATS = ['mp4', 'mov'];
const WEBM_VIDEO_CODECS = ['vp8', 'vp9', 'av1'];

export function classifyFormat(probe: FfprobeOutput): VideoMimeType {
  const formats = (probe.format?.format_name ?? '').split(',');
  const videoCodec = probe.streams?.find(
    (stream) => stream.codec_type === 'video',
  )?.codec_name;

  if (formats.some((name) => MP4_FORMATS.includes(name))) {
    return 'video/mp4';
  }
  if (
    formats.includes('webm') &&
    videoCodec !== undefined &&
    WEBM_VIDEO_CODECS.includes(videoCodec)
  ) {
    return 'video/webm';
  }
  throw new UnsupportedFormatError(
    `Unsupported format "${probe.format?.format_name ?? 'unknown'}" with video codec "${videoCodec ?? 'none'}"`,
  );
}
