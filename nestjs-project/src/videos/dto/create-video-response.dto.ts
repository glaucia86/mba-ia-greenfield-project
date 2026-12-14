import { ApiProperty } from '@nestjs/swagger';

export class CreateVideoResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({
    description: '11-character base64url public identifier',
    example: 'dQw4w9WgXcQ',
  })
  public_id: string;

  @ApiProperty({ description: 'S3 multipart upload id' })
  uploadId: string;

  @ApiProperty({ description: 'Fixed part size in bytes', example: 67108864 })
  partSize: number;

  @ApiProperty({
    description: 'Number of parts: ceil(sizeBytes / partSize), at most 160',
    example: 3,
  })
  partCount: number;
}
