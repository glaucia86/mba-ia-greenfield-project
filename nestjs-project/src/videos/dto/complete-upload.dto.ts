import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { MAX_PARTS_PER_UPLOAD } from '../videos.constants';

export class CompletedPartDto {
  /** Part number (1-based). */
  @IsInt()
  @Min(1)
  partNumber: number;

  /** ETag returned by storage for the part upload. */
  @IsString()
  @IsNotEmpty()
  etag: string;
}

export class CompleteUploadDto {
  /** Every uploaded part, each with its ETag. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PARTS_PER_UPLOAD)
  @ArrayUnique((part: CompletedPartDto | null) => part?.partNumber)
  @ValidateNested({ each: true })
  @Type(() => CompletedPartDto)
  parts: CompletedPartDto[];
}
