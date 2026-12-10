import Image from 'next/image';
import type { ComponentProps } from 'react';
import { variantSrcSet } from '@/lib/media-variants';

type Props = Omit<ComponentProps<'img'>, 'src' | 'width' | 'height' | 'loading'> & {
  src: string;
  width?: number | null;
  height?: number | null;
  /** 화면에서 차지하는 너비. 휴대폰에 원본(최대 1600px)을 그대로 보내지 않도록 srcset을 고르는 기준이 된다 */
  sizes: string;
  /** 첫 화면(LCP) 이미지: 바로, 높은 우선순위로 받는다 */
  eager?: boolean;
};

/**
 * 커버 이미지. 우리 미디어 서버(MEDIA_BASE_URL)의 이미지는 화면 크기에 맞는 사본을 골라 보낸다.
 * - `MEDIA_VARIANTS=1`: 백엔드가 업로드 때 만들어 둔 사본(384·768px, WebP)으로 srcset을 만든다. Vercel 이미지 변환을 쓰지 않는다
 *   (Hobby 한도 5천 건/월). 켜기 전에 백엔드에서 `cli media-variants`로 예전 업로드의 사본을 만들어 둔다
 * - 그 외: next/image(Vercel 이미지 최적화)로 줄이고 WebP로 바꿔 보낸다
 * 다른 주소이거나 크기를 모르면 원본을 그대로 쓴다
 */
export function CoverImage({ src, width, height, sizes, eager = false, alt = '', ...rest }: Props) {
  const base = process.env.MEDIA_BASE_URL?.replace(/\/+$/, '');
  const loading = eager ? 'eager' : 'lazy';
  const srcSet = base && width && process.env.MEDIA_VARIANTS === '1' ? variantSrcSet(src, width, base) : null;
  if (srcSet) {
    return (
      <img
        {...rest}
        src={src}
        srcSet={srcSet}
        sizes={sizes}
        alt={alt}
        width={width ?? undefined}
        height={height ?? undefined}
        loading={loading}
        decoding="async"
        fetchPriority={eager ? 'high' : undefined}
      />
    );
  }
  if (base && src.startsWith(`${base}/`) && width && height) {
    return (
      <Image
        {...rest}
        src={src}
        alt={alt}
        width={width}
        height={height}
        sizes={sizes}
        loading={loading}
        fetchPriority={eager ? 'high' : undefined}
      />
    );
  }
  return (
    <img
      {...rest}
      src={src}
      alt={alt}
      width={width ?? undefined}
      height={height ?? undefined}
      loading={loading}
      fetchPriority={eager ? 'high' : undefined}
    />
  );
}
