/**
 * 백엔드가 업로드할 때 미리 만들어 두는 좁은 사본(`covers/<hash>.w384.webp` 등)의 너비.
 * 백엔드 `VARIANT_WIDTHS`와 같아야 한다. 원본(긴 변 ≤ 1600px)이 가장 넓은 후보가 된다.
 */
export const MEDIA_VARIANT_WIDTHS = [384, 768] as const;

/**
 * 업로드 커버(`<MEDIA_BASE_URL>/covers/<hash>.webp`)의 srcset. Vercel 이미지 최적화 대신
 * 객체 저장소(R2)의 사본을 바로 쓴다. 업로드 커버가 아니면 null
 */
export function variantSrcSet(src: string, width: number, base: string): string | null {
  if (!src.startsWith(`${base}/covers/`) || !/\/[a-f0-9]{64}\.webp$/.test(src)) return null;
  const narrower = MEDIA_VARIANT_WIDTHS.filter((w) => w < width).map((w) => `${src.replace(/\.webp$/, `.w${w}.webp`)} ${w}w`);
  return [...narrower, `${src} ${width}w`].join(', ');
}
