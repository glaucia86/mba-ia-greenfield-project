import { ApiProperty } from '@nestjs/swagger';

export class PartUploadUrlDto {
  @ApiProperty({ example: 1 })
  partNumber: number;

  @ApiProperty({
    description: 'Presigned UploadPart URL (PUT), valid for 3600 seconds',
  })
  url: string;
}

export class UploadedPartDto {
  @ApiProperty({ example: 1 })
  partNumber: number;

  @ApiProperty({ example: '"5d41402abc4b2a76b9719d911017c592"' })
  etag: string;

  @ApiProperty({ description: 'Stored part size in bytes', example: 67108864 })
  size: number;
}

export class UploadPartsResponseDto {
  @ApiProperty({ type: [PartUploadUrlDto] })
  parts: PartUploadUrlDto[];

  @ApiProperty({
    type: [UploadedPartDto],
    description: 'Parts already stored, so the client can resume the upload',
  })
  uploadedParts: UploadedPartDto[];
}
