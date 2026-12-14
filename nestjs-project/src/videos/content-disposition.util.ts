// RFC 5987 attr-char: ALPHA / DIGIT / "!" / "#" / "$" / "&" / "+" / "-" / "."
// / "^" / "_" / "`" / "|" / "~"; every other UTF-8 byte is percent-encoded.
const ATTR_CHAR = /^[A-Za-z0-9!#$&+\-.^_`|~]$/;

function encodeRfc5987(value: string): string {
  let encoded = '';
  for (const byte of Buffer.from(value, 'utf8')) {
    const char = String.fromCharCode(byte);
    encoded += ATTR_CHAR.test(char)
      ? char
      : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return encoded;
}

// Plain-ASCII fallback for clients that ignore filename*: diacritics are
// dropped, and quotes, path separators, control and other non-ASCII
// characters become "_".
function asciiFallback(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]|["\\/]/g, '_');
}

// RFC 6266 attachment disposition carrying the original filename.
export function buildAttachmentDisposition(originalFilename: string): string {
  return `attachment; filename="${asciiFallback(originalFilename)}"; filename*=UTF-8''${encodeRfc5987(originalFilename)}`;
}
