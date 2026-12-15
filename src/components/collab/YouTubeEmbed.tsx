'use client';

import { useState } from 'react';
import { youtubeEmbedUrl, youtubeThumbnailUrl } from '@/lib/youtube';

/**
 * 유튜브 영상 한 편. 처음에는 미리보기 이미지와 재생 단추만 두고, 누른 뒤에야 플레이어(youtube-nocookie.com)를 불러온다.
 * 플레이어 스크립트(수백 KB)를 페이지마다 받지 않고, 보지 않는 사람에게 유튜브 쿠키를 남기지 않으려는 것이다
 */
export function YouTubeEmbed({ id, title, playLabel }: { id: string; title: string; playLabel: string }) {
  const [playing, setPlaying] = useState(false);
  return (
    <div className="ct-video">
      {playing ? (
        <iframe
          src={youtubeEmbedUrl(id)}
          title={title}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          referrerPolicy="strict-origin-when-cross-origin"
          allowFullScreen
        />
      ) : (
        <button type="button" className="ct-video-facade" onClick={() => setPlaying(true)} aria-label={`${playLabel}: ${title}`}>
          <img src={youtubeThumbnailUrl(id)} alt="" loading="lazy" decoding="async" width={480} height={360} />
          <span className="ct-video-play" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor">
              <path d="M8 5.14v13.72a1 1 0 0 0 1.5.86l11.14-6.86a1 1 0 0 0 0-1.72L9.5 4.28A1 1 0 0 0 8 5.14Z" />
            </svg>
          </span>
        </button>
      )}
    </div>
  );
}
