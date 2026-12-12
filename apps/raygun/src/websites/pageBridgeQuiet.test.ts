import bridge from '../../../../crates/raygun-app-media/src/websites/page_bridge.js?raw';

type Listener = (event: { data: string }) => void;

type FakeAnimation = { playState: string; pause: () => void; play: () => void };

/**
 * The page bridge's quieting (M46.59): a hidden tab's frames stop every sound and animation; shown
 * again, animations come back and sound doesn't.
 */
describe('page bridge in a hidden tab', () => {
  const listeners: Listener[] = [];
  const posted: string[] = [];
  const tell = (message: object) =>
    listeners.forEach((listener) => listener({ data: JSON.stringify(message) }));

  class FakeAudioContext {
    state = 'running';
    suspend = vi.fn(() => {
      this.state = 'suspended';
      return Promise.resolve();
    });
    resume = vi.fn(() => Promise.resolve());
  }

  const animation: FakeAnimation = {
    playState: 'running',
    pause: vi.fn(() => {
      animation.playState = 'paused';
    }),
    play: vi.fn(() => {
      animation.playState = 'running';
    }),
  };

  beforeAll(() => {
    Object.assign(window, {
      AudioContext: FakeAudioContext,
      raygunBridge: {
        postMessage: (message: string) => posted.push(message),
        addEventListener: (_type: string, listener: Listener) => listeners.push(listener),
      },
    });
    Object.assign(document, { getAnimations: () => [animation] });
    // Runs the bridge as a page would at document start.
    new Function(bridge)();
  });

  it('pauses media, suspends Web Audio and pauses animations, then brings back only animations', () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    document.body.append(document.createElement('video'), document.createElement('audio'));
    const AudioContext = (window as unknown as { AudioContext: typeof FakeAudioContext })
      .AudioContext;
    const context = new AudioContext();
    expect(context).toBeInstanceOf(FakeAudioContext);

    tell({ type: 'hide' });
    expect(pause).toHaveBeenCalledTimes(2);
    expect(context.suspend).toHaveBeenCalled();
    expect(animation.pause).toHaveBeenCalled();

    tell({ type: 'show' });
    expect(animation.play).toHaveBeenCalled();
    expect(context.resume).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
  });

  it('can be reached without a message, by the browser’s own script', () => {
    const quiet = (window as unknown as Record<symbol, { hide: () => void; show: () => void }>)[
      Symbol.for('raygun.quiet')
    ];
    expect(typeof quiet?.hide).toBe('function');
    expect(typeof quiet?.show).toBe('function');
  });
});
