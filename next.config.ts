import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const LEGACY = '/tools/game-ip-collab-tracker';

/** 목록이 홈(`/:locale`)에 있던 때의 쿼리. 하나라도 붙어 오면 `/:locale/collabs`로 옮긴다(쿼리는 그대로 따라간다) */
const LIST_QUERY_KEYS = ['q', 'phase', 'category', 'partner_category', 'region', 'platform', 'collab_type', 'from', 'to', 'sort', 'limit'];

const nextConfig: NextConfig = {
  // F-08: 기존 블로그 경로를 새 경로로 301. 블로그 도메인 쪽에서도 같은 매핑으로 새 도메인을 가리킨다.
  async redirects() {
    return [
      ...LIST_QUERY_KEYS.map((key) => ({
        source: '/:locale(ko|en)',
        has: [{ type: 'query' as const, key }],
        destination: '/:locale/collabs',
        statusCode: 301 as const,
      })),
      { source: LEGACY, destination: '/ko', statusCode: 301 },
      { source: `${LEGACY}/:slug`, destination: '/ko/collabs/:slug', statusCode: 301 },
      { source: `/:locale(ko|en)${LEGACY}`, destination: '/:locale', statusCode: 301 },
      { source: `/:locale(ko|en)${LEGACY}/:slug`, destination: '/:locale/collabs/:slug', statusCode: 301 },
    ];
  },
  // 콜라보 상세의 마크다운 사본(AI 도구용). 점이 든 경로라 proxy(next-intl)를 거치지 않는다
  async rewrites() {
    return [{ source: '/:locale(ko|en)/collabs/:slug.md', destination: '/:locale/collabs/:slug/md' }];
  },
  images: {
    // Vercel Hobby 한도(이미지 변환 5천 건/월)를 아끼는 설정. 업로드 커버는 내용 해시 주소라 바뀌지 않으니 31일 캐시하고,
    // 만들 수 있는 너비·품질·형식을 줄여 같은 이미지의 변환 수를 줄인다. MEDIA_VARIANTS=1이면 커버는 이 경로를 아예 타지 않는다
    minimumCacheTTL: 2678400,
    formats: ['image/webp'],
    qualities: [75],
    deviceSizes: [640, 828, 1200, 1600],
    imageSizes: [256, 384],
    remotePatterns: process.env.MEDIA_BASE_URL ? [new URL(`${process.env.MEDIA_BASE_URL}/**`)] : [],
  },
};

export default withNextIntl(nextConfig);
