import { Flex, Heading, Text } from '@radix-ui/themes';
import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { ReportForm } from '@/components/report/ReportForm';
import type { Locale } from '@/i18n/routing';
import { alternatesFor } from '@/lib/seo';

export async function generateMetadata({ params }: PageProps<'/[locale]/feedback'>): Promise<Metadata> {
  const locale = (await params).locale as Locale;
  const t = await getTranslations({ locale, namespace: 'Report' });
  return {
    title: t('feedbackPageTitle'),
    description: t('feedbackDescription'),
    alternates: alternatesFor(locale, '/feedback'),
    // 폼만 있는 페이지라 검색 결과에 올리지 않는다
    robots: { index: false, follow: true },
  };
}

/** 사이트 의견 보내기. 푸터의 대화상자와 같은 폼을 링크로 열 수 있게 둔 페이지 */
export default async function FeedbackPage({ params }: PageProps<'/[locale]/feedback'>) {
  const locale = (await params).locale as Locale;
  setRequestLocale(locale);
  const t = await getTranslations('Report');
  return (
    <div className="ct-article">
      <Flex direction="column" gap="5">
        <Flex direction="column" gap="2">
          <Heading as="h1" size="8" weight="bold" style={{ letterSpacing: '-0.03em' }}>
            {t('feedbackPageTitle')}
          </Heading>
          <Text as="p" color="gray" m="0">
            {t('feedbackDescription')}
          </Text>
        </Flex>
        <ReportForm kind="feedback" />
      </Flex>
    </div>
  );
}
