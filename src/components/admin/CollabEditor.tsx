'use client';

import {
  CheckIcon,
  Cross2Icon,
  ExclamationTriangleIcon,
  ExternalLinkIcon,
  InfoCircledIcon,
  PlusIcon,
  TrashIcon,
} from '@radix-ui/react-icons';
import {
  AlertDialog,
  Badge,
  Button,
  Callout,
  Card,
  Checkbox,
  Dialog,
  Flex,
  Heading,
  IconButton,
  Select,
  SegmentedControl,
  Table,
  Text,
  TextArea,
  TextField,
  Tooltip,
  VisuallyHidden,
} from '@radix-ui/themes';
import { useEffect, useMemo, useState, useTransition } from 'react';
import { getCollabForCompare, mirrorCollabCover, saveCollab, transitionCollab } from '@/app/[locale]/admin/actions';
import { Link, useRouter } from '@/i18n/navigation';
import { adminPeriodLabel, FOLLOW_UP_REASON_HINT, FOLLOW_UP_REASON_LABEL } from '@/lib/followup';
import type { TermNode } from '@/lib/taxonomy';
import { flatten } from '@/lib/taxonomy';
import { youtubeIdOf, youtubeThumbnailUrl, youtubeWatchUrl } from '@/lib/youtube';
import {
  COMPANY_ROLES,
  CONDITIONAL_DEFAULT_DAYS,
  END_CONDITIONS,
  SOURCE_TYPES,
  type AdminCollab,
  type CollabInput,
  type CompanyRole,
  type EndCondition,
  type FollowUpApplied,
  type Period,
  type Transition,
} from '@/schema';
import { CoverField } from './CoverField';
import { EntityCombobox, type EntityChoice } from './EntityCombobox';
import type { KindOption } from './EntityFormDialog';
import { slugify } from './EntityFormDialog';
import { TermMultiSelect } from './TermMultiSelect';

export type Trees = Record<'category' | 'region' | 'platform' | 'collab_type' | 'partner_category', TermNode[]>;

type Props = {
  collab: AdminCollab | null;
  trees: Trees;
  entities: Record<string, EntityChoice>;
  locale: string;
};

const ROLE_LABEL: Record<CompanyRole, string> = {
  publisher: '퍼블리셔',
  developer: '개발사',
  licensor: 'IP 홀더',
  brand_partner: '브랜드 파트너',
  organizer: '주최',
  unspecified: '역할 미지정',
};
const SOURCE_LABEL = { official: '공식', press: '보도', social: '소셜', store: '스토어' } as const;
const STATUS_LABEL = { draft: '초안', in_review: '검수 요청됨', published: '발행됨', archived: '보관' } as const;
const ORIGIN_LABEL = { manual: '수동', gpt: 'GPT 수집', agent: '에이전트', migration: '이관' } as const;

type SourceRow = CollabInput['sources'][number] & { key: string };
type VenueRow = { key: string; ko: string; en: string; address: string; url: string };
type VideoRow = { key: string; link: string; ko: string; en: string };
type CompanyRow = { key: string; entity: EntityChoice | null; role: CompanyRole };

const today = () => new Date().toISOString().slice(0, 10);
const blankSource = (primary: boolean): SourceRow => ({
  key: crypto.randomUUID(),
  url: '',
  title: '',
  publisher: '',
  type: 'official',
  isPrimary: primary,
  accessedAt: today(),
});

const blankVenue = (): VenueRow => ({ key: crypto.randomUUID(), ko: '', en: '', address: '', url: '' });
const blankVideo = (): VideoRow => ({ key: crypto.randomUUID(), link: '', ko: '', en: '' });
const filledVideo = (v: VideoRow) => [v.link, v.ko, v.en].some((x) => x.trim());

function initialState(collab: AdminCollab | null, entities: Record<string, EntityChoice>) {
  const party = (role: 'host' | 'partner') => {
    const id = collab?.parties.find((p) => p.role === role)?.propertyId;
    return id ? (entities[id] ?? { id, slug: id, label: id, category: null }) : null;
  };
  return {
    slug: collab?.slug ?? '',
    ko: { title: '', summary: '', note: '', ...collab?.i18n.ko },
    en: { title: '', summary: '', note: '', ...collab?.i18n.en },
    host: party('host'),
    partner: party('partner'),
    companies: (collab?.companies ?? []).map<CompanyRow>((c) => ({
      key: crypto.randomUUID(),
      entity: entities[c.companyId] ?? { id: c.companyId, slug: c.companyId, label: c.companyId, category: null },
      role: c.role,
    })),
    category: collab?.category ?? null,
    regions: collab?.regions ?? [],
    platforms: collab?.platforms ?? [],
    collabTypes: collab?.collabTypes ?? [],
    period: collab?.period ?? ({ start: null, end: null, precision: 'day', endKind: 'tba' } satisfies Period),
    contentTba: collab?.contentTba ?? false,
    sources: collab?.sources.length
      ? collab.sources.map((s) => ({ ...s, key: crypto.randomUUID() }))
      : [blankSource(true)],
    // 새 문서는 커버 없음(null), 기존 문서는 백엔드가 주지 않으면 undefined(모름)
    cover: collab ? collab.cover : null,
    venues: (collab?.venues ?? []).map<VenueRow>((v) => ({
      key: crypto.randomUUID(),
      ko: v.name.ko,
      en: v.name.en,
      address: v.address ?? '',
      url: v.url ?? '',
    })),
    videos: (collab?.videos ?? []).map<VideoRow>((v) => ({
      key: crypto.randomUUID(),
      link: youtubeWatchUrl(v.youtubeId),
      ko: v.title?.ko ?? '',
      en: v.title?.en ?? '',
    })),
  };
}

type FormState = ReturnType<typeof initialState>;

/** 수집기가 바꾼 항목 이름(편집기 안내용) */
function appliedFields(a: FollowUpApplied): string[] {
  return [a.period && '기간', a.i18n && '제목/요약', a.contentTba !== null && '내용 미발표 표시'].filter((f): f is string => Boolean(f));
}

export function CollabEditor({ collab, trees, entities, locale }: Props) {
  const router = useRouter();
  const [form, setFormState] = useState<FormState>(() => initialState(collab, entities));
  const [rev, setRev] = useState(collab?.rev ?? null);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<{ code: string; message?: string; fields?: Record<string, string> } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // 성공 안내는 고정된 머리말 자리를 차지하므로 잠시 뒤 걷는다(오류는 고칠 때까지 둔다)
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  const [pending, start] = useTransition();
  const [slugTouched, setSlugTouched] = useState(Boolean(collab));
  // 커버는 손댄 경우에만 보낸다. 백엔드가 현재 커버를 주지 않을 때 저장으로 지워 버리지 않게 하려는 것
  const [coverTouched, setCoverTouched] = useState(false);

  const setForm = (update: Partial<FormState> | ((f: FormState) => FormState)) => {
    setFormState((f) => (typeof update === 'function' ? update(f) : { ...f, ...update }));
    setDirty(true);
    setNotice(null);
  };

  const kindOptions: KindOption[] = flatten(trees.partner_category).map((n) => ({ key: n.key, label: n.label }));
  const partnerKindLabel = form.partner?.category
    ? (flatten(trees.partner_category).find((n) => n.key === form.partner!.category)?.label ?? form.partner.category)
    : null;
  const status = collab?.status ?? 'draft';

  // 원본은 보존하고, 사람이 해당 필드를 채우면 해결된 것으로 본다
  const unresolved = (collab?.unmapped ?? []).filter((u) => {
    const v = form[u.field as 'platforms' | 'regions' | 'collabTypes' | 'category'];
    return Array.isArray(v) ? v.length === 0 : !v;
  });

  const checks = useMemo(() => {
    const hasSource = form.sources.some((s) => s.url.trim());
    const required = Boolean(form.ko.title.trim() && form.slug && form.host && form.partner);
    return [
      { ok: hasSource, label: '출처 1개 이상', blocking: true },
      { ok: required, label: required ? '필수 필드' : '필수 필드 누락', blocking: true },
      { ok: unresolved.length === 0, label: unresolved.length ? `분류 매핑 ${unresolved.length}건 미해결` : '분류 매핑', blocking: true },
      { ok: Boolean(form.en.summary.trim() && form.en.title.trim() && form.ko.summary.trim()), label: '한/영 제목/요약', blocking: true },
      // 현재 커버를 모르면(undefined) 판단하지 않는다
      ...(form.cover === undefined ? [] : [{ ok: Boolean(form.cover), label: form.cover ? '커버 이미지' : '커버 이미지 없음', blocking: false }]),
    ];
  }, [form, unresolved.length]);
  const unlinked = (collab?.parties ?? []).filter((p) => !p.propertyId && !(p.role === 'host' ? form.host : form.partner));
  const canPublish = checks.every((c) => c.ok || !c.blocking) && (status === 'draft' || status === 'in_review');

  function toInput(): CollabInput {
    const sources = form.sources.filter((s) => s.url.trim());
    // 아무것도 쓰지 않은 줄은 버린다. 빈 이름은 그대로 보내 검증 오류로 알린다
    const venues = form.venues
      .filter((v) => [v.ko, v.en, v.address, v.url].some((x) => x.trim()))
      .map((v) => ({ name: { ko: v.ko.trim(), en: v.en.trim() }, address: v.address.trim() || null, url: v.url.trim() || null }));
    // 링크는 영상 ID로 바꿔 보낸다. 유튜브 링크가 아니면 그대로 보내 검증 오류로 알린다. 제목은 한·영 모두 비우면 없음(null)
    const videos = form.videos.filter(filledVideo).map((v) => ({
      youtubeId: youtubeIdOf(v.link) ?? v.link.trim(),
      title: v.ko.trim() || v.en.trim() ? { ko: v.ko.trim(), en: v.en.trim() } : null,
    }));
    const hasPrimary = sources.some((s) => s.isPrimary);
    return {
      slug: form.slug.trim(),
      i18n: { ko: form.ko, en: form.en },
      parties: [
        ...(form.host ? [{ propertyId: form.host.id, role: 'host' as const }] : []),
        ...(form.partner ? [{ propertyId: form.partner.id, role: 'partner' as const }] : []),
      ],
      companies: form.companies.flatMap((c) => (c.entity ? [{ companyId: c.entity.id, role: c.role }] : [])),
      category: form.category,
      regions: form.regions,
      platforms: form.platforms,
      collabTypes: form.collabTypes,
      period: normalizePeriod(form.period),
      sources: sources.map(({ key: _key, ...s }, i) => ({ ...s, url: s.url.trim(), isPrimary: hasPrimary ? s.isPrimary : i === 0 })),
      ...(coverTouched || !collab ? { cover: form.cover ?? null } : {}),
      // 백엔드가 현재 장소를 주지 않았으면(undefined) 사람이 입력했을 때만 보낸다
      ...(!collab || collab.venues !== undefined || venues.length > 0 ? { venues } : {}),
      // 백엔드가 현재 영상을 주지 않았으면(undefined) 사람이 입력했을 때만 보낸다
      ...(!collab || collab.videos !== undefined || videos.length > 0 ? { videos } : {}),
      // 백엔드가 현재 값을 주지 않았으면(undefined) 켰을 때만 보낸다
      ...(!collab || collab.contentTba !== undefined || form.contentTba ? { contentTba: form.contentTba } : {}),
    };
  }

  async function persist(): Promise<AdminCollab | null> {
    const res = await saveCollab(collab?.id ?? null, toInput(), rev);
    if (!res.ok) {
      setError(res.error);
      return null;
    }
    setError(null);
    setRev(res.data.rev);
    setDirty(false);
    setCoverTouched(false);
    // 다른 사이트에서 끌어온 이미지는 원본 주소로만 저장되므로, 바로 우리 저장소로 복사한다(실패해도 저장은 된 상태).
    // 백엔드의 시간별 작업도 다시 시도하지만, 여기서 하면 결과를 바로 보여줄 수 있다
    const cover = res.data.cover;
    if (cover?.originalUrl && !cover.storageKey) {
      const mirrored = await mirrorCollabCover(res.data.id);
      const next = mirrored.ok ? mirrored.data.collab.cover : undefined;
      if (next !== undefined) setFormState((f) => ({ ...f, cover: next }));
      if (!mirrored.ok || mirrored.data.result === 'failed') {
        setError({
          code: 'mirror_failed',
          message: `저장했지만 원본 이미지를 우리 저장소로 복사하지 못했습니다${next?.mirrorError ? `(${next.mirrorError})` : ''}. 이미지를 내려받아 파일로 올려 주세요.`,
        });
      }
      if (mirrored.ok) return mirrored.data.collab;
    }
    return res.data;
  }

  function onSave() {
    start(async () => {
      const saved = await persist();
      if (!saved) return;
      setNotice('저장했습니다');
      if (!collab) {
        router.push(`/admin?id=${saved.id}`);
        return;
      }
      // 저장으로 목록 조건(예: 커버 없음만)에서 빠져도 지금 편집하던 항목을 계속 보여준다
      const sp = new URLSearchParams(window.location.search);
      if (sp.get('id') !== collab.id) {
        sp.set('id', collab.id);
        router.replace(`/admin?${sp}`, { scroll: false });
      }
      router.refresh();
    });
  }

  function onTransition(action: Transition, reason?: string) {
    start(async () => {
      if (dirty || !collab) {
        const saved = await persist();
        if (!saved) return;
        if (!collab) {
          router.push(`/admin?id=${saved.id}`);
          return;
        }
      }
      const res = await transitionCollab(collab.id, action, reason);
      if (!res.ok) return setError(res.error);
      setError(null);
      setRev(res.data.rev);
      setNotice({ submit: '검수 요청했습니다', publish: '발행했습니다', archive: '보관했습니다', reopen: '초안으로 되돌렸습니다' }[action]);
      // 상태가 바뀌어 목록에서 빠져도 방금 처리한 항목을 계속 보여준다
      const sp = new URLSearchParams(window.location.search);
      sp.set('id', collab.id);
      router.replace(`/admin?${sp}`, { scroll: false });
      router.refresh();
    });
  }

  const fieldError = (key: string) =>
    error?.fields?.[key] ? (
      <span className="ct-error-text" role="alert">
        {error.fields[key]}
      </span>
    ) : null;

  return (
    <Flex direction="column" gap="5">
      {/* 머리말: 스크롤해도 저장·발행 버튼과 저장 결과 안내가 보이도록 위에 고정한다 */}
      <div className="ct-editor-bar">
        <Flex wrap="wrap" align="start" justify="between" gap="4">
          <Flex direction="column" gap="2" style={{ minWidth: 0 }}>
            <Flex wrap="wrap" align="center" gap="2">
              <Badge color={status === 'published' ? 'grass' : status === 'in_review' ? 'indigo' : 'gray'} variant="soft">
                {STATUS_LABEL[status]}
              </Badge>
              {collab && (
                <Text size="1" color="gray">
                  {ORIGIN_LABEL[collab.origin.type]}
                  {collab.origin.runId && (
                    <>
                      {' / run '}
                      <span className="ct-mono">{collab.origin.runId}</span>
                    </>
                  )}
                  {collab.origin.confidence !== null && ` / 신뢰도 ${collab.origin.confidence.toFixed(2)}`}
                  {' / '}
                  <span className="ct-mono">rev {rev}</span>
                </Text>
              )}
              {dirty && (
                <Badge color="amber" variant="soft">
                  저장 안 됨
                </Badge>
              )}
            </Flex>
            <Heading as="h1" size="6">
              {form.ko.title || (collab ? collab.slug : '새 콜라보')}
            </Heading>
            {status === 'published' && collab && (
              <Text size="2">
                <a href={`/${locale}/collabs/${collab.slug}`} target="_blank" rel="noreferrer" style={{ color: 'var(--accent-11)' }}>
                  공개 페이지 보기 <ExternalLinkIcon style={{ verticalAlign: 'middle' }} />
                </a>
              </Text>
            )}
          </Flex>
          <Flex wrap="wrap" gap="2">
            {collab && status !== 'archived' && <ArchiveButton disabled={pending} onConfirm={(reason) => onTransition('archive', reason)} published={status === 'published'} savedCount={collab.bookmarkCount ?? 0} />}
            <Button variant="surface" color="gray" onClick={onSave} loading={pending} disabled={!dirty && Boolean(collab)}>
              {collab ? '임시 저장' : '초안 만들기'}
            </Button>
            {collab && (status === 'in_review' || status === 'archived') && (
              <Button variant="soft" color="gray" onClick={() => onTransition('reopen')} disabled={pending}>
                {status === 'archived' ? '초안으로 복구' : '초안으로 되돌리기'}
              </Button>
            )}
            {collab && (status === 'draft' || status === 'in_review') && (
              <Tooltip content={canPublish ? '저장 후 발행합니다' : '발행 조건을 먼저 충족하세요'}>
                <Button onClick={() => onTransition('publish')} disabled={!canPublish || pending} aria-describedby="publish-checklist">
                  발행
                </Button>
              </Tooltip>
            )}
          </Flex>
        </Flex>

        {notice && (
          <Callout.Root color="grass" size="1" role="status">
            <Callout.Icon>
              <CheckIcon />
            </Callout.Icon>
            <Callout.Text>{notice}</Callout.Text>
          </Callout.Root>
        )}
        {error && (
          <Callout.Root color="red" size="1" role="alert">
            <Callout.Icon>
              <ExclamationTriangleIcon />
            </Callout.Icon>
            <Callout.Text>{error.message ?? (error.code === 'validation_failed' ? '입력값을 확인하세요' : error.code)}</Callout.Text>
            {/* Callout.Text는 p라 목록을 안에 넣을 수 없다. 아이콘이 아닌 자식은 같은 글 열에 놓인다 */}
            {error.fields && (
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 'var(--font-size-2)' }}>
                {Object.entries(error.fields).map(([k, v]) => (
                  <li key={k}>
                    <span className="ct-mono">{k}</span>: {v}
                  </li>
                ))}
              </ul>
            )}
          </Callout.Root>
        )}
      </div>

      {collab && collab.duplicates.length > 0 && (
        <Callout.Root color="amber" role="status">
          <Callout.Icon>
            <ExclamationTriangleIcon />
          </Callout.Icon>
          <Flex wrap="wrap" align="center" gap="3" style={{ gridColumn: '2' }}>
            <Callout.Text style={{ flex: '1 1 300px' }}>
              중복 후보 {collab.duplicates.length}건 —{' '}
              {collab.duplicates.map((d, i) => (
                <span key={d.id}>
                  {i > 0 && ', '}
                  <strong className="ct-mono">{d.slug}</strong> ({d.reason === 'same_source' ? '같은 출처 URL' : '같은 작품 쌍, 시작일 ±14일'})
                </span>
              ))}
            </Callout.Text>
            <CompareDialog current={collab} otherId={collab.duplicates[0]!.id} />
          </Flex>
        </Callout.Root>
      )}

      {collab?.followUp?.applied && (
        <Callout.Root color="blue" role="status">
          <Callout.Icon>
            <InfoCircledIcon />
          </Callout.Icon>
          <Flex wrap="wrap" align="center" gap="3" style={{ gridColumn: '2' }}>
            <Callout.Text style={{ flex: '1 1 300px' }}>
              수집기가 {collab.followUp.applied.at.slice(0, 10)}에 <strong>{appliedFields(collab.followUp.applied).join('/')}</strong>을(를) 바꿨습니다. 아직
              확인하지 않았습니다.
            </Callout.Text>
            <Button asChild size="1" variant="soft">
              <Link href="/admin/followups?view=applied">바뀐 내용 보기</Link>
            </Button>
          </Flex>
        </Callout.Root>
      )}

      {collab?.followUp && (collab.followUp.reason || collab.followUp.proposal) && (
        <Callout.Root color={collab.followUp.proposal || collab.followUp.escalated ? 'amber' : 'gray'} role="status">
          <Callout.Icon>
            <ExclamationTriangleIcon />
          </Callout.Icon>
          <Flex wrap="wrap" align="center" gap="3" style={{ gridColumn: '2' }}>
            <Callout.Text style={{ flex: '1 1 300px' }}>
              {collab.followUp.proposal ? (
                <>재확인에서 찾은 변경 제안이 기다리고 있습니다.</>
              ) : (
                <>
                  후속 확인: <strong>{FOLLOW_UP_REASON_LABEL[collab.followUp.reason!]}</strong> — {FOLLOW_UP_REASON_HINT[collab.followUp.reason!]}{' '}
                  {collab.followUp.escalated
                    ? `${collab.followUp.unchanged}번 확인해도 소식이 없습니다.`
                    : collab.followUp.nextCheckAt && `다음 확인 ${collab.followUp.nextCheckAt.slice(0, 10)}.`}
                </>
              )}
            </Callout.Text>
            {(collab.followUp.proposal || collab.followUp.escalated) && (
              <Button asChild size="1" variant="soft">
                <Link href={collab.followUp.proposal ? '/admin/followups' : '/admin/followups?view=escalated'}>
                  {collab.followUp.proposal ? '제안 보기' : '알림 목록'}
                </Link>
              </Button>
            )}
          </Flex>
        </Callout.Root>
      )}

      <section id="publish-checklist" aria-label="발행 조건" className="ct-checklist">
        {checks.map((c) => (
          <Flex
            key={c.label}
            gap="2"
            align="center"
            p="3"
            style={{
              borderRadius: 'var(--radius-2)',
              background: c.ok ? 'var(--grass-a3)' : c.blocking ? 'var(--red-a3)' : 'var(--amber-a3)',
              color: c.ok ? 'var(--grass-11)' : c.blocking ? 'var(--red-11)' : 'var(--amber-11)',
            }}
          >
            {c.ok ? <CheckIcon aria-label="충족" /> : <Cross2Icon aria-label={c.blocking ? '미충족' : '경고'} />}
            <Text size="2">
              {c.label}
              {!c.ok && !c.blocking && ' (발행 가능)'}
            </Text>
          </Flex>
        ))}
      </section>

      <Card size="3">
        {/* 넓은 화면에서는 짧은 구역끼리 두 열로 나란히 놓는다(.ct-editor-form의 grid-area) */}
        <div className="ct-editor-form">
          <FormSection title="제목/slug" area="title">
            <div className="ct-two">
              <Text as="label" className="ct-field">
                <span className="ct-label">한국어 제목 *</span>
                <TextField.Root
                  value={form.ko.title}
                  aria-invalid={Boolean(error?.fields?.['i18n.ko.title']) || undefined}
                  onChange={(e) => setForm((f) => ({ ...f, ko: { ...f.ko, title: e.target.value } }))}
                />
                {fieldError('i18n.ko.title')}
              </Text>
              <Text as="label" className="ct-field">
                <span className="ct-label">English title</span>
                <TextField.Root
                  value={form.en.title}
                  onChange={(e) => {
                    const title = e.target.value;
                    setForm((f) => ({ ...f, en: { ...f.en, title }, slug: slugTouched ? f.slug : slugify(title) }));
                  }}
                />
              </Text>
            </div>
            <Text as="label" className="ct-field" mt="3">
              <span className="ct-label">slug * (기존 MDX id 유지, 공개 URL에 쓰임)</span>
              <TextField.Root
                className="ct-mono"
                value={form.slug}
                aria-invalid={Boolean(error?.fields?.slug) || undefined}
                onChange={(e) => {
                  setSlugTouched(true);
                  setForm({ slug: e.target.value });
                }}
              />
              {fieldError('slug')}
            </Text>
          </FormSection>

          <FormSection title="요약" area="summary">
            <div className="ct-two">
              <Text as="label" className="ct-field">
                <span className="ct-label">한국어</span>
                <TextArea rows={4} value={form.ko.summary} onChange={(e) => setForm((f) => ({ ...f, ko: { ...f.ko, summary: e.target.value } }))} />
              </Text>
              <Text as="label" className="ct-field">
                <span className="ct-label">English</span>
                <TextArea rows={4} value={form.en.summary} onChange={(e) => setForm((f) => ({ ...f, en: { ...f.en, summary: e.target.value } }))} />
              </Text>
            </div>
          </FormSection>

          <FormSection title="커버 이미지" area="cover">
            <CoverField
              value={form.cover}
              onChange={(cover) => {
                setCoverTouched(true);
                setForm({ cover });
              }}
            />
            {fieldError('cover')}
          </FormSection>

          <FormSection title="참여 작품" area="parties">
            <div className="ct-two" style={{ alignItems: 'start' }}>
              <EntityCombobox kind="property" label="호스트 (게임) *" value={form.host} onChange={(host) => setForm({ host })} kindOptions={kindOptions} invalid={Boolean(error?.fields?.parties) && !form.host} />
              <div>
                <EntityCombobox kind="property" label="파트너 *" value={form.partner} onChange={(partner) => setForm({ partner })} kindOptions={kindOptions} invalid={Boolean(error?.fields?.parties) && !form.partner} />
                {partnerKindLabel && (
                  <Text as="p" size="1" color="gray" mt="1" mb="0">
                    파트너 분류: {partnerKindLabel} (작품의 분류에서 자동 결정)
                  </Text>
                )}
              </div>
            </div>
            {fieldError('parties')}
            {unlinked.length > 0 && (
              <Callout.Root color="amber" size="1" mt="2">
                <Callout.Icon>
                  <ExclamationTriangleIcon />
                </Callout.Icon>
                <Callout.Text>
                  아직 작품에 연결되지 않은 수집 이름:{' '}
                  {unlinked.map((p) => `${p.role === 'host' ? '호스트' : '파트너'} “${p.name?.ko || p.name?.en}”`).join(', ')}. 위에서
                  기존 작품을 고르거나 새로 만들어 연결하세요. 고르기 전까지는 수집된 이름이 그대로 보존됩니다.
                </Callout.Text>
              </Callout.Root>
            )}
          </FormSection>

          <FormSection title="참여 회사" area="companies">
            <Flex direction="column" gap="3">
              {form.companies.map((row, i) => (
                <Flex key={row.key} gap="2" align="end" wrap="wrap">
                  <div style={{ flex: '1 1 240px' }}>
                    <EntityCombobox
                      kind="company"
                      label={`회사 ${i + 1}`}
                      value={row.entity}
                      kindOptions={kindOptions}
                      onChange={(entity) => setForm((f) => ({ ...f, companies: f.companies.map((c) => (c.key === row.key ? { ...c, entity } : c)) }))}
                    />
                  </div>
                  <div className="ct-field" style={{ flex: '0 1 180px' }}>
                    <span className="ct-label">역할</span>
                    <Select.Root value={row.role} onValueChange={(role) => setForm((f) => ({ ...f, companies: f.companies.map((c) => (c.key === row.key ? { ...c, role: role as CompanyRole } : c)) }))}>
                      <Select.Trigger aria-label={`회사 ${i + 1} 역할`} />
                      <Select.Content position="popper">
                        {COMPANY_ROLES.map((r) => (
                          <Select.Item key={r} value={r}>
                            {ROLE_LABEL[r]}
                          </Select.Item>
                        ))}
                      </Select.Content>
                    </Select.Root>
                  </div>
                  <IconButton variant="soft" color="gray" aria-label={`회사 ${i + 1} 삭제`} onClick={() => setForm((f) => ({ ...f, companies: f.companies.filter((c) => c.key !== row.key) }))}>
                    <TrashIcon />
                  </IconButton>
                </Flex>
              ))}
              <div>
                <Button variant="soft" color="gray" size="2" onClick={() => setForm((f) => ({ ...f, companies: [...f.companies, { key: crypto.randomUUID(), entity: null, role: 'publisher' }] }))}>
                  <PlusIcon /> 회사 추가
                </Button>
              </div>
            </Flex>
          </FormSection>

          <FormSection title="기간" area="period">
            <PeriodFields period={form.period} onChange={(period) => setForm({ period })} />
            <Text as="label" size="2" className="ct-check" mt="3">
              <Checkbox checked={form.contentTba} onCheckedChange={(checked) => setForm({ contentTba: checked === true })} />
              콜라보 내용 미발표 — 아이템/스킨/이벤트 등이 아직 안 나왔으면 켭니다. 수집기가 다시 확인합니다.
            </Text>
          </FormSection>

          <FormSection title="분류" hint="taxonomy_terms 키만 선택 가능" area="taxonomy">
            {(collab?.unmappedOther.length ?? 0) > 0 && (
              <Text as="p" size="1" color="gray" mt="0" mb="3">
                참고용 수집 원본값: {collab!.unmappedOther.map((u) => `${u.field} “${u.raw}”`).join(', ')}
              </Text>
            )}
            <div className="ct-two">
              <div className="ct-field">
                <span className="ct-label">카테고리</span>
                <Select.Root value={form.category ?? '__none'} onValueChange={(v) => setForm({ category: v === '__none' ? null : v })}>
                  <Select.Trigger aria-label="카테고리" />
                  <Select.Content position="popper">
                    <Select.Item value="__none">선택 안 함</Select.Item>
                    {flatten(trees.category).map((n) => (
                      <Select.Item key={n.key} value={n.key}>
                        {n.label}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
                {unresolved.some((u) => u.field === 'category') && (
                  <span className="ct-error-text">
                    수집 원본값 {unresolved.filter((u) => u.field === 'category').map((r) => `“${r.raw}”`).join(', ')} 매핑 실패 — 원본은 보존됨
                  </span>
                )}
                {fieldError('category')}
              </div>
              {(
                [
                  ['regions', '권역', trees.region],
                  ['platforms', '플랫폼', trees.platform],
                  ['collabTypes', '콜라보 유형', trees.collab_type],
                ] as const
              ).map(([field, label, tree]) => {
                const raw = unresolved.filter((u) => u.field === field);
                return (
                  <div key={field}>
                    <TermMultiSelect
                      label={label}
                      tree={tree}
                      value={form[field]}
                      onChange={(v) => setForm({ [field]: v })}
                      invalid={raw.length > 0 || Boolean(error?.fields?.[field])}
                      describedBy={raw.length ? `${field}-unmapped` : undefined}
                    />
                    {raw.length > 0 && (
                      <span id={`${field}-unmapped`} className="ct-error-text">
                        수집 원본값 {raw.map((r) => `“${r.raw}”`).join(', ')} 매핑 실패 — 원본은 보존됨
                      </span>
                    )}
                    {fieldError(field)}
                  </div>
                );
              })}
            </div>
          </FormSection>

          <FormSection area="videos" title="영상" hint="게임·파트너 공식 채널의 유튜브 영상만(PV, 트레일러, 발표). 제목은 비우거나 한/영 모두">
            <VideosEditor rows={form.videos} errors={error?.fields} onChange={(videos) => setForm({ videos })} />
            {fieldError('videos')}
          </FormSection>

          <FormSection area="venues" title="장소" hint="오프라인 콜라보만. 이름은 한/영 필수, 주소는 공식 표기 그대로">
            <VenuesEditor rows={form.venues} errors={error?.fields} onChange={(venues) => setForm({ venues })} />
            {fieldError('venues')}
          </FormSection>

          <FormSection title="출처" hint="최소 1개, 주 출처 1개" area="sources">
            <SourcesEditor
              rows={form.sources}
              status={new Map((collab?.sourceStatus ?? []).map((s) => [s.url, s.httpStatus]))}
              onChange={(sources) => setForm({ sources })}
            />
            {fieldError('sources')}
          </FormSection>
        </div>
      </Card>
    </Flex>
  );
}

function normalizePeriod(p: Period): Period {
  if (p.endKind !== 'conditional') p = { ...p, endCondition: undefined, endNote: undefined, endNoteI18n: undefined, expectedEnd: undefined, endEstimated: undefined };
  else if (!p.endCondition) p = { ...p, endCondition: 'other' };
  if (p.precision === 'unknown') return { ...p, start: null, end: p.endKind === 'fixed' ? p.end : null, expectedStart: p.expectedStart || null };
  p = { ...p, expectedStart: undefined };
  const fix = (d: string | null) => (d && p.precision === 'month' ? `${d.slice(0, 7)}-01` : d);
  return { ...p, start: fix(p.start), end: p.endKind === 'fixed' ? fix(p.end) : null };
}

function FormSection({ title, hint, area, children }: { title: string; hint?: string; area: string; children: React.ReactNode }) {
  return (
    <fieldset data-area={area} style={{ border: 0, margin: 0, padding: 0, minWidth: 0, gridArea: area }}>
      <legend style={{ padding: '0 0 12px' }}>
        <Text weight="bold">{title}</Text>
        {hint && (
          <Text size="2" color="gray">
            {' '}
            — {hint}
          </Text>
        )}
      </legend>
      {children}
    </fieldset>
  );
}

function PeriodFields({ period, onChange }: { period: Period; onChange: (p: Period) => void }) {
  const inputType = period.precision === 'month' ? 'month' : 'date';
  const shown = (d: string | null) => (d ? (inputType === 'month' ? d.slice(0, 7) : d) : '');
  const parse = (v: string) => (v ? (inputType === 'month' ? `${v}-01` : v) : null);
  return (
    <Flex wrap="wrap" gap="4" align="end">
      <div className="ct-field">
        <span className="ct-label">정확도</span>
        <Select.Root value={period.precision} onValueChange={(precision) => onChange({ ...period, precision: precision as Period['precision'] })}>
          <Select.Trigger aria-label="날짜 정확도" />
          <Select.Content position="popper">
            <Select.Item value="day">일 단위</Select.Item>
            <Select.Item value="month">월 단위</Select.Item>
            <Select.Item value="unknown">미상</Select.Item>
          </Select.Content>
        </Select.Root>
      </div>
      {period.precision !== 'unknown' && (
        <Text as="label" className="ct-field">
          <span className="ct-label">시작일</span>
          <TextField.Root type={inputType} className="ct-mono" value={shown(period.start)} onChange={(e) => onChange({ ...period, start: parse(e.target.value) })} style={{ colorScheme: 'dark' }} />
        </Text>
      )}
      {period.precision === 'unknown' && (
        <Text as="label" className="ct-field">
          <span className="ct-label">예상 시작 시기 (출처에 있을 때만)</span>
          <TextField.Root
            type="month"
            className="ct-mono"
            value={period.expectedStart?.slice(0, 7) ?? ''}
            onChange={(e) => onChange({ ...period, expectedStart: e.target.value || null })}
            title="“2027년 초”, “2027년 9~12월”처럼 출처가 대략적인 시기를 줄 때 그 첫 달. 재확인 일정에만 쓰고 공개 화면에는 나오지 않습니다."
            style={{ colorScheme: 'dark' }}
          />
        </Text>
      )}
      <div className="ct-field">
        <span className="ct-label" id="endkind-label">
          종료 구분
        </span>
        <SegmentedControl.Root value={period.endKind} onValueChange={(endKind) => onChange({ ...period, endKind: endKind as Period['endKind'] })} aria-labelledby="endkind-label">
          <SegmentedControl.Item value="fixed">종료일 지정</SegmentedControl.Item>
          <SegmentedControl.Item value="permanent">상시</SegmentedControl.Item>
          <SegmentedControl.Item value="tba">미발표</SegmentedControl.Item>
          <SegmentedControl.Item value="conditional">조건부</SegmentedControl.Item>
        </SegmentedControl.Root>
      </div>
      {period.endKind === 'conditional' && <ConditionalEndFields period={period} onChange={onChange} />}
      {period.endKind === 'fixed' && period.precision !== 'unknown' && (
        <Text as="label" className="ct-field">
          <span className="ct-label">종료일</span>
          <TextField.Root type={inputType} className="ct-mono" value={shown(period.end)} onChange={(e) => onChange({ ...period, end: parse(e.target.value) })} style={{ colorScheme: 'dark' }} />
        </Text>
      )}
    </Flex>
  );
}

const END_CONDITION_LABEL: Record<EndCondition, string> = {
  sold_out: '재고 소진 시 종료',
  tied_event: '다른 일정에 종속',
  other: '기타 조건',
};

/** 조건부 종료: 조건, 출처가 말하는 조건 문구(두 언어), 출처가 준 경우에만 예상 종료 시기 */
function ConditionalEndFields({ period, onChange }: { period: Period; onChange: (p: Period) => void }) {
  const note = period.endNoteI18n ?? { ko: '', en: '' };
  const expected = period.expectedEnd ?? '';
  const expectedMonth = expected.length === 7;
  return (
    <Flex direction="column" gap="3" width="100%">
      <Flex wrap="wrap" gap="4" align="end">
        <div className="ct-field">
          <span className="ct-label">종료 조건</span>
          <Select.Root value={period.endCondition ?? 'other'} onValueChange={(v) => onChange({ ...period, endCondition: v as EndCondition })}>
            <Select.Trigger aria-label="종료 조건" />
            <Select.Content position="popper">
              {END_CONDITIONS.map((c) => (
                <Select.Item key={c} value={c}>
                  {END_CONDITION_LABEL[c]}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </div>
        <div className="ct-field">
          <span className="ct-label">예상 종료 시기 단위</span>
          <Select.Root
            value={expectedMonth ? 'month' : 'day'}
            onValueChange={(v) => onChange({ ...period, expectedEnd: expected ? (v === 'month' ? expected.slice(0, 7) : `${expected.slice(0, 7)}-01`) : null })}
          >
            <Select.Trigger aria-label="예상 종료 시기 단위" />
            <Select.Content position="popper">
              <Select.Item value="month">월 단위</Select.Item>
              <Select.Item value="day">일 단위</Select.Item>
            </Select.Content>
          </Select.Root>
        </div>
        <Text as="label" className="ct-field">
          <span className="ct-label">예상 종료 시기 (출처에 있을 때만)</span>
          <TextField.Root
            type={expectedMonth ? 'month' : 'date'}
            className="ct-mono"
            value={expected}
            onChange={(e) => onChange({ ...period, expectedEnd: e.target.value || null })}
            style={{ colorScheme: 'dark' }}
          />
        </Text>
      </Flex>
      <Flex wrap="wrap" gap="4">
        <Text as="label" className="ct-field" style={{ flex: 1, minWidth: 220 }}>
          <span className="ct-label">조건 문구 (한국어)</span>
          <TextField.Root placeholder="예: 제11탄 업데이트 점검까지" value={note.ko} maxLength={200} onChange={(e) => onChange({ ...period, endNoteI18n: { ...note, ko: e.target.value } })} />
        </Text>
        <Text as="label" className="ct-field" style={{ flex: 1, minWidth: 220 }}>
          <span className="ct-label">조건 문구 (영어)</span>
          <TextField.Root placeholder="e.g. Until the 11th pack's maintenance" value={note.en} maxLength={200} onChange={(e) => onChange({ ...period, endNoteI18n: { ...note, en: e.target.value } })} />
        </Text>
      </Flex>
      <Text size="1" color="gray">
        예상 종료 시기가 없으면 시작 후 {CONDITIONAL_DEFAULT_DAYS}일까지 진행 중, 그 뒤로 “종료(추정)”으로 표시됩니다. 조건 문구는 두 언어를 모두 넣어야 저장됩니다.
      </Text>
    </Flex>
  );
}

function SourcesEditor({ rows, status, onChange }: { rows: SourceRow[]; status: Map<string, number | null>; onChange: (rows: SourceRow[]) => void }) {
  const update = (key: string, patch: Partial<SourceRow>) => onChange(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  return (
    <Flex direction="column" gap="3">
      <Table.Root variant="surface" size="1" style={{ overflowX: 'auto' }}>
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell width="48px">주</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell minWidth="280px">URL / 제목 / 발행처</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell width="120px">유형</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell width="80px">상태</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell width="160px">확인일</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell width="48px">
              <VisuallyHidden>삭제</VisuallyHidden>
            </Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rows.map((r, i) => {
            const http = status.get(r.url);
            return (
              <Table.Row key={r.key} align="center">
                <Table.Cell>
                  <input
                    type="radio"
                    name="primary-source"
                    aria-label={`출처 ${i + 1}을 주 출처로`}
                    checked={r.isPrimary}
                    onChange={() => onChange(rows.map((x) => ({ ...x, isPrimary: x.key === r.key })))}
                    style={{ accentColor: 'var(--accent-9)' }}
                  />
                </Table.Cell>
                <Table.Cell>
                  <Flex direction="column" gap="1">
                    <TextField.Root size="1" type="url" className="ct-mono" placeholder="https://" aria-label={`출처 ${i + 1} URL`} value={r.url} onChange={(e) => update(r.key, { url: e.target.value })} />
                    <Flex gap="1">
                      <TextField.Root size="1" placeholder="제목" aria-label={`출처 ${i + 1} 제목`} value={r.title} onChange={(e) => update(r.key, { title: e.target.value })} style={{ flex: 2 }} />
                      <TextField.Root size="1" placeholder="발행처" aria-label={`출처 ${i + 1} 발행처`} value={r.publisher} onChange={(e) => update(r.key, { publisher: e.target.value })} style={{ flex: 1 }} />
                    </Flex>
                  </Flex>
                </Table.Cell>
                <Table.Cell>
                  <Select.Root size="1" value={r.type} onValueChange={(type) => update(r.key, { type: type as SourceRow['type'] })}>
                    <Select.Trigger aria-label={`출처 ${i + 1} 유형`} />
                    <Select.Content position="popper">
                      {SOURCE_TYPES.map((t) => (
                        <Select.Item key={t} value={t}>
                          {SOURCE_LABEL[t]}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select.Root>
                </Table.Cell>
                <Table.Cell>
                  {http == null ? (
                    <Text size="1" color="gray">
                      미확인
                    </Text>
                  ) : (
                    <Badge className="ct-mono" color={http < 400 ? 'grass' : 'red'} variant="soft">
                      {http}
                    </Badge>
                  )}
                </Table.Cell>
                <Table.Cell>
                  <TextField.Root size="1" type="date" className="ct-mono" aria-label={`출처 ${i + 1} 확인일`} value={r.accessedAt} onChange={(e) => update(r.key, { accessedAt: e.target.value })} style={{ colorScheme: 'dark' }} />
                </Table.Cell>
                <Table.Cell>
                  <IconButton size="1" variant="ghost" color="gray" aria-label={`출처 ${i + 1} 삭제`} onClick={() => onChange(rows.filter((x) => x.key !== r.key))} disabled={rows.length === 1}>
                    <TrashIcon />
                  </IconButton>
                </Table.Cell>
              </Table.Row>
            );
          })}
        </Table.Body>
      </Table.Root>
      <div>
        <Button variant="soft" color="gray" size="2" onClick={() => onChange([...rows, blankSource(rows.length === 0)])}>
          <PlusIcon /> 출처 추가
        </Button>
      </div>
    </Flex>
  );
}

function VenuesEditor({ rows, errors, onChange }: { rows: VenueRow[]; errors?: Record<string, string>; onChange: (rows: VenueRow[]) => void }) {
  const update = (key: string, patch: Partial<VenueRow>) => onChange(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  // 저장 때 빈 줄을 빼므로, 오류 경로의 번호는 내용이 있는 줄 기준이다
  const filled = rows.filter((r) => [r.ko, r.en, r.address, r.url].some((x) => x.trim())).map((r) => r.key);
  const rowErrors = (key: string) => {
    const i = filled.indexOf(key);
    if (i < 0 || !errors) return [];
    return Object.entries(errors).flatMap(([path, message]) => (path.startsWith(`venues.${i}.`) ? [message] : []));
  };
  return (
    <Flex direction="column" gap="3">
      {rows.length > 0 && (
        <Table.Root variant="surface" size="1" style={{ overflowX: 'auto' }}>
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell minWidth="240px">이름 (한국어 / 영어)</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell minWidth="280px">주소 / 장소 페이지</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell width="48px">
                <VisuallyHidden>삭제</VisuallyHidden>
              </Table.ColumnHeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map((r, i) => {
              const messages = rowErrors(r.key);
              return (
                <Table.Row key={r.key} align="center">
                  <Table.Cell>
                    <Flex direction="column" gap="1">
                      <TextField.Root size="1" placeholder="한국어 이름" aria-label={`장소 ${i + 1} 한국어 이름`} value={r.ko} onChange={(e) => update(r.key, { ko: e.target.value })} maxLength={200} />
                      <TextField.Root size="1" placeholder="English name" aria-label={`장소 ${i + 1} 영어 이름`} value={r.en} onChange={(e) => update(r.key, { en: e.target.value })} maxLength={200} />
                      {messages.map((m) => (
                        <span key={m} className="ct-error-text" role="alert">
                          {m}
                        </span>
                      ))}
                    </Flex>
                  </Table.Cell>
                  <Table.Cell>
                    <Flex direction="column" gap="1">
                      <TextField.Root size="1" placeholder="주소 (공식 표기, 없으면 비움)" aria-label={`장소 ${i + 1} 주소`} value={r.address} onChange={(e) => update(r.key, { address: e.target.value })} maxLength={300} />
                      <TextField.Root size="1" type="url" className="ct-mono" placeholder="https:// (장소 페이지, 없으면 비움)" aria-label={`장소 ${i + 1} URL`} value={r.url} onChange={(e) => update(r.key, { url: e.target.value })} />
                    </Flex>
                  </Table.Cell>
                  <Table.Cell>
                    <IconButton size="1" variant="ghost" color="gray" aria-label={`장소 ${i + 1} 삭제`} onClick={() => onChange(rows.filter((x) => x.key !== r.key))}>
                      <TrashIcon />
                    </IconButton>
                  </Table.Cell>
                </Table.Row>
              );
            })}
          </Table.Body>
        </Table.Root>
      )}
      <div>
        <Button variant="soft" color="gray" size="2" onClick={() => onChange([...rows, blankVenue()])} disabled={rows.length >= 20}>
          <PlusIcon /> 장소 추가
        </Button>
      </div>
    </Flex>
  );
}

function VideosEditor({ rows, errors, onChange }: { rows: VideoRow[]; errors?: Record<string, string>; onChange: (rows: VideoRow[]) => void }) {
  const update = (key: string, patch: Partial<VideoRow>) => onChange(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  // 저장 때 빈 줄을 빼므로, 오류 경로의 번호는 내용이 있는 줄 기준이다
  const filled = rows.filter(filledVideo).map((r) => r.key);
  const rowErrors = (key: string) => {
    const i = filled.indexOf(key);
    if (i < 0 || !errors) return [];
    return Object.entries(errors).flatMap(([path, message]) => (path.startsWith(`videos.${i}.`) ? [message] : []));
  };
  return (
    <Flex direction="column" gap="3">
      {rows.length > 0 && (
        <Table.Root variant="surface" size="1" style={{ overflowX: 'auto' }}>
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell width="120px">미리보기</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell minWidth="260px">유튜브 링크</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell minWidth="220px">제목 (한국어 / 영어, 선택)</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell width="48px">
                <VisuallyHidden>삭제</VisuallyHidden>
              </Table.ColumnHeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map((r, i) => {
              const id = youtubeIdOf(r.link);
              const invalid = Boolean(r.link.trim()) && !id;
              const messages = rowErrors(r.key);
              return (
                <Table.Row key={r.key} align="center">
                  <Table.Cell>
                    {id ? (
                      <a href={youtubeWatchUrl(id)} target="_blank" rel="noopener noreferrer" aria-label={`영상 ${i + 1} 유튜브에서 보기`}>
                        <img src={youtubeThumbnailUrl(id)} alt="" width={112} height={63} style={{ display: 'block', objectFit: 'cover', border: '1px solid var(--ct-line)' }} />
                      </a>
                    ) : (
                      <Text size="1" color="gray">
                        —
                      </Text>
                    )}
                  </Table.Cell>
                  <Table.Cell>
                    <Flex direction="column" gap="1">
                      <TextField.Root
                        size="1"
                        type="url"
                        className="ct-mono"
                        placeholder="https://www.youtube.com/watch?v=…"
                        aria-label={`영상 ${i + 1} 유튜브 링크`}
                        aria-invalid={invalid || undefined}
                        color={invalid ? 'red' : undefined}
                        value={r.link}
                        onChange={(e) => update(r.key, { link: e.target.value })}
                      />
                      {invalid && <span className="ct-error-text">유튜브 영상 링크가 아닙니다(watch, youtu.be, shorts, embed, live 링크)</span>}
                      {messages.map((m) => (
                        <span key={m} className="ct-error-text" role="alert">
                          {m}
                        </span>
                      ))}
                    </Flex>
                  </Table.Cell>
                  <Table.Cell>
                    <Flex direction="column" gap="1">
                      <TextField.Root size="1" placeholder="한국어 제목 (예: 콜라보 PV)" aria-label={`영상 ${i + 1} 한국어 제목`} value={r.ko} onChange={(e) => update(r.key, { ko: e.target.value })} maxLength={200} />
                      <TextField.Root size="1" placeholder="English title (e.g. Collab trailer)" aria-label={`영상 ${i + 1} 영어 제목`} value={r.en} onChange={(e) => update(r.key, { en: e.target.value })} maxLength={200} />
                    </Flex>
                  </Table.Cell>
                  <Table.Cell>
                    <IconButton size="1" variant="ghost" color="gray" aria-label={`영상 ${i + 1} 삭제`} onClick={() => onChange(rows.filter((x) => x.key !== r.key))}>
                      <TrashIcon />
                    </IconButton>
                  </Table.Cell>
                </Table.Row>
              );
            })}
          </Table.Body>
        </Table.Root>
      )}
      <div>
        <Button variant="soft" color="gray" size="2" onClick={() => onChange([...rows, blankVideo()])} disabled={rows.length >= 10}>
          <PlusIcon /> 영상 추가
        </Button>
      </div>
    </Flex>
  );
}

function ArchiveButton({ onConfirm, disabled, published, savedCount }: { onConfirm: (reason: string) => void; disabled: boolean; published: boolean; savedCount: number }) {
  const [reason, setReason] = useState('');
  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger>
        <Button variant="surface" color="red" disabled={disabled}>
          {published ? '보관…' : '폐기…'}
        </Button>
      </AlertDialog.Trigger>
      <AlertDialog.Content maxWidth="440px">
        <AlertDialog.Title>{published ? '보관할까요?' : '이 초안을 폐기할까요?'}</AlertDialog.Title>
        <AlertDialog.Description size="2">
          {published ? '공개 페이지에서 내려가고 보관 목록으로 옮겨집니다.' : '보관 상태로 옮겨집니다. 폐기 사유는 수집 프롬프트 개선에 쓰입니다.'}
        </AlertDialog.Description>
        {published && savedCount > 0 && (
          <Callout.Root color="amber" size="1" mt="3">
            <Callout.Text>
              회원 {savedCount}명이 이 콜라보를 저장했습니다. 보관하면 그들의 저장 목록과 피드에서 사라집니다(다시 발행하면 돌아옵니다).
            </Callout.Text>
          </Callout.Root>
        )}
        <Text as="label" className="ct-field" mt="3">
          <span className="ct-label">사유</span>
          <TextArea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="예: 공식 발표 아님, 중복, 날짜 오류" />
        </Text>
        <Flex gap="2" mt="4" justify="end">
          <AlertDialog.Cancel>
            <Button variant="soft" color="gray">
              취소
            </Button>
          </AlertDialog.Cancel>
          <AlertDialog.Action>
            <Button color="red" onClick={() => onConfirm(reason)}>
              {published ? '보관' : '폐기'}
            </Button>
          </AlertDialog.Action>
        </Flex>
      </AlertDialog.Content>
    </AlertDialog.Root>
  );
}

function CompareDialog({ current, otherId }: { current: AdminCollab; otherId: string }) {
  const [other, setOther] = useState<AdminCollab | null>(null);
  const [failed, setFailed] = useState(false);
  const rows: [string, (c: AdminCollab) => string][] = [
    ['상태', (c) => STATUS_LABEL[c.status]],
    ['제목', (c) => c.i18n.ko.title],
    ['slug', (c) => c.slug],
    ['기간', (c) => adminPeriodLabel(c.period)],
    ['작품', (c) => c.parties.map((p) => `${p.role}:${p.propertyId}`).join(', ')],
    ['출처', (c) => c.sources.map((s) => s.url).join('\n')],
  ];
  return (
    <Dialog.Root
      onOpenChange={async (open) => {
        if (!open || other) return;
        const res = await getCollabForCompare(otherId);
        if (res.ok && res.data) setOther(res.data);
        else setFailed(true);
      }}
    >
      <Dialog.Trigger>
        <Button size="1" variant="surface" color="amber">
          나란히 비교
        </Button>
      </Dialog.Trigger>
      <Dialog.Content maxWidth="860px">
        <Dialog.Title>중복 후보 비교</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="3">
          같은 콜라보라면 이 초안을 폐기하고 기존 항목을 수정하세요.
        </Dialog.Description>
        {failed ? (
          <Text color="red">불러오지 못했습니다.</Text>
        ) : (
          <Table.Root variant="surface" size="1">
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell width="80px" />
                <Table.ColumnHeaderCell>이 초안</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>기존 항목</Table.ColumnHeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {rows.map(([label, get]) => {
                const a = get(current);
                const b = other ? get(other) : '…';
                return (
                  <Table.Row key={label}>
                    <Table.RowHeaderCell>{label}</Table.RowHeaderCell>
                    <Table.Cell style={{ whiteSpace: 'pre-line', wordBreak: 'break-all', background: other && a === b ? 'var(--amber-a2)' : undefined }}>{a}</Table.Cell>
                    <Table.Cell style={{ whiteSpace: 'pre-line', wordBreak: 'break-all', background: other && a === b ? 'var(--amber-a2)' : undefined }}>{b}</Table.Cell>
                  </Table.Row>
                );
              })}
            </Table.Body>
          </Table.Root>
        )}
        <Flex justify="end" mt="4">
          <Dialog.Close>
            <Button variant="soft" color="gray">
              닫기
            </Button>
          </Dialog.Close>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
}
