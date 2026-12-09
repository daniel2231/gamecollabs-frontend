import { Badge, Button, Flex, Text } from '@radix-ui/themes';
import type { Metadata } from 'next';
import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { AdminNav } from '@/components/admin/AdminNav';
import { AnalyticsOptOut } from '@/components/admin/AnalyticsOptOut';
import { LogoMark } from '@/components/site/LogoMark';
import { adminApi, isMockApi } from '@/lib/api';
import { devBypassEnabled, getAdminSession } from '@/lib/auth/session';

export const metadata: Metadata = { title: '관리자', robots: { index: false, follow: false } };

export default async function AdminLayout({ children, params }: LayoutProps<'/[locale]'>) {
  const { locale } = await params;
  const session = await getAdminSession();
  if (!session) redirect(`/${locale}/admin/login`);
  const admin = adminApi(session.token);
  // 후속 확인 수(제안 + 확인하지 않은 자동 반영)는 메뉴 표시용이라 실패해도(백엔드에 기능이 없을 때 등) 화면을 막지 않는다
  const [{ counts }, followUps, submissions] = await Promise.all([
    admin.listQueue({ status: 'review' }),
    Promise.all([admin.listFollowUps('proposals'), admin.listFollowUps('applied').catch(() => [])]).then(([p, a]) => p.length + a.length, () => null),
    admin.listSubmissions({ status: 'new' }).then((r) => r.counts.tip + r.counts.correction + r.counts.feedback, () => null),
  ]);

  return (
    <div className="ct-admin">
      <AnalyticsOptOut />
      <nav aria-label="관리자 메뉴" className="ct-admin-nav">
        <Flex align="center" gap="2" className="ct-admin-nav-brand">
          <LogoMark size={22} />
          <Text weight="bold">관리자</Text>
          {isMockApi() && (
            <Badge color="amber" variant="soft" size="1">
              mock
            </Badge>
          )}
        </Flex>
        <Suspense fallback={null}>
          <AdminNav counts={counts} followUps={followUps} submissions={submissions} />
        </Suspense>
        <Flex direction="column" gap="2" className="ct-admin-nav-foot">
          <Text size="1" color="gray">
            {session.name ?? session.login}
            {devBypassEnabled() && ' · 인증 생략(개발)'}
          </Text>
          <Flex gap="2" wrap="wrap">
            <Button asChild size="1" variant="soft" color="gray">
              <a href={`/${locale}`}>사이트 보기</a>
            </Button>
            {!devBypassEnabled() && (
              <form action="/api/auth/logout" method="post">
                <Button size="1" variant="soft" color="gray" type="submit">
                  로그아웃
                </Button>
              </form>
            )}
          </Flex>
        </Flex>
      </nav>
      {children}
    </div>
  );
}
