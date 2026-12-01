export const MEDIA_LIMIT = 4_000_000;
export interface Media {
  kind: 'media';
  path: string;
  file: string;
  mimeType: string;
  base64: string;
  bytes: number;
}
const types: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  aac: 'audio/aac',
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
};
/** Map supported image extensions to permitted media MIME types. */
export function mediaType(path: string) {
  return types[path.split('.').pop()?.toLowerCase() || ''];
}
export function isMedia(value: unknown): value is Media {
  return !!value && typeof value === 'object' && (value as Media).kind === 'media';
}
