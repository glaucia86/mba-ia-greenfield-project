import { Test } from '@nestjs/testing';
import {
  createMediaDir,
  generateTestMedia,
  removeMediaDir,
} from '../../test/media';
import { FfprobeAdapter } from './ffprobe.adapter';
import { CorruptFileError, UnsupportedFormatError } from './media.errors';
import { MediaModule } from './media.module';

describe('FfprobeAdapter (integration, real ffprobe)', () => {
  let adapter: FfprobeAdapter;
  let dir: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [MediaModule],
    }).compile();
    adapter = module.get(FfprobeAdapter);
    dir = await createMediaDir();
  });

  afterAll(async () => {
    await removeMediaDir(dir);
  });

  it('should extract duration and metadata from an h264/aac mp4', async () => {
    const file = await generateTestMedia(dir, 'mp4', {
      durationSeconds: 2,
      width: 320,
      height: 240,
    });

    const result = await adapter.probe(file);

    expect(result.durationMs).toBeGreaterThanOrEqual(1900);
    expect(result.durationMs).toBeLessThanOrEqual(2100);
    expect(result).toMatchObject({
      width: 320,
      height: 240,
      videoCodec: 'h264',
      audioCodec: 'aac',
      mimeType: 'video/mp4',
    });
  });

  it('should report a null audio codec for a vp9 webm without audio', async () => {
    const file = await generateTestMedia(dir, 'webm');

    const result = await adapter.probe(file);

    expect(result.videoCodec).toBe('vp9');
    expect(result.audioCodec).toBeNull();
    expect(result.mimeType).toBe('video/webm');
  });

  it('should throw UnsupportedFormatError for an avi', async () => {
    const file = await generateTestMedia(dir, 'avi');

    await expect(adapter.probe(file)).rejects.toBeInstanceOf(
      UnsupportedFormatError,
    );
  });

  it('should throw CorruptFileError for random bytes', async () => {
    const file = await generateTestMedia(dir, 'corrupt');

    await expect(adapter.probe(file)).rejects.toBeInstanceOf(CorruptFileError);
  });

  it('should keep transport failures retryable instead of reporting a corrupt file', async () => {
    const error = await adapter
      .probe('http://127.0.0.1:9/missing/source')
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(CorruptFileError);
    expect(error).not.toBeInstanceOf(UnsupportedFormatError);
  });

  it('should redact URL query strings (presigned signatures) from error messages', async () => {
    const error = await adapter
      .probe('http://127.0.0.1:9/source?X-Amz-Signature=secret-signature')
      .catch((err: unknown) => err);

    expect((error as Error).message).not.toContain('secret-signature');
  });
});
