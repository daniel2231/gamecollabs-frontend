import type { MetadataRoute } from 'next';
import { siteUrl } from '@/lib/site';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: [
        '/api/',
        '/ko/admin',
        '/en/admin',
        // 색인하지 않는(noindex) 목록 조합: 검색어, 여러 조건(&), 한 분류에 여러 항목(,).
        // 크롤러가 조합을 끝없이 돌며 함수 실행·전송량(Vercel Hobby 한도)을 쓰지 않게 한다. 필터 하나짜리 랜딩은 그대로 열어 둔다
        '/*/collabs?*q=',
        '/*/collabs?*&',
        '/*/collabs?*,',
        '/*/collabs?*%2C',
      ],
    },
    sitemap: `${siteUrl()}/sitemap.xml`,
  };
}
