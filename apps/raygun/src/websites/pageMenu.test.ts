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
  const rightClick = (item: Element, shiftKey = false, pointerType = 'mouse') => {
    const event = new MouseEvent('contextmenu', {
      bubbles: true,
      button: 2,
      cancelable: true,
      clientX: 8,
      clientY: 8,
      shiftKey,
    });
    Object.defineProperty(event, 'pointerType', { value: pointerType });
    item.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const capture = vi.fn();
  let video: HTMLVideoElement;
  let frame: string;
  const setMenu = (enabled: boolean, target = frame) =>
    port.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'videoMenuState', frame: target, enabled },
      }),
    );

  beforeAll(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.stubGlobal('chrome', { webview: port });
    vi.stubGlobal('MediaRecorder', { isTypeSupported: () => true });
    Object.assign(document, { elementsFromPoint: () => [video], getAnimations: () => [] });
    new Function(bridge + '\n' + images + '\n' + sources + '\n' + player + '\n' + finder)();
    frame = last('videoMenuReady')!.frame;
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
    setMenu(true);
  });

  afterAll(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('leaves desktop holds, double-clicks, links, and Shift + right-click to the page', () => {
    for (const type of [
      'pointerdown',
      'mousedown',
      'mouseup',
      'click',
      'dblclick',
      'contextmenu',
    ]) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 });
      video.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      if (type === 'mousedown') vi.advanceTimersByTime(1200);
    }
    expect(rightClick(video, false, 'touch')).toBe(false);
    expect(rightClick(video, true)).toBe(false);
    const link = document.createElement('a');
    link.href = 'https://example.org';
    const caption = document.createElement('span');
    link.append(caption);
    document.body.append(link);
    expect(rightClick(caption)).toBe(false);
    expect(last('videoMenu')).toBeUndefined();
    expect(capture).not.toHaveBeenCalled();
  });

  it('can disable the right-click shortcut without losing the media list or GIF menu', () => {
    setMenu(false);
    expect(rightClick(video)).toBe(false);
    expect(last('videoMenu')).toBeUndefined();
    video.dispatchEvent(new Event('playing'));
    vi.advanceTimersByTime(1500);
    expect(last('videos')).toBeDefined();
    const pic = document.createElement('img');
    pic.src = 'https://cdn.example.org/a.gif';
    Object.defineProperties(pic, { naturalWidth: { value: 100 }, naturalHeight: { value: 100 } });
    document.body.append(pic);
    expect(rightClick(pic)).toBe(true);
    expect(last('imageMenu')?.video).toMatchObject({ imageType: 'image/gif', image: true });
    expect(capture).not.toHaveBeenCalled();
  });

  it('applies live menu changes only to this frame without interrupting playback', () => {
    const pause = vi.spyOn(video, 'pause');
    Object.defineProperty(video, 'paused', { value: false });
    video.currentTime = 3;
    setMenu(false);
    setMenu(true, 'other-frame');
    expect(rightClick(video)).toBe(false);
    expect(last('videoMenu')).toBeUndefined();
    window.dispatchEvent(new Event('pageshow'));
    expect(last('videoMenuReady')?.frame).toBe(frame);
    setMenu(true);
    expect(rightClick(video)).toBe(true);
    expect(last('videoMenu')?.frame).toBe(frame);
    expect(video.currentTime).toBe(3);
    expect(pause).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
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
