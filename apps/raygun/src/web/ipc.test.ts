import { invoke } from '@tauri-apps/api/core';

import i18n from '../i18n';
import { readIssue } from '../lib/issue';
import { installWebIpc } from './ipc';

it('distinguishes errors inside the browser app from extensions and network errors', async () => {
  const ipc = installWebIpc(async (command) => {
    if (command === 'internal') throw new TypeError('Cannot read properties of null');
    if (command === 'source') throw new Error('TypeError: request is not a function');
    throw new TypeError('Failed to fetch');
  });
  try {
    const issue = (name: string) =>
      invoke(name).then(
        () => {
          throw Error('expected failure');
        },
        (why: string) => readIssue(why, i18n.t.bind(i18n)),
      );
    await expect(issue('internal')).resolves.toMatchObject({
      kind: 'app-error',
      details: expect.stringContaining('of null'),
    });
    await expect(issue('source')).resolves.toMatchObject({ kind: 'extension-failed' });
    await expect(issue('network')).resolves.not.toMatchObject({ kind: 'app-error' });
  } finally {
    ipc.uninstall();
  }
});
