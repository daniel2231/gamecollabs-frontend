'use client';

import { ChevronLeftIcon, ChevronRightIcon } from '@radix-ui/react-icons';
import { IconButton, Link as RadixLink, Text } from '@radix-ui/themes';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { loadYouTubeApi, YT_ENDED } from '@/lib/youtube-player';
import { youtubeEmbedUrl, youtubeThumbnailUrl, youtubeWatchUrl } from '@/lib/youtube';

export type GallerySlide =
  | { kind: 'video'; youtubeId: string; title: string }
  | {
      kind: 'image';
      /** 서버에서 그린 이미지(CoverImage). 미디어 서버 사본 선택은 서버 환경값이 필요해서 여기서 그리지 않는다 */
      image: ReactNode;
      thumbnail: string;
      alt: string;
      caption?: ReactNode;
    };

type Labels = {
  /** 갤러리 전체 이름(스크린리더) */
  gallery: string;
  previous: string;
  next: string;
  /** 썸네일 버튼 이름. `{n}` 자리에 순서(1부터)가 들어간다 */
  show: string;
  playVideo: string;
  watchOnYoutube: string;
};

/**
 * 스팀 상점 페이지 같은 미디어 갤러리: 큰 화면 하나와 아래 썸네일 줄.
 * 첫 장은 영상의 미리보기 이미지와 재생 단추다. 자동 재생은 하지 않는다: 누르기 전에는 유튜브를 전혀 불러오지 않아
 * 개인정보 처리방침(재생을 눌러야 유튜브 플레이어가 열림)과 맞는다. 누른 영상이 끝나면 다음 장(다음 영상이나 커버 이미지)으로 넘어간다
 */
export function MediaGallery({ slides, labels }: { slides: GallerySlide[]; labels: Labels }) {
  const [index, setIndex] = useState(0);
  // 사람이 재생을 누른 영상
  const [played, setPlayed] = useState<string | null>(null);

  const current = slides[index]!;
  const go = (i: number) => {
    setPlayed(null);
    setIndex((i + slides.length) % slides.length);
  };
  // 영상이 끝나면 다음 장으로. 마지막 장이면 그 자리에 둔다
  const advance = () => {
    if (index + 1 < slides.length) go(index + 1);
  };

  return (
    <section className="ct-gallery" aria-roledescription="carousel" aria-label={labels.gallery}>
      <div className="ct-video ct-gallery-stage">
        {slides.map((s, i) => {
          const active = i === index;
          if (s.kind === 'image') {
            return (
              <div key={`image-${i}`} className="ct-gallery-image" hidden={!active} aria-hidden={!active || undefined}>
                {s.image}
              </div>
            );
          }
          if (!active) return null;
          return played === s.youtubeId ? (
            <VideoPlayer key={s.youtubeId} slide={s} onEnded={slides.length > 1 ? advance : undefined} />
          ) : (
            <button
              key={s.youtubeId}
              type="button"
              className="ct-video-facade"
              onClick={() => setPlayed(s.youtubeId)}
              aria-label={`${labels.playVideo}: ${s.title}`}
            >
              <img src={youtubeThumbnailUrl(s.youtubeId)} alt="" decoding="async" width={480} height={360} fetchPriority={i === 0 ? 'high' : undefined} />
              <span className="ct-video-play" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor">
                  <path d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11.14-6.86a1 1 0 0 0 0-1.72L9.5 4.28A1 1 0 0 0 8 5.14Z" />
                </svg>
              </span>
            </button>
          );
        })}
        {slides.length > 1 && (
          <>
            <IconButton className="ct-gallery-arrow" data-side="left" size="2" variant="solid" color="gray" highContrast aria-label={labels.previous} onClick={() => go(index - 1)}>
              <ChevronLeftIcon />
            </IconButton>
            <IconButton className="ct-gallery-arrow" data-side="right" size="2" variant="solid" color="gray" highContrast aria-label={labels.next} onClick={() => go(index + 1)}>
              <ChevronRightIcon />
            </IconButton>
          </>
        )}
      </div>

      <div className="ct-gallery-caption">
        {current.kind === 'video' ? (
          <>
            <Text size="2" weight="medium">
              {current.title}
            </Text>
            <RadixLink href={youtubeWatchUrl(current.youtubeId)} target="_blank" rel="noopener noreferrer" size="1" color="gray">
              {labels.watchOnYoutube} ↗
            </RadixLink>
          </>
        ) : (
          (current.caption ?? null)
        )}
      </div>

      {slides.length > 1 && (
        <ol className="ct-gallery-thumbs">
          {slides.map((s, i) => (
            <li key={s.kind === 'video' ? s.youtubeId : `image-${i}`}>
              <button type="button" onClick={() => go(i)} aria-current={i === index || undefined} aria-label={labels.show.replace('{n}', String(i + 1))}>
                <img src={s.kind === 'video' ? youtubeThumbnailUrl(s.youtubeId) : s.thumbnail} alt="" loading="lazy" decoding="async" />
                {s.kind === 'video' && (
                  <span className="ct-gallery-thumb-play" aria-hidden="true">
                    ▶
                  </span>
                )}
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** 누른 뒤에만 만든다. 다음 장이 있으면 IFrame API를 붙여 끝을 듣는다 */
function VideoPlayer({ slide, onEnded }: { slide: Extract<GallerySlide, { kind: 'video' }>; onEnded?: () => void }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const ended = useRef(onEnded);
  ended.current = onEnded;
  // origin은 브라우저에서만 안다. 끝을 들을 필요가 없으면 API를 붙이지 않는다
  const [origin, setOrigin] = useState<string | null>(null);
  useEffect(() => setOrigin(window.location.origin), []);

  useEffect(() => {
    const el = ref.current;
    if (!el || !origin || !onEnded) return;
    let cancelled = false;
    void loadYouTubeApi().then((YT) => {
      if (!YT || cancelled) return;
      new YT.Player(el, { events: { onStateChange: (e) => !cancelled && e.data === YT_ENDED && ended.current?.() } });
    });
    // player.destroy()는 iframe을 DOM에서 직접 지워 React와 부딪힌다. iframe은 React가 지우게 두고 듣기만 끊는다
    return () => {
      cancelled = true;
    };
  }, [origin, Boolean(onEnded)]);

  if (!origin) return null;
  return (
    <iframe
      ref={ref}
      src={youtubeEmbedUrl(slide.youtubeId, { origin: onEnded ? origin : undefined })}
      title={slide.title}
      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
      referrerPolicy="strict-origin-when-cross-origin"
      allowFullScreen
    />
  );
}
