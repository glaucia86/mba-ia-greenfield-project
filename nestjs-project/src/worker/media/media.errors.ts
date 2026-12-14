import type { VideoFailureReason } from '../../videos/entities/video.entity';

// Permanent media failures: retrying cannot fix them, so the processor maps
// them to a terminal `failed` status with the carried failureReason.
export abstract class MediaError extends Error {
  abstract readonly failureReason: VideoFailureReason;

  constructor(message: string) {
    super(message);
    this.name = this.constructor.name;
  }
}

export class UnsupportedFormatError extends MediaError {
  readonly failureReason = 'UNSUPPORTED_FORMAT';
}

export class CorruptFileError extends MediaError {
  readonly failureReason = 'CORRUPT_FILE';
}
