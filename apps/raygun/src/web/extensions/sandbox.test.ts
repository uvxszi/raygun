import { SANDBOX_PAGE, Sandbox } from './sandbox';

describe('the sources’ sandbox page', () => {
  it('holds a script browsers can run', () => {
    const script = SANDBOX_PAGE.replace(/^[\s\S]*?<script>/, '').replace(/<\/script>$/, '');
    // A syntax error here would leave every source silently unloaded.
    expect(() => new Function(script)).not.toThrow();
  });
});

it('keeps only aggregate call times and outcomes and ignores cancellations', async () => {
  const sandbox = new Sandbox(
    {
      id: 'source',
      source: '',
      net: [],
      settings: {},
      storage: {},
      showNsfw: false,
      relay: false,
      viaRelay: false,
      refusedHosts: [],
    },
    () => undefined,
  );
  const frame = document.querySelector<HTMLIFrameElement>('iframe[title="Raygun source source"]')!;
  const reply = (data: object) =>
    window.dispatchEvent(
      new MessageEvent('message', {
        source: frame.contentWindow,
        data: { raygunSandbox: true, ...data },
      }),
    );
  try {
    reply({ type: 'loaded' });
    await sandbox.ready();
    const call = sandbox.call('books', 'search', { q: 'a personal query' });
    await Promise.resolve();
    reply({ type: 'answer', id: 1, result: 'ready' });
    await expect(call).resolves.toBe('ready');
    const success = sandbox.diagnostics()[0]?.lastSuccessAt;
    expect(success).toBeGreaterThan(0);
    const next = sandbox.call('books', 'list', {});
    await Promise.resolve();
    reply({ type: 'answer', id: 2, error: 'Books answered HTTP 503' });
    await expect(next).rejects.toThrow('503');
    const cancelled = sandbox.call('books', 'details', {});
    await Promise.resolve();
    sandbox.dispose();
    await expect(cancelled).rejects.toThrow('turned off');
    expect(sandbox.diagnostics()).toMatchObject([
      {
        providerId: 'source/books',
        calls: 2,
        failures: 1,
        failureKind: 'server-error',
        lastSuccessAt: success,
        lastFailureAt: expect.any(Number),
        responseMs: expect.any(Number),
        viaRelay: false,
      },
    ]);
    expect(JSON.stringify(sandbox.diagnostics())).not.toContain('personal');
  } finally {
    sandbox.dispose();
  }
});
