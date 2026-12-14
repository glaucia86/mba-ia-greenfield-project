import { classifyFormat, FfprobeOutput } from './media-format';
import { UnsupportedFormatError } from './media.errors';

function probe(formatName: string, videoCodec: string): FfprobeOutput {
  return {
    format: { format_name: formatName, duration: '2.000000' },
    streams: [
      { codec_type: 'video', codec_name: videoCodec },
      { codec_type: 'audio', codec_name: 'aac' },
    ],
  };
}

describe('classifyFormat', () => {
  it('should classify the mp4/mov family as video/mp4', () => {
    expect(classifyFormat(probe('mov,mp4,m4a,3gp,3g2,mj2', 'h264'))).toBe(
      'video/mp4',
    );
  });

  it('should classify matroska/webm with vp9 as video/webm', () => {
    expect(classifyFormat(probe('matroska,webm', 'vp9'))).toBe('video/webm');
  });

  it('should accept vp8 and av1 inside webm', () => {
    expect(classifyFormat(probe('matroska,webm', 'vp8'))).toBe('video/webm');
    expect(classifyFormat(probe('matroska,webm', 'av1'))).toBe('video/webm');
  });

  it('should reject matroska carrying h264', () => {
    expect(() => classifyFormat(probe('matroska,webm', 'h264'))).toThrow(
      UnsupportedFormatError,
    );
  });

  it('should reject avi', () => {
    expect(() => classifyFormat(probe('avi', 'mpeg4'))).toThrow(
      UnsupportedFormatError,
    );
  });

  it('should carry the UNSUPPORTED_FORMAT failure reason', () => {
    try {
      classifyFormat(probe('avi', 'mpeg4'));
      throw new Error('expected classifyFormat to throw');
    } catch (err) {
      expect((err as UnsupportedFormatError).failureReason).toBe(
        'UNSUPPORTED_FORMAT',
      );
    }
  });
});
