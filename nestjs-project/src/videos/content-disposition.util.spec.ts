import { buildAttachmentDisposition } from './content-disposition.util';

describe('buildAttachmentDisposition', () => {
  it('should keep a plain ASCII filename in both parameters', () => {
    expect(buildAttachmentDisposition('clip.mp4')).toBe(
      `attachment; filename="clip.mp4"; filename*=UTF-8''clip.mp4`,
    );
  });

  it('should percent-encode accented characters in filename* and strip diacritics in the fallback', () => {
    expect(buildAttachmentDisposition('Vídeo de Férias.mp4')).toBe(
      `attachment; filename="Video de Ferias.mp4"; filename*=UTF-8''V%C3%ADdeo%20de%20F%C3%A9rias.mp4`,
    );
  });

  it('should neutralise quotes and slashes in the fallback and encode them in filename*', () => {
    expect(buildAttachmentDisposition('my "best" a/b\\c.mp4')).toBe(
      `attachment; filename="my _best_ a_b_c.mp4"; filename*=UTF-8''my%20%22best%22%20a%2Fb%5Cc.mp4`,
    );
  });

  it("should percent-encode characters outside RFC 5987 attr-char such as ' ( ) *", () => {
    expect(buildAttachmentDisposition("it's (final)*.webm")).toContain(
      `filename*=UTF-8''it%27s%20%28final%29%2A.webm`,
    );
  });

  it('should replace control and non-Latin characters in the fallback', () => {
    const header = buildAttachmentDisposition('a\r\nb 日本.mp4');

    expect(header).toContain('filename="a__b __.mp4"');
    expect(header).not.toMatch(/[\r\n]/);
    expect(header).toContain(
      `filename*=UTF-8''a%0D%0Ab%20%E6%97%A5%E6%9C%AC.mp4`,
    );
  });
});
