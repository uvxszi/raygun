import bridge from '../../../../crates/raygun-app-media/src/websites/page_bridge.js?raw';
import images from '../../../../crates/raygun-app-media/src/websites/page_images.js?raw';
import player from '../../../../crates/raygun-app-media/src/websites/page_player.js?raw';
import sources from '../../../../crates/raygun-app-media/src/websites/page_sources.js?raw';
import finder from '../../../../crates/raygun-app-media/src/websites/page_videos.js?raw';

type Message = {
  type: string;
  frame: string;
  kind?: string;
  reason?: string;
  video?: { title: string; id: number; version: number; record: string };
};

describe('site window media menu', () => {
  const posted: Message[] = [];
  const last = (type: string) => posted.filter((message) => message.type === type).at(-1);
  const port = Object.assign(new EventTarget(), {
    postMessage(text: string) {
      posted.push((JSON.parse(text) as { raygunBridge: Message }).raygunBridge);
    },
  });
  const rightClick = (item: Element, shiftKey = false) => {
    const event = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 8,
      clientY: 8,
      shiftKey,
    });
    item.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const capture = vi.fn();
  let video: HTMLVideoElement;

  beforeAll(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.stubGlobal('chrome', { webview: port });
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    Object.assign(document, { elementsFromPoint: () => [video], getAnimations: () => [] });
    new Function(bridge + '\n' + images + '\n' + sources + '\n' + player + '\n' + finder)();
  });

  beforeEach(() => {
    document.body.innerHTML = '<video title="Clip" src="blob:https://example.org/1"></video>';
    video = document.querySelector('video')!;
    Object.defineProperties(video, {
      readyState: { value: 2 },
      videoWidth: { value: 1080 },
      videoHeight: { value: 1920 },
      captureStream: { value: capture },
      duration: { value: 5 },
    });
    video.getBoundingClientRect = () => new DOMRect(0, 0, 300, 600);
    posted.length = 0;
    capture.mockClear();
  });

  afterAll(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('offers the clicked image above a video and preserves Shift + right-click', () => {
    const pic = document.createElement('img');
    pic.alt = 'Animation';
    pic.src = 'https://cdn.example.org/a.gif';
    Object.defineProperties(pic, { naturalWidth: { value: 100 }, naturalHeight: { value: 100 } });
    document.body.append(pic);
    expect(rightClick(pic, true)).toBe(false);
    expect(last('imageMenu')).toBeUndefined();
    expect(rightClick(pic)).toBe(true);
    expect(last('imageMenu')?.video).toMatchObject({
      title: 'Animation',
      imageType: 'image/gif',
      image: true,
    });
    expect(last('videoMenu')).toBeUndefined();
  });

  it('offers a player without a URL and rejects stale choices before it can capture', () => {
    expect(rightClick(video)).toBe(true);
    const offered = last('videoMenu')!;
    expect(offered.video).toMatchObject({ record: 'mp4', sources: [], streams: [] });
    expect(capture).not.toHaveBeenCalled();
    video.src = 'blob:https://example.org/2';
    port.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'playerCommand',
          frame: offered.frame,
          token: 'local-transfer',
          action: 'begin',
          mode: 'here',
          id: offered.video?.id,
          version: offered.video?.version,
        },
      }),
    );
    expect(last('playerFile')).toMatchObject({ kind: 'error', reason: 'changed' });
    expect(capture).not.toHaveBeenCalled();
  });

  it('excludes repeated buffering gaps and releases the capture when discarded', () => {
    const events: string[] = [];
    const picture = { stop: vi.fn() };
    capture.mockReturnValueOnce({
      getVideoTracks: () => [picture],
      getAudioTracks: () => [],
      getTracks: () => [picture],
    });
    vi.stubGlobal(
      'MediaRecorder',
      class {
        state = 'inactive';
        start() {
          this.state = 'recording';
          events.push('start');
        }
        pause() {
          this.state = 'paused';
          events.push('pause');
        }
        resume() {
          this.state = 'recording';
          events.push('resume');
        }
        stop() {
          this.state = 'inactive';
          events.push('stop');
        }
      },
    );
    Object.defineProperty(video, 'paused', { value: false });
    video.loop = true;
    expect(rightClick(video)).toBe(true);
    const offered = last('videoMenu')!;
    const tell = (action: string) =>
      port.dispatchEvent(
        new MessageEvent('message', {
          data: {
            type: 'playerCommand',
            frame: offered.frame,
            token: 'buffer-test',
            action,
            mode: 'here',
            id: offered.video?.id,
            version: offered.video?.version,
          },
        }),
      );
    tell('begin');
    expect(video.loop).toBe(false);
    for (let i = 0; i < 2; i++) {
      video.dispatchEvent(new Event('waiting'));
      video.dispatchEvent(new Event('waiting'));
      video.dispatchEvent(new Event('timeupdate'));
      video.dispatchEvent(new Event('playing'));
    }
    tell('cancel');
    video.dispatchEvent(new Event('playing'));
    expect(events).toEqual(['start', 'pause', 'resume', 'pause', 'resume', 'stop']);
    expect(picture.stop).toHaveBeenCalledOnce();
    expect(video.loop).toBe(true);
    expect(last('playerFile')).toMatchObject({ kind: 'error', reason: 'cancel' });
  });

  it('keeps the site menu for a protected player and a camera stream', () => {
    Object.defineProperty(video, 'srcObject', { value: {}, configurable: true });
    expect(rightClick(video)).toBe(false);
    Object.defineProperty(video, 'srcObject', { value: null });
    video.dispatchEvent(new Event('encrypted'));
    expect(rightClick(video)).toBe(false);
    expect(last('videoMenu')).toBeUndefined();
    expect(capture).not.toHaveBeenCalled();
  });
});
