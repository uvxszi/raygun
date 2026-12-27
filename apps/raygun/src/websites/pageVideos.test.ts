import bridge from '../../../../crates/raygun-app-media/src/websites/page_bridge.js?raw';
import images from '../../../../crates/raygun-app-media/src/websites/page_images.js?raw';
import player from '../../../../crates/raygun-app-media/src/websites/page_player.js?raw';
import sources from '../../../../crates/raygun-app-media/src/websites/page_sources.js?raw';
import finder from '../../../../crates/raygun-app-media/src/websites/page_videos.js?raw';

type Message = {
  type: string;
  frame: string;
  page: string;
  videos?: Record<string, unknown>[];
  images?: Record<string, unknown>[];
  waiting?: boolean;
  video?: Record<string, unknown>;
  inFrame?: string | null;
};

const box = (width: number, height: number) => () =>
  ({ left: 0, top: 0, right: width, bottom: height, width, height }) as DOMRect;

/** What Raygun's browser hears of a page's videos, for "Download video". */
describe('videos on a page', () => {
  const posted: Message[] = [];
  let under: Element[] = [];
  const last = (type: string) => posted.filter((message) => message.type === type).at(-1);

  const addVideo = (html: string, size: [number, number] = [640, 360]) => {
    const holder = document.createElement('div');
    holder.innerHTML = html;
    const video = holder.querySelector('video') as HTMLVideoElement;
    video.getBoundingClientRect = box(...size);
    document.body.append(holder);
    return video;
  };
  const touch = () => {
    const event = new Event('touchstart');
    Object.assign(event, { touches: [{ clientX: 10, clientY: 10 }] });
    window.dispatchEvent(event);
  };

  beforeAll(() => {
    vi.useFakeTimers();
    // jsdom has no canvas renderer. Cross-origin previews also return no pixels.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    Object.assign(window, {
      raygunBridge: {
        postMessage: (message: string) => posted.push(JSON.parse(message) as Message),
        addEventListener: () => {},
      },
    });
    Object.assign(document, {
      elementsFromPoint: () => under,
      elementFromPoint: () => under[0] ?? null,
      getAnimations: () => [],
    });
    new Function(`${bridge}\n${images}\n${sources}\n${player}\n${finder}`)();
  });
  beforeEach(() => {
    document.body.innerHTML = '';
    document.title = 'Open films';
    under = [];
  });
  afterAll(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('keeps the current clip first and reports pause, end and resize', async () => {
    for (let i = 0; i < 21; i++) addVideo(`<video src="/${i}.mp4"></video>`);
    const video = addVideo('<video src="/active.mp4" title="Last"></video>', [400, 240]);
    await vi.advanceTimersByTimeAsync(800);
    let paused = false;
    Object.defineProperty(video, 'paused', { get: () => paused });
    video.dispatchEvent(new Event('play'));
    await vi.advanceTimersByTimeAsync(800);
    expect(last('videos')?.videos?.[0]).toMatchObject({ title: 'Last', playing: true });
    video.getBoundingClientRect = box(1000, 500);
    window.dispatchEvent(new Event('resize'));
    await vi.advanceTimersByTimeAsync(800);
    expect(last('videos')?.videos?.[0]).toMatchObject({ area: 500000, playing: true });
    paused = true;
    video.dispatchEvent(new Event('pause'));
    await vi.advanceTimersByTimeAsync(800);
    expect(last('videos')?.videos?.[0]).toMatchObject({ playing: false });
    paused = false;
    video.dispatchEvent(new Event('play'));
    await vi.advanceTimersByTimeAsync(800);
    Object.defineProperty(video, 'ended', { value: true });
    video.dispatchEvent(new Event('ended'));
    await vi.advanceTimersByTimeAsync(800);
    expect(last('videos')?.videos?.[0]).toMatchObject({ playing: false });
  });

  it('lists a video with each file its element names', async () => {
    addVideo(`
      <video title="Big Buck Bunny" poster="/bbb.jpg">
        <source src="https://media.example.org/bbb-720.mp4" type="video/mp4" label="720p">
        <source src="https://media.example.org/bbb-360.mp4" type="video/mp4" size="360">
        <source src="javascript:alert(1)">
      </video>`);
    await vi.advanceTimersByTimeAsync(800);
    const found = last('videos')?.videos;
    expect(found).toHaveLength(1);
    expect(found?.[0]).toMatchObject({
      title: 'Big Buck Bunny',
      sources: [
        { url: 'https://media.example.org/bbb-720.mp4', label: '720p', mime: 'video/mp4' },
        { url: 'https://media.example.org/bbb-360.mp4', label: '360', mime: 'video/mp4' },
      ],
      protected: false,
      live: false,
    });
  });

  it('leaves tiny videos out and says when the last one goes', async () => {
    const video = addVideo('<video src="https://media.example.org/a.mp4"></video>');
    await vi.advanceTimersByTimeAsync(800);
    expect(last('videos')?.videos).toHaveLength(1);
    video.getBoundingClientRect = box(20, 20);
    document.body.append(document.createElement('p'));
    await vi.advanceTimersByTimeAsync(800);
    expect(last('videos')?.videos).toEqual([]);
  });

  it('says a player has no address for its video until it is played', async () => {
    const video = addVideo('<video poster="/bbb.jpg" preload="none"></video>');
    await vi.advanceTimersByTimeAsync(800);
    expect(last('videos')).toMatchObject({ videos: [], waiting: true });
    under = [video];
    touch();
    expect(last('videoTouch')?.video).toMatchObject({ waiting: true, sources: [] });
    video.src = 'https://media.example.org/a.mp4';
    video.dispatchEvent(new Event('loadstart'));
    await vi.advanceTimersByTimeAsync(800);
    expect(last('videos')).toMatchObject({ videos: [{ waiting: false }], waiting: false });
  });

  it('names the video under a finger, also below the site’s own controls', () => {
    const video = addVideo('<video src="https://media.example.org/a.mp4"></video>');
    const cover = document.createElement('div');
    under = [cover, video];
    touch();
    expect(last('videoTouch')?.video).toMatchObject({
      title: 'Open films',
      sources: [{ url: 'https://media.example.org/a.mp4' }],
    });
    // A cover that hides it from the point: found by where it is.
    under = [cover];
    posted.length = 0;
    touch();
    expect(last('videoTouch')?.video).toBeTruthy();
  });

  it('leaves words over a video to be selected, and names the frame of a player in one', () => {
    addVideo('<video src="https://media.example.org/a.mp4"></video>');
    const words = document.createElement('p');
    words.textContent = 'A caption';
    under = [words];
    posted.length = 0;
    touch();
    expect(last('videoTouch')).toBeUndefined();

    const frame = document.createElement('iframe');
    frame.src = 'https://player.example.org/embed/1';
    under = [frame];
    touch();
    expect(last('videoTouch')?.inFrame).toBe('https://player.example.org/embed/1');
  });

  it('identifies the held clip when the player control has a label', () => {
    addVideo('<video src="/other.mp4" title="Other"></video>');
    const current = addVideo('<video src="/playing.mp4" title="Current"></video>');
    const controls = document.createElement('div');
    controls.textContent = 'Press to pause';
    controls.style.userSelect = 'none';
    document.body.append(controls);
    under = [controls, current];
    posted.length = 0;
    touch();
    expect(last('videoTouch')?.video?.title).toBe('Current');
    const button = document.createElement('button');
    const label = document.createElement('span');
    label.textContent = 'Pause';
    button.append(label);
    under = [label, current];
    posted.length = 0;
    touch();
    expect(last('videoTouch')?.video?.title).toBe('Current');
    under = [document.createElement('textarea'), current];
    posted.length = 0;
    touch();
    expect(last('videoTouch')).toBeUndefined();
  });

  it('uses text bounds for an overlay with a selectable caption', () => {
    const video = addVideo('<video src="/playing.mp4"></video>');
    const label = document.createElement('div');
    label.textContent = 'Open films';
    under = [label, video];
    const range = document.createRange();
    Object.assign(range, { getClientRects: () => [box(100, 5)()] });
    const makeRange = vi.spyOn(document, 'createRange').mockReturnValue(range);
    try {
      posted.length = 0;
      touch();
      expect(last('videoTouch')?.video).toBeTruthy();
      Object.assign(range, { getClientRects: () => [box(100, 20)()] });
      posted.length = 0;
      touch();
      expect(last('videoTouch')).toBeUndefined();
    } finally {
      makeRange.mockRestore();
    }
  });

  it('accepts a primary pointer without touchstart and reports the same finger only once', () => {
    under = [addVideo('<video src="/playing.mp4"></video>')];
    const down = (isPrimary: boolean) => {
      const event = new Event('pointerdown');
      Object.assign(event, {
        clientX: 10,
        clientY: 10,
        pointerType: 'touch',
        isPrimary,
        button: 0,
      });
      window.dispatchEvent(event);
    };
    posted.length = 0;
    down(false);
    expect(last('videoTouch')).toBeUndefined();
    down(true);
    expect(last('videoTouch')?.video).toBeTruthy();
    touch();
    expect(posted.filter((entry) => entry.type === 'videoTouch')).toHaveLength(1);
  });

  it('identifies the exact player under native controls, leaving genuine links and pictures alone', async () => {
    const hit = Reflect.get(window, Symbol.for('raygun.video.hit')) as (
      x: number,
      y: number,
    ) => unknown;
    addVideo('<video src="/same.mp4"></video>');
    const second = addVideo('<video controls src="/same.mp4"></video>');
    await vi.advanceTimersByTimeAsync(800);
    under = [second];
    const report = last('videos');
    expect(hit(0.5, 0.5)).toEqual({ frame: report?.frame, id: report?.videos?.[1]?.id });
    const link = document.createElement('a');
    link.href = location.href;
    link.append(second);
    expect(hit(0.5, 0.5)).toBeNull();
    under = [document.createElement('img')];
    expect(hit(0.5, 0.5)).toBeNull();
    const frame = document.createElement('iframe');
    frame.src = 'https://player.example.org/embed?clip=1';
    under = [frame];
    expect(hit(0.5, 0.5)).toEqual({ inFrame: frame.src });
  });

  it('matches a frame behind a cover even with pointer events disabled', () => {
    const frame = document.createElement('iframe');
    frame.src = 'https://player.example.org/embed/2';
    frame.style.pointerEvents = 'none';
    frame.getBoundingClientRect = box(640, 360);
    document.body.append(frame);
    under = [document.createElement('div')];
    posted.length = 0;
    touch();
    expect(last('videoTouch')?.inFrame).toBe(frame.src);
  });

  it('uses the displayed image rendition, keeping GIFs separate from videos', async () => {
    const add = (url: string, alt: string) => {
      const img = document.createElement('img');
      img.src = '/placeholder.jpg';
      img.alt = alt;
      Object.defineProperties(img, {
        currentSrc: { value: url },
        naturalWidth: { value: 256 },
        naturalHeight: { value: 128 },
      });
      img.getBoundingClientRect = box(128, 64);
      document.body.append(img);
    };
    add('https://gallery.example.org/item.gif?original=1', 'Moving');
    add('https://gallery.example.org/item.gif?original=1', 'Duplicate');
    add('data:image/png;base64,AAA', 'Inline');
    add('file:///private/photo.jpg', 'Ignored');
    add('https://user:password@gallery.example.org/file.png', 'Ignored');
    addVideo('<video src="/film.mp4"></video>');
    await vi.advanceTimersByTimeAsync(800);
    const items = last('images')?.images;
    expect(items).toHaveLength(2);
    expect(items?.[0]).toMatchObject({
      image: true,
      inline: false,
      imageType: 'image/gif',
      title: 'Moving',
      sources: [{ url: 'https://gallery.example.org/item.gif?original=1' }],
    });
    expect(items?.[1]).toMatchObject({
      image: true,
      inline: true,
      imageType: 'image/png',
      sources: [],
    });
    expect(JSON.stringify(items)).not.toContain('base64,AAA');
    expect(last('videos')?.videos).toHaveLength(1);
    document.querySelectorAll('img').forEach((image) => image.remove());
    await vi.advanceTimersByTimeAsync(800);
    expect(last('images')?.images).toHaveLength(0);
  });

  it('lists single CSS gallery pictures without inventing an image for a gradient or sprite icon', async () => {
    const gallery = (src: string, width = 180) => {
      const el = document.createElement('div');
      el.setAttribute('role', 'img');
      el.setAttribute('aria-label', 'Animated gallery');
      el.style.backgroundImage = src;
      el.getBoundingClientRect = box(width, width);
      document.body.append(el);
      return el;
    };
    gallery('url("https://images.example.org/a.gif")');
    gallery('url("https://images.example.org/icon.gif")', 22);
    gallery('linear-gradient(white, black)');
    gallery('url("https://images.example.org/one.png"), url("https://images.example.org/two.gif")');
    const data = gallery('url("data:image/gif;base64,AAAA")');
    await vi.advanceTimersByTimeAsync(800);
    const items = last('images')?.images;
    expect(items).toHaveLength(2);
    expect(items?.[0]).toMatchObject({
      title: 'Animated gallery',
      imageType: 'image/gif',
      sources: [{ url: 'https://images.example.org/a.gif' }],
    });
    expect(items?.[1]).toMatchObject({ inline: true, imageType: 'image/gif', sources: [] });
    expect(JSON.stringify(items)).not.toContain('AAAA');
    data.style.backgroundImage = 'url("https://images.example.org/new.png")';
    window.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(800);
    expect(last('images')?.images?.[1]?.version).not.toEqual(items?.[1]?.version);
  });

  it('refreshes a feed clip when it reuses an element on another page', async () => {
    const video = addVideo('<video src="blob:https://player.example/123"></video>');
    await vi.advanceTimersByTimeAsync(800);
    const first = last('videos')?.videos?.[0];
    window.history.replaceState({}, '', '/shorts/two');
    video.dispatchEvent(new Event('playing'));
    await vi.advanceTimersByTimeAsync(800);
    const next = last('videos')?.videos?.[0];
    expect(first?.id).toEqual(next?.id);
    expect(first?.version).not.toEqual(next?.version);
    expect(last('videos')?.page).toContain('/shorts/two');
    window.history.replaceState({}, '', '/');
  });

  it('says a video is protected, also when it said so before it was first looked at', async () => {
    const video = addVideo('<video src="https://media.example.org/drm.mp4"></video>');
    video.dispatchEvent(new Event('encrypted'));
    await vi.advanceTimersByTimeAsync(800);
    expect(last('videos')?.videos?.[0]).toMatchObject({ protected: true });
  });
});
