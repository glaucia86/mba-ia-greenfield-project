export function sourceKey(videoId: string): string {
  return `videos/${videoId}/source`;
}

export function thumbnailKey(videoId: string): string {
  return `videos/${videoId}/thumbnail.jpg`;
}
