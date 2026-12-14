import { Module } from '@nestjs/common';
import { FfprobeAdapter } from './ffprobe.adapter';
import { ThumbnailAdapter } from './thumbnail.adapter';

@Module({
  providers: [FfprobeAdapter, ThumbnailAdapter],
  exports: [FfprobeAdapter, ThumbnailAdapter],
})
export class MediaModule {}
