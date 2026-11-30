/*
 * 사이트 엠블럼(GX). G는 currentColor라 부모의 글자색을 따르고(어두운 화면에서도 보이도록), X는 브랜드 주황색이다.
 */
export const LOGO_VIEWBOX = '10 2 1090 606';
export const LOGO_ORANGE = '#fe5120';

export const LOGO_G =
  'M444 13 A318 301 0 0 0 12 305 A318 301 0 0 0 424 600 L615 351 V249 H306 V374 H451 V447 C415 465 372 474 328 474 A168 170 0 0 1 328 134 C385 134 435 158 479 200 L536 132 Z';
export const LOGO_X = 'M486 11 H672 L786 167 L905 11 H1091 L871 300 L1097 599 H906 L780 423 L647 599 H462 L692 300 Z';

export function LogoMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={['ct-lm', className].filter(Boolean).join(' ')}
      viewBox={LOGO_VIEWBOX}
      width={Math.round((size * 1090) / 606)}
      height={size}
      aria-hidden="true"
      focusable="false"
    >
      <path fill="currentColor" d={LOGO_G} />
      <path fill={LOGO_ORANGE} d={LOGO_X} />
    </svg>
  );
}
