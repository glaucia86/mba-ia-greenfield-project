export const PART_SIZE_BYTES = 67108864;

export const MAX_VIDEO_SIZE_BYTES = 10737418240;

export const ALLOWED_VIDEO_CONTENT_TYPES = ['video/mp4', 'video/webm'] as const;

export const MAX_TITLE_LENGTH = 100;

export const PART_URL_TTL_SECONDS = 3600;

export const MAX_PART_NUMBERS_PER_REQUEST = 100;

export function partCountFor(sizeBytes: number): number {
  return Math.ceil(sizeBytes / PART_SIZE_BYTES);
}

export const MAX_PARTS_PER_UPLOAD = 160;

export const THUMBNAIL_URL_TTL_SECONDS = 3600;

export const STREAM_URL_TTL_SECONDS = 3600;

export const DOWNLOAD_URL_TTL_SECONDS = 900;
