import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../entities/video.entity';
import type { VideoFailureReason } from '../entities/video.entity';

export class VideoResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'dQw4w9WgXcQ' })
  public_id: string;

  @ApiProperty({ example: 'Minhas Férias' })
  title: string;

  @ApiProperty({ enum: VideoStatus, enumName: 'VideoStatus' })
  status: VideoStatus;

  @ApiProperty({ example: 'Minhas Férias.mp4' })
  originalFilename: string;

  @ApiProperty({ example: 134217729 })
  sizeBytes: number;

  @ApiProperty({ example: 'video/mp4' })
  mimeType: string;

  @ApiProperty({ type: Number, nullable: true, example: 2000 })
  durationMs: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1920 })
  width: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1080 })
  height: number | null;

  @ApiProperty({ type: String, nullable: true, example: 'h264' })
  videoCodec: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'aac' })
  audioCodec: string | null;

  @ApiProperty({
    type: String,
    enum: ['UNSUPPORTED_FORMAT', 'CORRUPT_FILE', 'PROCESSING_ERROR'],
    nullable: true,
  })
  failureReason: VideoFailureReason | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Presigned thumbnail URL (valid for 3600 seconds), only when status is ready',
  })
  thumbnailUrl: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  created_at: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updated_at: Date;
}
