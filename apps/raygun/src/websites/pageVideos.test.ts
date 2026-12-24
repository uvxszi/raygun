import bridge from '../../../../crates/raygun-app-media/src/websites/page_bridge.js?raw';
import finder from '../../../../crates/raygun-app-media/src/websites/page_videos.js?raw';

type Message = {
  type: string;
  frame: string;
  page: string;
  videos?: Record<string, unknown>[];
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
    Object.assign(window, {
      raygunBridge: {
        postMessage: (message: string) => posted.push(JSON.parse(message) as Message),
        addEventListener: () => {},
      },
    });
    Object.assign(document, { elementsFromPoint: () => under, getAnimations: () => [] });
    new Function(`${bridge}\n${finder}`)();
  });
  beforeEach(() => {
    document.body.innerHTML = '';
    document.title = 'Open films';
    under = [];
  });
  afterAll(() => {
    vi.useRealTimers();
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

  it('says a video is protected, also when it said so before it was first looked at', async () => {
    const video = addVideo('<video src="https://media.example.org/drm.mp4"></video>');
    video.dispatchEvent(new Event('encrypted'));
    await vi.advanceTimersByTimeAsync(800);
    expect(last('videos')?.videos?.[0]).toMatchObject({ protected: true });
  });
});
