'use client';

import { DiscordLogoIcon } from '@radix-ui/react-icons';
import { Button, Flex, Spinner, Text } from '@radix-ui/themes';
import { useTranslations } from 'next-intl';
import { useMember } from '@/components/member/MemberProvider';
import { loginHref } from '@/components/member/loginHref';
import { ReportForm } from './ReportForm';

/**
 * 의견 보내기 폼. 피드백은 로그인한 회원만 보낼 수 있어(연락처는 받지 않는다), 로그아웃 상태면
 * 폼 대신 Discord 로그인 버튼을 보여 준다. 공개 페이지는 정적이라 로그인 여부는 MemberProvider가 브라우저에서 확인한다.
 * 서버 액션과 백엔드도 회원인지 다시 확인한다.
 */
export function FeedbackForm({ path, onClose }: { path?: string; onClose?: () => void }) {
  const t = useTranslations('Report');
  const { status } = useMember();

  if (status === 'loading') {
    return (
      <Flex justify="center" py="5">
        <Spinner size="3" />
      </Flex>
    );
  }
  if (status === 'out') {
    return (
      <Flex direction="column" gap="4">
        <Text as="p" size="2" m="0">
          {t('feedbackLoginRequired')}
        </Text>
        <Flex gap="2" justify="end">
          {onClose && (
            <Button type="button" variant="soft" color="gray" onClick={onClose}>
              {t('cancel')}
            </Button>
          )}
          <Button asChild highContrast>
            <a href={loginHref()} rel="nofollow">
              <DiscordLogoIcon />
              {t('feedbackLogin')}
            </a>
          </Button>
        </Flex>
      </Flex>
    );
  }
  return <ReportForm kind="feedback" path={path} onClose={onClose} />;
}
