'use client';

import { Dialog, Link as RadixLink } from '@radix-ui/themes';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ReportForm } from './ReportForm';

/** 푸터의 “의견 보내기”: 사이트 자체에 대한 불편·제안을 보내는 대화상자 */
export function FeedbackDialog() {
  const t = useTranslations('Report');
  const [open, setOpen] = useState(false);
  // 여는 순간의 페이지 주소(경로+쿼리)를 참고용으로 함께 보낸다
  const [path, setPath] = useState<string>();
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next) setPath(`${window.location.pathname}${window.location.search}`.slice(0, 500));
        setOpen(next);
      }}
    >
      <Dialog.Trigger>
        <RadixLink asChild size="2" color="gray">
          <button type="button" className="ct-link-button">
            {t('feedbackOpen')}
          </button>
        </RadixLink>
      </Dialog.Trigger>
      <Dialog.Content maxWidth="520px">
        <Dialog.Title>{t('feedbackTitle')}</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          {t('feedbackDescription')}
        </Dialog.Description>
        <ReportForm kind="feedback" path={path} onClose={() => setOpen(false)} />
      </Dialog.Content>
    </Dialog.Root>
  );
}
