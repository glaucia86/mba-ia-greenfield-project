import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  ALLOWED_VIDEO_CONTENT_TYPES,
  MAX_VIDEO_SIZE_BYTES,
} from '../videos.constants';

export class CreateVideoDto {
  /** Original file name, including the extension. */
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  filename: string;

  /** Total file size in bytes (1 byte to 10 GiB). */
  @IsInt()
  @Min(1)
  @Max(MAX_VIDEO_SIZE_BYTES)
  sizeBytes: number;

  /** MIME type of the file. */
  @IsIn(ALLOWED_VIDEO_CONTENT_TYPES)
  contentType: (typeof ALLOWED_VIDEO_CONTENT_TYPES)[number];
}
