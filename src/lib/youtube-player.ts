/**
 * YouTube IFrame Player API를 한 번만 불러온다. 우리가 만든 iframe(youtube-nocookie.com, enablejsapi=1)에
 * 붙여 재생 상태(끝남)만 듣는다. 스크립트를 못 받으면(차단 등) null: 영상은 그대로 재생되고 다음으로 넘어가지만 않는다
 */

export type YtPlayer = object;
type YtNamespace = {
  Player: new (el: HTMLIFrameElement, opts: { events: { onStateChange?: (e: { data: number }) => void } }) => YtPlayer;
};
type YtWindow = Window & { YT?: YtNamespace; onYouTubeIframeAPIReady?: () => void };

/** onStateChange의 data: 재생이 끝남 */
export const YT_ENDED = 0;

let loading: Promise<YtNamespace | null> | null = null;

export function loadYouTubeApi(): Promise<YtNamespace | null> {
  const w = window as YtWindow;
  if (w.YT?.Player) return Promise.resolve(w.YT);
  loading ??= new Promise((resolve) => {
    const previous = w.onYouTubeIframeAPIReady;
    w.onYouTubeIframeAPIReady = () => {
      previous?.();
      resolve(w.YT ?? null);
    };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = () => {
      loading = null;
      resolve(null);
    };
    document.head.append(script);
  });
  return loading;
}
