/**
 * Express /v1 동작을 흉내 내는 메모리 구현. 서버 재시작 시 수정 사항은 사라진다.
 * 규칙(facetKeys 펼치기, phase 계산, en→ko 대체, 중복 판정)은 PRD 그대로 따른다.
 */
import { createHash, randomBytes } from 'node:crypto';
import { decodeJwt } from 'jose';
import { followUpReasonOf, nextCheckAt } from '@/lib/followup';
import { computePhase } from '@/lib/phase';
import { STATS_COMPANY_ROLES, type StatsCompanyRole } from '@/schema';
import type {
  AdminChangelogEntry,
  AdminMember,
  AdminCollab,
  AdminCover,
  AdminEntity,
  CollabDetail,
  CollabInput,
  CollabQuery,
  CollabSummary,
  CompanyDetail,
  Cover,
  EntityKind,
  FeaturedProperty,
  FollowUpItem,
  FollowUpState,
  Locale,
  Phase,
  PropertyDetail,
  Submission,
  TaxonomyTerm,
  TermRef,
  Transition,
} from '@/schema';
import { ApiError, type AdminApi, type EntityInput, type FollowType, type MemberList, type MemberApi, type MemberProfile, type PublicApi, type QueueFilter, type TermInput } from '../types';
import * as seed from './data';
import type { DbCollab, DbCompany, DbProperty } from './data';

/** 제보: 대상 콜라보는 id로만 두고 조회할 때 붙인다. ipHash는 백엔드처럼 주소 대신 해시 */
type DbSubmission = Omit<Submission, 'collab' | 'member'> & { collabId: string | null; memberId: string | null; ipHash: string };
type Store = {
  terms: TaxonomyTerm[];
  properties: DbProperty[];
  companies: DbCompany[];
  collabs: DbCollab[];
  submissions: DbSubmission[];
  changelog: AdminChangelogEntry[];
  /** 회원과 북마크(최근 저장이 앞) */
  members: (MemberProfile & {
    bookmarks: { slug: string; at: string }[];
    follows?: { type: FollowType; id: string; at: string }[];
    /** 관리자 화면용(이전 개발 서버의 회원에는 없을 수 있다) */
    active?: boolean;
    createdAt?: string;
    lastLoginAt?: string;
  })[];
};
// 개발 서버 핫 리로드에도 수정 내용이 유지되도록 전역에 둔다
const g = globalThis as { __collabTrackerMock?: Store };
const db: Store = (g.__collabTrackerMock ??= structuredClone({
  terms: seed.terms,
  properties: seed.properties,
  companies: seed.companies,
  collabs: seed.collabs,
  submissions: [],
  changelog: seed.changelog,
  members: [],
}));
// 제보·변경 내역이 생기기 전에 띄운 개발 서버의 전역 저장소에는 이 목록이 없다
db.submissions ??= [];
db.changelog ??= structuredClone(seed.changelog);
db.members ??= [];

// ── 공통 도우미 ───────────────────────────────────────────────

const termByKey = () => new Map(db.terms.map((t) => [t.key, t]));

function termRef(key: string, locale: Locale): TermRef {
  const t = termByKey().get(key);
  return { key, label: t ? t.label[locale] : key };
}

function localize(name: { ko: string; en: string; original?: string | null }, locale: Locale) {
  const value = locale === 'en' && name.en ? name.en : name.ko;
  return { value, fallback: locale === 'en' && !name.en, original: name.original ?? null };
}

const propertyById = (id: string) => db.properties.find((p) => p.id === id);
const companyById = (id: string) => db.companies.find((c) => c.id === id);

/** 입력 키 + 모든 상위 키 + partner 역할 작품의 kind */
export function facetKeys(c: DbCollab): string[] {
  const map = termByKey();
  const keys = new Set<string>();
  const add = (k: string) => {
    keys.add(k);
    for (const a of map.get(k)?.ancestors ?? []) keys.add(a);
  };
  [c.category, ...c.regions, ...c.platforms, ...c.collabTypes].forEach((k) => k && add(k));
  for (const p of c.parties) {
    if (p.role === 'partner') {
      const prop = propertyById(p.propertyId);
      if (prop) add(prop.kind);
    }
  }
  return [...keys];
}

function searchHaystack(c: DbCollab): string {
  const parts = [c.slug, c.i18n.ko.title, c.i18n.en.title, c.i18n.ko.summary, c.i18n.en.summary];
  for (const p of c.parties) {
    const prop = propertyById(p.propertyId);
    if (prop) parts.push(prop.name.ko, prop.name.en, prop.name.original ?? '', ...prop.aliases);
  }
  for (const co of c.companies) {
    const comp = companyById(co.companyId);
    if (comp) parts.push(comp.name.ko, comp.name.en, comp.name.original ?? '', ...comp.aliases);
  }
  return parts.join(' ').toLowerCase();
}

function toSummary(c: DbCollab, locale: Locale): CollabSummary {
  const enTitle = c.i18n.en.title;
  return {
    slug: c.slug,
    title: locale === 'en' && enTitle ? enTitle : c.i18n.ko.title,
    fallback: locale === 'en' && !enTitle,
    phase: computePhase(c.period),
    period: c.period,
    parties: c.parties.flatMap((p) => {
      const prop = propertyById(p.propertyId);
      if (!prop) return [];
      return [{ slug: prop.slug, role: p.role, kind: termRef(prop.kind, locale), name: localize(prop.name, locale) }];
    }),
    category: c.category ? termRef(c.category, locale) : null,
    regions: c.regions.map((k) => termRef(k, locale)),
    platforms: c.platforms.map((k) => termRef(k, locale)),
    collabTypes: c.collabTypes.map((k) => termRef(k, locale)),
    cover: c.cover
      ? {
          url: c.cover.url,
          originalUrl: c.cover.originalUrl,
          credit: c.cover.credit || null,
          alt: (locale === 'en' ? c.cover.alt.en : c.cover.alt.ko) || c.i18n.ko.title,
          width: c.cover.width,
          height: c.cover.height,
        }
      : null,
    publishedAt: c.publishedAt,
  };
}

const published = () => db.collabs.filter((c) => c.status === 'published');

/** 관리자 커버 → 공개 커버(요청 언어의 대체 텍스트, 없으면 fallbackAlt) */
function publicCover(c: AdminCover, locale: Locale, fallbackAlt: string): Cover {
  return {
    url: c.url,
    originalUrl: c.originalUrl,
    credit: c.credit || null,
    alt: (locale === 'en' ? c.alt.en : c.alt.ko) || fallbackAlt,
    width: c.width,
    height: c.height,
  };
}

function compareStart(a: DbCollab, b: DbCollab, dir: 1 | -1): number {
  const sa = a.period.precision === 'unknown' ? null : a.period.start;
  const sb = b.period.precision === 'unknown' ? null : b.period.start;
  if (sa === sb) return b.createdAt.localeCompare(a.createdAt);
  if (!sa) return 1; // 미상은 항상 뒤로
  if (!sb) return -1;
  return dir * sa.localeCompare(sb);
}

const PHASE_RANK: Record<Phase, number> = { ongoing: 0, upcoming: 1, ended: 2, unknown: 3 };

/** current 정렬(백엔드와 같은 규칙): 진행 중은 최근 시작순, 예정은 가까운 순, 종료는 최근 종료순, 시기 미상은 맨 뒤 */
function compareCurrent(now = new Date()) {
  return (a: DbCollab, b: DbCollab): number => {
    const pa = computePhase(a.period, now);
    const pb = computePhase(b.period, now);
    if (pa !== pb) return PHASE_RANK[pa] - PHASE_RANK[pb];
    if (pa === 'upcoming') return compareStart(a, b, 1);
    if (pa === 'ended') return (b.period.end ?? '').localeCompare(a.period.end ?? '') || compareStart(a, b, -1);
    return compareStart(a, b, -1);
  };
}

function filterCollabs(query: CollabQuery): DbCollab[] {
  const q = query.q?.toLowerCase();
  const property = query.property ? db.properties.find((p) => p.slug === query.property) : undefined;
  const company = query.company ? db.companies.find((c) => c.slug === query.company) : undefined;
  const facets = [query.category, query.partner_category, query.region, query.platform, query.collab_type].filter(
    (list) => list.length > 0,
  );
  const result = published().filter((c) => {
    if (q && !searchHaystack(c).includes(q)) return false;
    if (query.property && !(property && c.parties.some((p) => p.propertyId === property.id))) return false;
    if (query.company && !(company && c.companies.some((co) => co.companyId === company.id))) return false;
    if (facets.length) {
      const keys = new Set(facetKeys(c));
      // 같은 필드 안에서 OR, 필드 간 AND
      if (!facets.every((list) => list.some((k) => keys.has(k)))) return false;
    }
    if (query.phase && computePhase(c.period) !== query.phase) return false;
    if (query.from || query.to) {
      if (!c.period.start || c.period.precision === 'unknown') return false;
      const month = c.period.start.slice(0, 7);
      if (query.from && month < query.from) return false;
      if (query.to && month > query.to) return false;
    }
    return true;
  });
  if (query.sort === 'recent') {
    return result.sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''));
  }
  if (query.sort === 'current') return result.sort(compareCurrent());
  return result.sort((a, b) => compareStart(a, b, query.sort === 'start_asc' ? 1 : -1));
}

/** 검수 큐 한 페이지 크기(백엔드와 같은 100). MOCK_QUEUE_PAGE_SIZE로 줄여 페이지 넘김을 확인할 수 있다 */
const QUEUE_PAGE_SIZE = () => Number(process.env.MOCK_QUEUE_PAGE_SIZE) || 100;

// MOCK_LATENCY_MS로 실제 API 지연을 흉내 낸다(로딩·대기 화면 확인용). 기본 0
const delay = () => new Promise((r) => setTimeout(r, Number(process.env.MOCK_LATENCY_MS) || 0));

// ── 공개 API ─────────────────────────────────────────────────

export const mockPublicApi: PublicApi = {
  async listCollabs(query, locale) {
    await delay();
    const all = filterCollabs(query);
    const offset = query.cursor ? Number(Buffer.from(query.cursor, 'base64url').toString()) || 0 : 0;
    const page = all.slice(offset, offset + query.limit);
    const next = offset + query.limit < all.length ? Buffer.from(String(offset + query.limit)).toString('base64url') : null;
    return { items: page.map((c) => toSummary(c, locale)), total: all.length, nextCursor: next };
  },

  async getCollab(slug, locale): Promise<CollabDetail | null> {
    await delay();
    const c = published().find((x) => x.slug === slug);
    if (!c) return null;
    const base = toSummary(c, locale);
    const enSummary = c.i18n.en.summary;
    const host = c.parties.find((p) => p.role === 'host')?.propertyId;
    const partner = c.parties.find((p) => p.role === 'partner')?.propertyId;
    const related = published()
      .filter((o) => o.id !== c.id)
      .flatMap<CollabDetail['related'][number]>((o) => {
        if (host && o.parties.some((p) => p.role === 'host' && p.propertyId === host))
          return [{ ...toSummary(o, locale), relation: 'same_host' as const }];
        if (partner && o.parties.some((p) => p.role === 'partner' && p.propertyId === partner))
          return [{ ...toSummary(o, locale), relation: 'same_partner' as const }];
        return [];
      })
      .slice(0, 6);
    return {
      ...base,
      summary: locale === 'en' && enSummary ? enSummary : c.i18n.ko.summary,
      summaryFallback: locale === 'en' && !enSummary,
      note: (locale === 'en' ? c.i18n.en.note : c.i18n.ko.note) || null,
      companies: c.companies.flatMap((co) => {
        const comp = companyById(co.companyId);
        return comp ? [{ slug: comp.slug, role: co.role, name: localize(comp.name, locale) }] : [];
      }),
      sources: [...c.sources].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary)),
      venues: (c.venues ?? []).map((v) => ({ name: locale === 'en' ? v.name.en : v.name.ko, address: v.address, url: v.url })),
      videos: (c.videos ?? []).map((v) => ({ youtubeId: v.youtubeId, title: v.title ? (locale === 'en' ? v.title.en : v.title.ko) : null })),
      related,
      updatedAt: c.updatedAt,
    };
  },

  async listFeaturedProperties(locale): Promise<FeaturedProperty[]> {
    await delay();
    return db.properties
      .filter((p) => p.featuredOrder != null)
      .sort((a, b) => a.featuredOrder! - b.featuredOrder! || a.name.ko.localeCompare(b.name.ko, 'ko'))
      .map((p) => {
        const list = published()
          .filter((c) => c.parties.some((x) => x.propertyId === p.id))
          .sort((a, b) => compareStart(a, b, -1));
        const others = new Set(list.flatMap((c) => c.parties.filter((x) => x.propertyId !== p.id).map((x) => x.propertyId)));
        const name = localize(p.name, locale);
        const latest = list.find((c) => c.cover);
        return {
          slug: p.slug,
          kind: termRef(p.kind, locale),
          name,
          collabCount: list.length,
          counterpartCount: others.size,
          ongoingCount: list.filter((c) => computePhase(c.period) === 'ongoing').length,
          image: p.image ? publicCover(p.image, locale, name.value) : null,
          latestCover: latest?.cover ? publicCover(latest.cover, locale, name.value) : null,
        };
      });
  },

  async getProperty(slug, locale): Promise<PropertyDetail | null> {
    await delay();
    const p = db.properties.find((x) => x.slug === slug);
    if (!p) return null;
    const list = published()
      .filter((c) => c.parties.some((x) => x.propertyId === p.id))
      .sort((a, b) => compareStart(a, b, -1));
    const counterparts = new Map<string, { slug: string; name: string; count: number }>();
    const types = new Map<string, number>();
    for (const c of list) {
      for (const x of c.parties) {
        if (x.propertyId === p.id) continue;
        const other = propertyById(x.propertyId);
        if (!other) continue;
        const cur = counterparts.get(other.slug) ?? { slug: other.slug, name: localize(other.name, locale).value, count: 0 };
        cur.count++;
        counterparts.set(other.slug, cur);
      }
      for (const t of c.collabTypes) types.set(t, (types.get(t) ?? 0) + 1);
    }
    const parent = p.parentId ? propertyById(p.parentId) : undefined;
    const starts = list.map((c) => c.period.start).filter((s): s is string => Boolean(s));
    return {
      slug: p.slug,
      kind: termRef(p.kind, locale),
      name: localize(p.name, locale),
      nameKo: p.name.ko,
      nameEn: p.name.en || null,
      aliases: p.aliases,
      officialUrl: p.officialUrl,
      parent: parent ? { slug: parent.slug, name: localize(parent.name, locale).value } : null,
      stats: {
        collabCount: list.length,
        counterpartCount: counterparts.size,
        latestStart: starts.sort().at(-1) ?? null,
      },
      counterparts: [...counterparts.values()].sort((a, b) => b.count - a.count),
      typeDistribution: [...types.entries()]
        .map(([key, count]) => ({ ...termRef(key, locale), count }))
        .sort((a, b) => b.count - a.count),
      collabs: list.map((c) => toSummary(c, locale)),
    };
  },

  async getCompany(slug, locale): Promise<CompanyDetail | null> {
    await delay();
    const co = db.companies.find((x) => x.slug === slug);
    if (!co) return null;
    const list = published()
      .filter((c) => c.companies.some((x) => x.companyId === co.id))
      .sort((a, b) => compareStart(a, b, -1));
    const roles = new Map<string, number>();
    const props = new Map<string, { slug: string; name: string; count: number }>();
    for (const c of list) {
      for (const x of c.companies) if (x.companyId === co.id) roles.set(x.role, (roles.get(x.role) ?? 0) + 1);
      for (const x of c.parties) {
        const prop = propertyById(x.propertyId);
        if (!prop) continue;
        const cur = props.get(prop.slug) ?? { slug: prop.slug, name: localize(prop.name, locale).value, count: 0 };
        cur.count++;
        props.set(prop.slug, cur);
      }
    }
    const starts = list.map((c) => c.period.start).filter((s): s is string => Boolean(s));
    return {
      slug: co.slug,
      name: localize(co.name, locale),
      nameKo: co.name.ko,
      nameEn: co.name.en || null,
      aliases: co.aliases,
      country: co.country,
      stats: { collabCount: list.length, latestStart: starts.sort().at(-1) ?? null },
      roles: [...roles.entries()].map(([role, count]) => ({ role: role as DbCollab['companies'][number]['role'], count })),
      properties: [...props.values()].sort((a, b) => b.count - a.count),
      collabs: list.map((c) => ({
        ...toSummary(c, locale),
        companyRole: c.companies.find((x) => x.companyId === co.id)!.role,
      })),
    };
  },

  async getTaxonomies() {
    await delay();
    return db.terms.filter((t) => !t.deprecated);
  },

  // 백엔드 규칙 그대로: year는 그해 시작한 것만, years는 year와 상관없이 전체, 파트너 분류는 콜라보당 한 번
  async getStats({ locale = 'ko', year } = {}) {
    await delay();
    const all = published();
    const list = year ? all.filter((c) => c.period.start?.startsWith(`${year}-`)) : all;
    const byPhase = { upcoming: 0, ongoing: 0, ended: 0, unknown: 0 };
    for (const c of list) byPhase[computePhase(c.period)]++;
    const tally = (keys: string[]) => {
      const counts = new Map<string, number>();
      for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
      return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    };
    const terms = (keys: string[]) => tally(keys).map(([key, count]) => ({ ...termRef(key, locale), count }));
    const top = <T extends { slug: string; name: { ko: string; en: string } }>(ids: string[], byId: (id: string) => T | undefined) =>
      tally(ids)
        .slice(0, 10)
        .flatMap(([id, count]) => {
          const e = byId(id);
          return e ? [{ entity: e, count }] : [];
        });
    const partyIds = (role: 'host' | 'partner') => list.flatMap((c) => [...new Set(c.parties.filter((p) => p.role === role).map((p) => p.propertyId))]);
    const properties = (role: 'host' | 'partner') =>
      top(partyIds(role), propertyById).map(({ entity, count }) => ({
        slug: entity.slug,
        name: localize(entity.name, locale).value,
        kind: termRef(entity.kind, locale),
        count,
      }));
    const companyRanking = (role: StatsCompanyRole) =>
      top(
        list.flatMap((c) => [...new Set(c.companies.filter((x) => x.role === role).map((x) => x.companyId))]),
        companyById,
      ).map(({ entity, count }) => ({ slug: entity.slug, name: localize(entity.name, locale).value, count }));
    return {
      published: list.length,
      byPhase,
      year: year ?? null,
      undated: list.filter((c) => !c.period.start).length,
      monthly: tally(list.flatMap((c) => (c.period.start ? [c.period.start.slice(0, 7)] : [])))
        .map(([month, count]) => ({ month, count }))
        .sort((a, b) => a.month.localeCompare(b.month)),
      years: tally(all.flatMap((c) => (c.period.start ? [c.period.start.slice(0, 4)] : [])))
        .map(([y, count]) => ({ year: Number(y), count }))
        .sort((a, b) => a.year - b.year),
      category: terms(list.flatMap((c) => (c.category ? [c.category] : []))),
      partnerCategory: terms(
        list.flatMap((c) => [...new Set(c.parties.filter((p) => p.role === 'partner').flatMap((p) => propertyById(p.propertyId)?.kind ?? []))]),
      ),
      region: terms(list.flatMap((c) => c.regions)),
      platform: terms(list.flatMap((c) => c.platforms)),
      collabType: terms(list.flatMap((c) => c.collabTypes)),
      topHosts: properties('host'),
      topPartners: properties('partner'),
      topCompanies: Object.fromEntries(STATS_COMPANY_ROLES.map((r) => [r, companyRanking(r)])),
    };
  },


  async getSitemap() {
    await delay();
    const list = published();
    const propIds = new Set(list.flatMap((c) => c.parties.map((p) => p.propertyId)));
    const compIds = new Set(list.flatMap((c) => c.companies.map((x) => x.companyId)));
    return {
      collabs: list.map((c) => ({ slug: c.slug, updatedAt: c.updatedAt })),
      properties: db.properties.filter((p) => propIds.has(p.id)).map((p) => ({ slug: p.slug })),
      companies: db.companies.filter((c) => compIds.has(c.id)).map((c) => ({ slug: c.slug })),
    };
  },

  // 백엔드 규칙 그대로: IP당 시간당 10건, 오류 제보는 발행된 콜라보만, 열린 같은 제보는 다시 쌓지 않는다
  async submitReport(input, clientIp) {
    await delay();
    const ipHash = createHash('sha256').update(clientIp ?? 'unknown').digest('hex').slice(0, 32);
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    if (db.submissions.filter((x) => x.ipHash === ipHash && x.createdAt > hourAgo).length >= 10) {
      throw new ApiError(429, 'rate_limited', 'too many submissions');
    }
    let collabId: string | null = null;
    if (input.kind === 'correction') {
      const c = published().find((x) => x.slug === input.collab);
      if (!c) throw new ApiError(404, 'not_found', 'collab not found');
      collabId = c.id;
    }
    const url = input.url ?? null;
    const note = input.note || null;
    const feedback = input.kind === 'feedback';
    const category = feedback ? (input.category ?? null) : null;
    const path = feedback ? (input.path ?? null) : null;
    // 피드백은 활성 회원만(차단·삭제된 회원은 백엔드처럼 403)
    let memberId: string | null = null;
    if (feedback) {
      memberId = db.members.find((m) => m.id === input.member && m.active)?.id ?? null;
      if (!memberId) throw new ApiError(403, 'member_inactive', 'feedback requires an active member');
    }
    const open = db.submissions.find(
      (x) =>
        x.status === 'new' &&
        x.kind === input.kind &&
        (input.kind === 'tip'
          ? x.url === url
          : feedback
            ? x.category === category && x.note === note && x.path === path && x.memberId === memberId
            : x.collabId === collabId && x.note === note),
    );
    if (open) return;
    db.submissions.push({
      id: `sub_${Date.now().toString(36)}${db.submissions.length}`,
      kind: input.kind,
      status: 'new',
      url,
      note,
      locale: input.locale,
      collabId,
      category,
      path,
      memberId,
      ipHash,
      createdAt: now(),
    });
  },

  async listChangelog(locale) {
    await delay();
    return changelogNewestFirst()
      .filter((e) => e.published)
      .map((e) => ({ id: e.id, version: e.version, date: e.date, body: e.body[locale] }));
  },

  async upsertDiscordMember(profile) {
    await delay();
    let m = db.members.find((x) => x.discordId === profile.discordId);
    if (m?.active === false) throw new ApiError(403, 'member_disabled');
    if (m) Object.assign(m, profile, { lastLoginAt: now() });
    else db.members.push((m = { ...profile, id: randomBytes(12).toString('hex'), bookmarks: [], active: true, createdAt: now(), lastLoginAt: now() }));
    return { id: m.id, discordId: m.discordId, username: m.username, globalName: m.globalName, avatar: m.avatar };
  },
};

const BOOKMARK_PAGE = 24;

/** 백엔드처럼 회원 JWT의 sub(회원 id)로 찾는다. 서명은 Next.js가 이미 확인했다 */
export function mockMemberApi(token: string): MemberApi {
  const member = () => {
    let sub: string | undefined;
    try {
      sub = decodeJwt(token).sub;
    } catch {
      sub = undefined;
    }
    const m = db.members.find((x) => x.id === sub);
    if (!m || m.active === false) throw new ApiError(401, 'unauthorized');
    return m;
  };
  const collab = (slug: string) => published().find((c) => c.slug === slug);
  return {
    async getMe() {
      await delay();
      const m = member();
      return {
        id: m.id,
        discordId: m.discordId,
        username: m.username,
        globalName: m.globalName,
        avatar: m.avatar,
        bookmarkCount: m.bookmarks.filter((b) => collab(b.slug)).length,
        followCount: (m.follows ?? []).length,
      };
    },
    async deleteMe() {
      await delay();
      const m = member();
      db.members = db.members.filter((x) => x !== m);
      for (const s of db.submissions) if (s.memberId === m.id) s.memberId = null;
    },
    async listBookmarks(locale, cursor) {
      await delay();
      const all = member().bookmarks.flatMap((b) => {
        const c = collab(b.slug);
        return c ? [toSummary(c, locale)] : [];
      });
      const offset = cursor ? Number(Buffer.from(cursor, 'base64url').toString()) || 0 : 0;
      const next = offset + BOOKMARK_PAGE < all.length ? Buffer.from(String(offset + BOOKMARK_PAGE)).toString('base64url') : null;
      return { items: all.slice(offset, offset + BOOKMARK_PAGE), total: all.length, nextCursor: next };
    },
    async isBookmarked(slug) {
      await delay();
      const m = member();
      if (!collab(slug)) throw new ApiError(404, 'not_found');
      return m.bookmarks.some((b) => b.slug === slug);
    },
    async setBookmark(slug, on) {
      await delay();
      const m = member();
      if (!on) {
        m.bookmarks = m.bookmarks.filter((b) => b.slug !== slug);
        return false;
      }
      if (!collab(slug)) throw new ApiError(404, 'not_found');
      if (!m.bookmarks.some((b) => b.slug === slug)) {
        if (m.bookmarks.length >= 500) throw new ApiError(409, 'bookmark_limit');
        m.bookmarks.unshift({ slug, at: now() });
      }
      return true;
    },
    async getState() {
      await delay();
      const m = member();
      const follows = m.follows ?? [];
      const slugsOf = (type: FollowType) => follows.filter((f) => f.type === type).flatMap((f) => entity(type, f.id)?.slug ?? []);
      return {
        bookmarks: m.bookmarks.filter((b) => collab(b.slug)).map((b) => b.slug),
        follows: { property: slugsOf('property'), company: slugsOf('company') },
      };
    },
    async listFollows(locale) {
      await delay();
      return (member().follows ?? []).flatMap((f) => {
        const e = entity(f.type, f.id);
        if (!e) return [];
        const kind = 'kind' in e ? termRef(e.kind, locale).label : null;
        const count = published().filter((c) => (f.type === 'property' ? c.parties.some((p) => p.propertyId === e.id) : c.companies.some((x) => x.companyId === e.id))).length;
        return [{ type: f.type, slug: e.slug, name: localize(e.name, locale).value, kind, collabCount: count, followedAt: f.at }];
      });
    },
    async setFollow(type, slug, on) {
      await delay();
      const m = member();
      const e = (type === 'property' ? db.properties : db.companies).find((x) => x.slug === slug);
      if (!e) throw new ApiError(404, 'not_found');
      m.follows ??= [];
      if (!on) {
        m.follows = m.follows.filter((f) => !(f.type === type && f.id === e.id));
        return false;
      }
      if (!m.follows.some((f) => f.type === type && f.id === e.id)) {
        if (m.follows.length >= 200) throw new ApiError(409, 'follow_limit');
        m.follows.unshift({ type, id: e.id, at: now() });
      }
      return true;
    },
    async listFeed(locale, cursor) {
      await delay();
      const follows = member().follows ?? [];
      const props = new Set(follows.filter((f) => f.type === 'property').map((f) => f.id));
      const comps = new Set(follows.filter((f) => f.type === 'company').map((f) => f.id));
      const all = published()
        .filter((c) => c.parties.some((p) => props.has(p.propertyId)) || c.companies.some((x) => comps.has(x.companyId)))
        .sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''))
        .map((c) => toSummary(c, locale));
      const offset = cursor ? Number(Buffer.from(cursor, 'base64url').toString()) || 0 : 0;
      const next = offset + BOOKMARK_PAGE < all.length ? Buffer.from(String(offset + BOOKMARK_PAGE)).toString('base64url') : null;
      return { items: all.slice(offset, offset + BOOKMARK_PAGE), total: all.length, nextCursor: next };
    },
  };
}

function entity(type: FollowType, id: string): DbProperty | DbCompany | undefined {
  return type === 'property' ? propertyById(id) : companyById(id);
}

/** 백엔드와 같은 순서: 날짜 내림차순, 같은 날이면 나중에 만든 것 먼저(목은 배열 뒤쪽이 나중) */
function changelogNewestFirst(): AdminChangelogEntry[] {
  return db.changelog
    .map((e, i) => ({ e, i }))
    .sort((a, b) => b.e.date.localeCompare(a.e.date) || b.i - a.i)
    .map(({ e }) => e);
}

function changelogEntry(id: string): AdminChangelogEntry {
  const e = db.changelog.find((x) => x.id === id);
  if (!e) throw new ApiError(404, 'not_found', 'changelog entry not found');
  return e;
}

function assertVersionFree(version: string, exceptId?: string) {
  if (db.changelog.some((x) => x.version === version && x.id !== exceptId)) {
    throw new ApiError(409, 'duplicate_key', 'version already exists', { version: 'already exists' });
  }
}

function toSubmission({ collabId, memberId, ipHash: _ipHash, ...s }: DbSubmission): Submission {
  const c = collabId ? db.collabs.find((x) => x.id === collabId) : undefined;
  const m = memberId ? db.members.find((x) => x.id === memberId) : undefined;
  return {
    ...s,
    category: s.category ?? null,
    path: s.path ?? null,
    collab: c ? { id: c.id, slug: c.slug, status: c.status, title: { ko: c.i18n.ko.title, en: c.i18n.en.title } } : null,
    member: m ? { id: m.id, name: m.globalName || m.username } : null,
  };
}

// ── 관리자 API ───────────────────────────────────────────────

const FOURTEEN_DAYS = 14 * 24 * 60 * 60 * 1000;

function findDuplicates(c: DbCollab): AdminCollab['duplicates'] {
  const urls = new Set(c.sources.map((s) => s.url));
  const ids = c.parties.map((p) => p.propertyId).sort().join('|');
  const start = c.period.start ? Date.parse(c.period.start) : null;
  return db.collabs.flatMap<AdminCollab['duplicates'][number]>((o) => {
    if (o.id === c.id || o.status === 'archived') return [];
    if (o.sources.some((s) => urls.has(s.url)))
      return [{ id: o.id, slug: o.slug, title: o.i18n.ko.title, reason: 'same_source' as const }];
    const oStart = o.period.start ? Date.parse(o.period.start) : null;
    const sameParties = ids && o.parties.map((p) => p.propertyId).sort().join('|') === ids;
    if (sameParties && start !== null && oStart !== null && Math.abs(start - oStart) <= FOURTEEN_DAYS)
      return [{ id: o.id, slug: o.slug, title: o.i18n.ko.title, reason: 'same_parties_near_date' as const }];
    return [];
  });
}

function toAdmin(c: DbCollab): AdminCollab {
  return {
    id: c.id,
    slug: c.slug,
    status: c.status,
    rev: c.rev,
    i18n: {
      ko: { ...c.i18n.ko },
      en: { ...c.i18n.en },
    },
    parties: c.parties.map((p) => ({ ...p, name: null })),
    companies: c.companies,
    category: c.category,
    regions: c.regions,
    platforms: c.platforms,
    collabTypes: c.collabTypes,
    period: c.period,
    sources: c.sources.map(({ url, title, publisher, type, isPrimary, accessedAt }) => ({
      url,
      title,
      publisher,
      type,
      isPrimary,
      accessedAt,
    })),
    origin: c.origin,
    unmapped: c.unmapped,
    unmappedOther: [],
    sourceStatus: c.sources.map((s) => ({ url: s.url, httpStatus: s.httpStatus ?? null })),
    cover: c.cover ?? null,
    venues: c.venues ?? [],
    videos: c.videos ?? [],
    contentTba: c.contentTba ?? false,
    duplicates: findDuplicates(c),
    followUp: followUpOf(c),
    bookmarkCount: savedCount(c.slug),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

/** 백엔드 규칙: 사유는 기간에서 계산, 기록이 없으면 만든 날부터 날짜 기준 일정으로 첫 확인 */
function followUpOf(c: DbCollab): FollowUpState {
  const reason = followUpReasonOf(c.status, c.period, undefined, c.contentTba);
  const f = c.followUp;
  return {
    reason,
    nextCheckAt: reason ? (f ? f.nextCheckAt : nextCheckAt(c, 0, new Date(c.createdAt))) : null,
    lastCheckedAt: f?.lastCheckedAt ?? null,
    unchanged: f?.unchanged ?? 0,
    escalated: Boolean(f?.escalatedAt),
    proposal: f?.proposal ?? null,
    applied: f?.applied ?? null,
  };
}

function toFollowUpItem(c: DbCollab): FollowUpItem {
  return {
    ...followUpOf(c),
    id: c.id,
    slug: c.slug,
    status: c.status,
    rev: c.rev,
    title: c.i18n.ko.title || c.slug,
    text: {
      ko: { title: c.i18n.ko.title, summary: c.i18n.ko.summary },
      en: { title: c.i18n.en.title, summary: c.i18n.en.summary },
    },
    period: c.period,
    contentTba: c.contentTba ?? false,
    sourceUrls: c.sources.map((s) => s.url),
  };
}

function requireCollab(id: string): DbCollab {
  const c = db.collabs.find((x) => x.id === id);
  if (!c) throw new ApiError(404, 'not_found');
  return c;
}

function validateTerms(input: CollabInput) {
  const map = termByKey();
  const fields: Record<string, string> = {};
  const check = (field: string, keys: (string | null)[], taxonomy: TaxonomyTerm['taxonomy']) => {
    const bad = keys.filter((k): k is string => Boolean(k) && map.get(k!)?.taxonomy !== taxonomy);
    if (bad.length) fields[field] = `통제 어휘에 없는 키: ${bad.join(', ')}`;
  };
  check('category', [input.category], 'category');
  check('regions', input.regions, 'region');
  check('platforms', input.platforms, 'platform');
  check('collabTypes', input.collabTypes, 'collab_type');
  if (Object.keys(fields).length) throw new ApiError(422, 'validation_failed', undefined, fields);
}

/** 발행 조건: 출처 1개 이상 + 필수 필드 + 매핑 미해결 없음 */
export function publishBlockers(c: Pick<DbCollab, 'sources' | 'i18n' | 'parties' | 'period' | 'unmapped'>) {
  const fields: Record<string, string> = {};
  if (c.sources.length === 0) fields.sources = '출처가 1개 이상 필요합니다';
  if (!c.i18n.ko.title.trim()) fields['i18n.ko.title'] = '한국어 제목이 필요합니다';
  if (!c.parties.some((p) => p.role === 'host')) fields.parties = '호스트 작품이 필요합니다';
  else if (!c.parties.some((p) => p.role === 'partner')) fields.parties = '파트너 작품이 필요합니다';
  if (c.unmapped.length) fields.unmapped = '분류 매핑 미해결 항목이 있습니다';
  return fields;
}

function now() {
  return new Date().toISOString();
}

function entityList(kind: EntityKind): (DbProperty | DbCompany)[] {
  return kind === 'property' ? db.properties : db.companies;
}

function toAdminEntity(kind: EntityKind, e: DbProperty | DbCompany): AdminEntity {
  const count = db.collabs.filter(
    (c) =>
      c.status === 'published' &&
      (kind === 'property' ? c.parties.some((p) => p.propertyId === e.id) : c.companies.some((x) => x.companyId === e.id)),
  ).length;
  return {
    id: e.id,
    kind,
    slug: e.slug,
    name: e.name,
    aliases: e.aliases,
    category: 'kind' in e ? e.kind : null,
    country: 'country' in e ? e.country : null,
    collabCount: count,
    followerCount: db.members.filter((m) => m.follows?.some((f) => f.type === kind && f.id === e.id)).length,
    ...('kind' in e ? { featuredOrder: e.featuredOrder ?? null, image: e.image ?? null } : {}),
  };
}

const savedCount = (slug: string) => db.members.filter((m) => m.bookmarks.some((b) => b.slug === slug)).length;

function toAdminMember(m: Store['members'][number]): AdminMember {
  return {
    id: m.id,
    discordId: m.discordId,
    username: m.username,
    globalName: m.globalName,
    avatar: m.avatar,
    active: m.active !== false,
    lastLoginAt: m.lastLoginAt ?? null,
    createdAt: m.createdAt ?? null,
    bookmarkCount: m.bookmarks.length,
    followCount: (m.follows ?? []).length,
  };
}

const MEMBER_PAGE = 50;
const DAY = 24 * 60 * 60 * 1000;

function matches(e: DbProperty | DbCompany, q: string): string | null | false {
  const needle = q.toLowerCase();
  if ([e.slug, e.name.ko, e.name.en, e.name.original ?? ''].some((v) => v.toLowerCase().includes(needle))) return null;
  const alias = e.aliases.find((a) => a.toLowerCase().includes(needle));
  return alias ?? false;
}

function assertEntityInput(kind: EntityKind, input: EntityInput, selfId?: string) {
  const fields: Record<string, string> = {};
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(input.slug)) fields.slug = 'slug는 소문자/숫자/하이픈만';
  if (entityList(kind).some((e) => e.slug === input.slug && e.id !== selfId)) fields.slug = '이미 있는 slug';
  if (!input.name.ko.trim()) fields['name.ko'] = '한국어 이름이 필요합니다';
  if (kind === 'property' && !termByKey().has(input.category ?? '')) fields.category = '분류를 선택하세요';
  if (Object.keys(fields).length) throw new ApiError(422, 'validation_failed', undefined, fields);
}

export const mockAdminApi: AdminApi = {
  async listQueue(filter: QueueFilter) {
    await delay();
    const counts = { review: 0, draft: 0, in_review: 0, published: 0, archived: 0 };
    for (const c of db.collabs) {
      counts[c.status]++;
      if (c.status === 'draft' || c.status === 'in_review') counts.review++;
    }
    const all = db.collabs
      .filter((c) =>
        filter.status === 'review' ? c.status === 'draft' || c.status === 'in_review' : c.status === filter.status,
      )
      .filter((c) => !filter.origin || c.origin.type === filter.origin)
      .filter((c) => filter.cover !== 'missing' || !c.cover)
      // 백엔드는 모든 검색어가 들어 있는 것만 찾는다
      .filter((c) => !filter.q || filter.q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => searchHaystack(c).includes(w)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    // 백엔드처럼 한 페이지씩 준다. 커서는 목 모드에서는 단순한 위치 값
    const offset = Number(filter.cursor ?? 0) || 0;
    const page = all.slice(offset, offset + QUEUE_PAGE_SIZE());
    const nextCursor = offset + QUEUE_PAGE_SIZE() < all.length ? String(offset + QUEUE_PAGE_SIZE()) : null;
    const items = page
      .map((c) => ({
        id: c.id,
        slug: c.slug,
        title: c.i18n.ko.title || c.slug,
        status: c.status,
        origin: c.origin.type,
        sourceCount: c.sources.length,
        duplicateCandidate: findDuplicates(c).length > 0,
        hasCover: Boolean(c.cover),
        followUpApplied: Boolean(c.followUp?.applied),
        bookmarkCount: savedCount(c.slug),
        updatedAt: c.updatedAt,
      }));
    return { items, counts, nextCursor };
  },

  async getCollab(id) {
    await delay();
    const c = db.collabs.find((x) => x.id === id);
    return c ? toAdmin(c) : null;
  },

  async createCollab(input) {
    await delay();
    validateTerms(input);
    if (db.collabs.some((c) => c.slug === input.slug)) throw new ApiError(409, 'slug_taken', undefined, { slug: '이미 있는 slug' });
    const c: DbCollab = {
      id: `k_${crypto.randomUUID().slice(0, 8)}`,
      status: 'draft',
      ...structuredClone(input),
      i18n: { ko: input.i18n.ko, en: input.i18n.en },
      sources: input.sources.map((s) => ({ ...s, lastCheckedAt: null, httpStatus: null, archiveUrl: null })),
      origin: { type: 'manual', runId: null, model: null, confidence: null },
      unmapped: [],
      rev: 1,
      createdAt: now(),
      updatedAt: now(),
      publishedAt: null,
    };
    db.collabs.push(c);
    return toAdmin(c);
  },

  async updateCollab(id, input, rev) {
    await delay();
    const c = requireCollab(id);
    if (c.rev !== rev) throw new ApiError(412, 'rev_conflict', '다른 사람이 먼저 수정했습니다. 새로고침 후 다시 시도하세요.');
    validateTerms(input);
    if (db.collabs.some((o) => o.slug === input.slug && o.id !== id))
      throw new ApiError(409, 'slug_taken', undefined, { slug: '이미 있는 slug' });
    const prevUrls = new Map(c.sources.map((s) => [s.url, s]));
    Object.assign(c, {
      slug: input.slug,
      i18n: { ko: input.i18n.ko, en: input.i18n.en },
      parties: input.parties,
      companies: input.companies,
      category: input.category,
      regions: input.regions,
      platforms: input.platforms,
      collabTypes: input.collabTypes,
      period: input.period,
      ...(input.cover === undefined ? {} : { cover: input.cover }),
      ...(input.venues === undefined ? {} : { venues: input.venues }),
      ...(input.videos === undefined ? {} : { videos: input.videos }),
      ...(input.contentTba === undefined ? {} : { contentTba: input.contentTba }),
      sources: input.sources.map((s) => ({
        lastCheckedAt: null,
        httpStatus: null,
        archiveUrl: null,
        ...prevUrls.get(s.url),
        ...s,
      })),
      // 원본 값은 보존하되, 해당 필드를 사람이 채우면 미해결 표시를 해제한다
      unmapped: c.unmapped.filter((u) => {
        const v = input[u.field as 'platforms' | 'regions' | 'collabTypes'];
        return !(Array.isArray(v) && v.length > 0);
      }),
      rev: c.rev + 1,
      updatedAt: now(),
    });
    return toAdmin(c);
  },

  async transition(id, action: Transition) {
    await delay();
    const c = requireCollab(id);
    const allowed: Record<Transition, DbCollab['status'][]> = {
      submit: ['draft'],
      publish: ['draft', 'in_review'],
      archive: ['draft', 'in_review', 'published'],
      reopen: ['in_review', 'archived'],
    };
    if (!allowed[action].includes(c.status)) throw new ApiError(409, 'invalid_transition', `${c.status} → ${action} 불가`);
    if (action === 'publish') {
      const fields = publishBlockers(c);
      if (Object.keys(fields).length) throw new ApiError(422, 'validation_failed', '발행 조건을 충족하지 않습니다', fields);
      c.status = 'published';
      c.publishedAt = now();
    } else {
      c.status = action === 'submit' ? 'in_review' : action === 'reopen' ? 'draft' : 'archived';
    }
    c.rev++;
    c.updatedAt = now();
    return toAdmin(c);
  },

  async match(name) {
    await delay();
    const q = name.trim();
    if (!q) return { properties: [], companies: [] };
    const pick = (kind: EntityKind) =>
      entityList(kind).flatMap((e) => {
        const m = matches(e, q);
        return m === false ? [] : [{ ...toAdminEntity(kind, e), matchedAlias: m }];
      });
    return { properties: pick('property').slice(0, 8), companies: pick('company').slice(0, 8) };
  },

  async listEntities(kind, q) {
    await delay();
    return entityList(kind)
      .filter((e) => !q || matches(e, q) !== false)
      .map((e) => toAdminEntity(kind, e));
  },

  async supportsFeatured() {
    return true;
  },

  async setFeaturedOrder(ids) {
    await delay();
    const missing = ids.filter((id) => !db.properties.some((p) => p.id === id));
    if (missing.length) throw new ApiError(400, 'invalid_property', `property not found: ${missing.join(', ')}`);
    const position = new Map(ids.map((id, i) => [id, i + 1]));
    for (const p of db.properties) p.featuredOrder = position.get(p.id) ?? null;
    return ids.map((id) => toAdminEntity('property', db.properties.find((p) => p.id === id)!));
  },

  async createEntity(kind, input) {
    await delay();
    assertEntityInput(kind, input);
    const id = `${kind === 'property' ? 'p' : 'c'}_${crypto.randomUUID().slice(0, 8)}`;
    if (kind === 'property') {
      const p: DbProperty = {
        id,
        slug: input.slug,
        kind: input.category!,
        name: input.name,
        aliases: input.aliases,
        parentId: null,
        officialUrl: null,
        featuredOrder: input.featuredOrder ?? null,
        image: input.image ?? null,
      };
      db.properties.push(p);
      return toAdminEntity(kind, p);
    }
    const c: DbCompany = { id, slug: input.slug, name: input.name, aliases: input.aliases, country: input.country };
    db.companies.push(c);
    return toAdminEntity(kind, c);
  },

  async updateEntity(kind, id, input) {
    await delay();
    const e = entityList(kind).find((x) => x.id === id);
    if (!e) throw new ApiError(404, 'not_found');
    assertEntityInput(kind, input, id);
    Object.assign(e, { slug: input.slug, name: input.name, aliases: input.aliases });
    if ('kind' in e && input.category) e.kind = input.category;
    if ('kind' in e && input.featuredOrder !== undefined) e.featuredOrder = input.featuredOrder;
    if ('kind' in e && input.image !== undefined) e.image = input.image;
    if ('country' in e) e.country = input.country;
    return toAdminEntity(kind, e);
  },

  async mergeEntities(kind, sourceId, targetId) {
    await delay();
    if (sourceId === targetId) throw new ApiError(422, 'validation_failed', '같은 항목끼리는 병합할 수 없습니다');
    const list = entityList(kind);
    const source = list.find((x) => x.id === sourceId);
    const target = list.find((x) => x.id === targetId);
    if (!source || !target) throw new ApiError(404, 'not_found');
    // 원본 이름·별칭은 대상의 별칭으로 흡수 (이후 중복 감지·검색에 사용)
    const absorbed = [source.name.ko, source.name.en, source.name.original ?? '', ...source.aliases].filter(Boolean);
    target.aliases = [...new Set([...target.aliases, ...absorbed])].filter(
      (a) => a !== target.name.ko && a !== target.name.en,
    );
    for (const c of db.collabs) {
      if (kind === 'property') c.parties.forEach((p) => p.propertyId === sourceId && (p.propertyId = targetId));
      else c.companies.forEach((x) => x.companyId === sourceId && (x.companyId = targetId));
    }
    list.splice(list.indexOf(source), 1);
    return toAdminEntity(kind, target);
  },

  async getMemberStats() {
    await delay();
    const t = Date.now();
    const created = (m: Store['members'][number]) => (m.createdAt ? Date.parse(m.createdAt) : t);
    const since = (days: number) => t - days * DAY;
    const today = new Date(new Date(t).toISOString().slice(0, 10));
    const monday = today.getTime() - ((today.getUTCDay() + 6) % 7) * DAY;
    const weekly = Array.from({ length: 12 }, (_, i) => {
      const start = monday - (11 - i) * 7 * DAY;
      return { week: new Date(start).toISOString().slice(0, 10), signups: db.members.filter((m) => created(m) >= start && created(m) < start + 7 * DAY).length };
    });
    const savedBy = new Map<string, number>();
    db.members.forEach((m) => m.bookmarks.forEach((b) => savedBy.set(b.slug, (savedBy.get(b.slug) ?? 0) + 1)));
    const followedBy = new Map<string, { type: FollowType; id: string; n: number }>();
    db.members.forEach((m) =>
      (m.follows ?? []).forEach((f) => {
        const k = `${f.type}:${f.id}`;
        followedBy.set(k, { type: f.type, id: f.id, n: (followedBy.get(k)?.n ?? 0) + 1 });
      }),
    );
    const disabled = db.members.filter((m) => m.active === false).length;
    return {
      members: {
        total: db.members.length,
        active: db.members.length - disabled,
        disabled,
        new7d: db.members.filter((m) => created(m) >= since(7)).length,
        new30d: db.members.filter((m) => created(m) >= since(30)).length,
        active30d: db.members.filter((m) => m.lastLoginAt && Date.parse(m.lastLoginAt) >= since(30)).length,
      },
      weekly,
      bookmarks: [...savedBy.values()].reduce((a, b) => a + b, 0),
      follows: [...followedBy.values()].reduce((a, b) => a + b.n, 0),
      topSaved: [...savedBy]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .flatMap(([slug, count]) => {
          const c = db.collabs.find((x) => x.slug === slug);
          return c ? [{ id: c.id, slug, title: c.i18n.ko.title, status: c.status, count }] : [];
        }),
      topFollowed: [...followedBy.values()]
        .sort((a, b) => b.n - a.n)
        .slice(0, 10)
        .flatMap((f) => {
          const e = entity(f.type, f.id);
          return e ? [{ type: f.type, id: e.id, slug: e.slug, name: e.name.ko, count: f.n }] : [];
        }),
    };
  },

  async listMembers({ q, status = 'all', cursor }): Promise<MemberList> {
    await delay();
    const needle = q?.trim().toLowerCase();
    const all = [...db.members]
      .filter((m) => status === 'all' || (status === 'active') === (m.active !== false))
      .filter((m) => !needle || m.discordId === needle || m.username.toLowerCase().includes(needle) || (m.globalName ?? '').toLowerCase().includes(needle))
      .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
    const offset = cursor ? Number(Buffer.from(cursor, 'base64url').toString()) || 0 : 0;
    const next = offset + MEMBER_PAGE < all.length ? Buffer.from(String(offset + MEMBER_PAGE)).toString('base64url') : null;
    return { items: all.slice(offset, offset + MEMBER_PAGE).map(toAdminMember), total: all.length, nextCursor: next };
  },

  async setMemberActive(id, active) {
    await delay();
    const m = db.members.find((x) => x.id === id);
    if (!m) throw new ApiError(404, 'not_found');
    m.active = active;
    return toAdminMember(m);
  },

  async deleteMember(id) {
    await delay();
    if (!db.members.some((x) => x.id === id)) throw new ApiError(404, 'not_found');
    db.members = db.members.filter((x) => x.id !== id);
    for (const s of db.submissions) if (s.memberId === id) s.memberId = null;
  },

  async createTerm(input: TermInput) {
    await delay();
    const map = termByKey();
    const fields: Record<string, string> = {};
    if (!input.key.startsWith(`${input.taxonomy}.`)) fields.key = `키는 ${input.taxonomy}. 으로 시작해야 합니다`;
    if (!/^[a-z_]+(\.[a-z0-9_]+)+$/.test(input.key)) fields.key = '소문자/숫자/밑줄과 점만 사용';
    if (map.has(input.key)) fields.key = '이미 있는 키';
    const parent = input.parent ? map.get(input.parent) : null;
    if (input.parent && (!parent || parent.taxonomy !== input.taxonomy)) fields.parent = '같은 분류의 키를 고르세요';
    if (!input.label.ko.trim() || !input.label.en.trim()) fields.label = 'ko/en 라벨이 모두 필요합니다';
    if (Object.keys(fields).length) throw new ApiError(422, 'validation_failed', undefined, fields);
    const term: TaxonomyTerm = {
      ...input,
      ancestors: parent ? [...parent.ancestors, parent.key] : [],
      order: db.terms.filter((t) => t.taxonomy === input.taxonomy).length,
      deprecated: false,
    };
    db.terms.push(term);
    return term;
  },

  // 원본을 내려받지 않고 주소를 그대로 쓴다(목 모드). 키만 채워 복사된 것으로 표시한다
  async mirrorCover(id) {
    await delay();
    const c = requireCollab(id);
    if (!c.cover?.originalUrl || c.cover.storageKey) return { result: 'skipped' as const, collab: toAdmin(c) };
    c.cover = { ...c.cover, storageKey: `collabs/${c.slug}/cover-${Date.now().toString(36)}`, mirrorError: null };
    return { result: 'mirrored' as const, collab: toAdmin(c) };
  },

  async listFollowUps(view, limit = 50) {
    await delay();
    const items = db.collabs
      .filter((c) => c.status !== 'archived')
      .map(toFollowUpItem)
      .filter((f) =>
        view === 'proposals'
          ? f.proposal
          : view === 'applied'
            ? f.applied
            : view === 'escalated'
              ? f.reason && f.escalated
              : f.reason,
      );
    if (view === 'applied') return items.sort((a, b) => b.applied!.at.localeCompare(a.applied!.at)).slice(0, limit);
    const key = (f: FollowUpItem) => (view === 'proposals' ? f.proposal!.at : view === 'escalated' ? (f.lastCheckedAt ?? '') : (f.nextCheckAt ?? ''));
    return items.sort((a, b) => key(a).localeCompare(key(b))).slice(0, limit);
  },

  // 반영: 제안의 기간·제목·요약을 덮어쓰고 출처를 뒤에 붙인다(백엔드처럼 rev 확인 + 증가)
  async resolveFollowUp(id, action, rev) {
    await delay();
    const c = requireCollab(id);
    if (action === 'acknowledge') {
      if (!c.followUp?.applied) throw new ApiError(404, 'not_found', '확인할 자동 반영 변경이 없습니다');
      c.followUp = { ...c.followUp, applied: null };
      return toAdmin(c);
    }
    const proposal = c.followUp?.proposal;
    if (!proposal) throw new ApiError(404, 'not_found', '처리할 재확인 제안이 없습니다');
    if (action === 'apply') {
      if (rev === undefined) throw new ApiError(428, 'precondition_required', 'rev가 필요합니다');
      if (c.rev !== rev) throw new ApiError(412, 'rev_conflict', '다른 사람이 먼저 수정했습니다. 새로고침 후 다시 시도하세요.');
      if (proposal.period) c.period = proposal.period;
      if (proposal.i18n) {
        c.i18n = { ko: { ...c.i18n.ko, ...proposal.i18n.ko }, en: { ...c.i18n.en, ...proposal.i18n.en } };
      }
      if (proposal.contentTba !== null) c.contentTba = proposal.contentTba;
      const known = new Set(c.sources.map((s) => s.url));
      for (const s of proposal.sources.filter((x) => !known.has(x.url))) {
        c.sources.push({ url: s.url, title: s.title ?? '', publisher: s.publisher ?? '', type: 'press', isPrimary: false, accessedAt: now().slice(0, 10), lastCheckedAt: null, httpStatus: null, archiveUrl: null });
      }
      c.rev++;
      c.updatedAt = now();
      c.followUp = { ...c.followUp, nextCheckAt: nextCheckAt(c, 0), lastCheckedAt: now(), unchanged: 0, escalatedAt: null, proposal: null };
    } else {
      c.followUp = { ...c.followUp!, proposal: null, nextCheckAt: nextCheckAt(c, c.followUp!.unchanged) };
    }
    return toAdmin(c);
  },

  async listSubmissions({ status, kind, category }) {
    await delay();
    const items = db.submissions
      .filter((x) => x.status === status && (!kind || x.kind === kind) && (!category || x.category === category))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 100)
      .map(toSubmission);
    const open = (k: Submission['kind']) => db.submissions.filter((x) => x.status === 'new' && x.kind === k).length;
    return { items, counts: { tip: open('tip'), correction: open('correction'), feedback: open('feedback') } };
  },

  async updateSubmission(id, status) {
    await delay();
    const s = db.submissions.find((x) => x.id === id);
    if (!s) throw new ApiError(404, 'not_found', 'submission not found');
    s.status = status;
    return toSubmission(s);
  },

  async listChangelog() {
    await delay();
    return changelogNewestFirst();
  },

  async createChangelog(input) {
    await delay();
    assertVersionFree(input.version);
    const entry: AdminChangelogEntry = { ...structuredClone(input), id: `chg_${Date.now().toString(36)}${db.changelog.length}`, updatedAt: now() };
    db.changelog.push(entry);
    return entry;
  },

  async updateChangelog(id, input) {
    await delay();
    const entry = changelogEntry(id);
    assertVersionFree(input.version, id);
    Object.assign(entry, structuredClone(input), { updatedAt: now() });
    return entry;
  },

  async deleteChangelog(id) {
    await delay();
    changelogEntry(id);
    db.changelog = db.changelog.filter((x) => x.id !== id);
  },

  // 저장소 대신 data: 주소로 메모리에 둔다(서버를 재시작하면 사라진다). 크기는 브라우저가 잰 값을 믿는다
  async uploadMedia(file, size) {
    await delay();
    const bytes = Buffer.from(await file.arrayBuffer());
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
    return {
      storageKey: `covers/${hash}.webp`,
      url: `data:${file.type || 'image/webp'};base64,${bytes.toString('base64')}`,
      width: size.width,
      height: size.height,
    };
  },
};
