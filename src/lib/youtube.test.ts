import { describe, expect, it } from 'vitest';
import { isYoutubeId, youtubeEmbedUrl, youtubeIdOf, youtubeThumbnailUrl, youtubeWatchUrl } from './youtube';

const ID = 'dQw4w9WgXcQ';

describe('youtubeIdOf', () => {
  it.each([
    ID,
    `https://www.youtube.com/watch?v=${ID}`,
    `https://m.youtube.com/watch?feature=share&v=${ID}&t=10s`,
    `youtube.com/watch?v=${ID}`,
    `  https://youtu.be/${ID}?si=abc  `,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}?start=5`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/live/${ID}`,
  ])('reads %s', (link) => {
    expect(youtubeIdOf(link)).toBe(ID);
  });

  it.each(['', 'not a video', 'https://vimeo.com/123456789', `https://evil.example/watch?v=${ID}`, 'https://www.youtube.com/@channel', 'https://youtu.be/short'])(
    'refuses %s',
    (bad) => {
      expect(youtubeIdOf(bad)).toBeNull();
    },
  );
});

describe('youtube urls', () => {
  it('builds privacy-mode embed, watch and thumbnail urls', () => {
    expect(isYoutubeId(ID)).toBe(true);
    expect(isYoutubeId('../x')).toBe(false);
    expect(youtubeEmbedUrl(ID)).toBe(`https://www.youtube-nocookie.com/embed/${ID}?autoplay=1&rel=0&playsinline=1`);
    expect(youtubeEmbedUrl(ID, { origin: 'https://x.test' })).toBe(
      `https://www.youtube-nocookie.com/embed/${ID}?autoplay=1&rel=0&playsinline=1&enablejsapi=1&origin=https%3A%2F%2Fx.test`,
    );
    expect(youtubeWatchUrl(ID)).toBe(`https://www.youtube.com/watch?v=${ID}`);
    expect(youtubeThumbnailUrl(ID)).toBe(`https://i.ytimg.com/vi/${ID}/hqdefault.jpg`);
  });
});
