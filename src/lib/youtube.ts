/**
 * 유튜브 영상 주소 다루기. 백엔드 `youtubeIdOf`(packages/schema)와 같은 규칙이다.
 * 관리자는 링크를 붙여 넣고, 저장·응답에는 11자리 영상 ID만 오간다.
 */

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set(['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'youtu.be']);

export function isYoutubeId(value: string): boolean {
  return YOUTUBE_ID.test(value);
}

/** `watch?v=`, `youtu.be/`, `embed/`, `shorts/`, `live/`, `v/` 링크(nocookie 포함)나 ID 자체에서 영상 ID를 꺼낸다. 아니면 null */
export function youtubeIdOf(input: string): string | null {
  const value = input.trim();
  if (YOUTUBE_ID.test(value)) return value;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (!YOUTUBE_HOSTS.has(host)) return null;
  const segments = url.pathname.split('/').filter(Boolean);
  const id =
    host === 'youtu.be'
      ? segments[0]
      : segments[0] === 'watch'
        ? url.searchParams.get('v')
        : ['embed', 'shorts', 'live', 'v'].includes(segments[0] ?? '')
          ? segments[1]
          : null;
  return id && YOUTUBE_ID.test(id) ? id : null;
}

/** 유튜브에서 보기(새 탭, 마크다운 사본) */
export const youtubeWatchUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;

/**
 * 페이지에 넣는 플레이어(개인정보 보호 모드, youtube-nocookie.com). 재생을 누른 뒤에만 만들므로 바로 재생하고,
 * 끝난 뒤 추천은 같은 채널 영상으로 한정한다(rel=0)
 */
export function youtubeEmbedUrl(id: string, { origin }: { origin?: string } = {}) {
  const params = new URLSearchParams({ autoplay: '1', rel: '0', playsinline: '1' });
  // 재생 끝을 알려면 IFrame API(enablejsapi, origin)가 필요하다
  if (origin) {
    params.set('enablejsapi', '1');
    params.set('origin', origin);
  }
  return `https://www.youtube-nocookie.com/embed/${id}?${params}`;
}

/** 재생 전 미리보기 이미지(480×360, 모든 영상에 있다) */
export const youtubeThumbnailUrl = (id: string) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
