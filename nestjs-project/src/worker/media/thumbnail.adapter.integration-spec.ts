import { Test } from '@nestjs/testing';
import {
  createMediaDir,
  generateTestMedia,
  removeMediaDir,
} from '../../test/media';
import { MediaModule } from './media.module';
import {
  ThumbnailAdapter,
  thumbnailPositionSeconds,
} from './thumbnail.adapter';

const JPEG_MAGIC = Buffer.from([0xff, 0xd8]);

describe('ThumbnailAdapter (integration, real ffmpeg)', () => {
  let adapter: ThumbnailAdapter;
  let dir: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [MediaModule],
    }).compile();
    adapter = module.get(ThumbnailAdapter);
    dir = await createMediaDir();
  });

  afterAll(async () => {
    await removeMediaDir(dir);
  });

  it('should capture a JPEG frame at 10% of a 2 s video (0.2 s)', async () => {
    const file = await generateTestMedia(dir, 'mp4', { durationSeconds: 2 });

    const frame = await adapter.extractFrame(file, 2000);

    expect(thumbnailPositionSeconds(2000)).toBeCloseTo(0.2);
    expect(frame.subarray(0, 2).equals(JPEG_MAGIC)).toBe(true);
  });

  it('should capture the first frame (0 s) of a 0.5 s video', async () => {
    const file = await generateTestMedia(dir, 'mp4', {
      durationSeconds: 0.5,
    });

    const frame = await adapter.extractFrame(file, 500);

    expect(thumbnailPositionSeconds(500)).toBe(0);
    expect(frame.subarray(0, 2).equals(JPEG_MAGIC)).toBe(true);
  });

  it('should fail when the input has no decodable frame', async () => {
    const file = await generateTestMedia(dir, 'corrupt');

    await expect(adapter.extractFrame(file, 2000)).rejects.toThrow();
  });
});
