import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { markWebBuild } from '../lib/webBuild';
import { AppShellWrapper } from '../shell/AppShell.test-wrapper';
import { bindingsMock } from '../test/bindingsMock';
import { relayAddress } from '../web/extensions/relay';

vi.mock('@raygun/bindings', async () => (await import('../test/bindingsMock')).bindingsMock);

const { commands } = bindingsMock;

describe('Settings → Browse → relay for sources', () => {
  beforeEach(() => {
    AppShellWrapper.seedCore();
    localStorage.clear();
  });

  afterEach(() => {
    delete (globalThis as { __RAYGUN_WEB__?: boolean }).__RAYGUN_WEB__;
  });

  it('is shown only on the web', async () => {
    await AppShellWrapper.mount('/settings/browse');
    await screen.findByRole('button', { name: /User agent/ });
    expect(screen.queryByRole('button', { name: /Relay address/ })).not.toBeInTheDocument();
  });

  it('keeps a typed address in this browser and starts the sources again', async () => {
    markWebBuild();
    const user = userEvent.setup();
    await AppShellWrapper.mount('/settings/browse');

    await user.click(await screen.findByRole('button', { name: /Relay address/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Relay address' });
    const field = within(sheet).getByRole('textbox', { name: 'Relay address' });
    await user.type(field, 'http://relay.example.dev');
    expect(within(sheet).getByText(/https:\/\/ address/)).toBeInTheDocument();
    await user.clear(field);
    await user.type(field, 'https://relay.example.dev/');
    await user.keyboard('{Enter}');
    expect(relayAddress()).toBe('https://relay.example.dev');
    expect(commands.extensionsReload).toHaveBeenCalled();

    await user.click(screen.getByRole('switch', { name: /Use a relay for sources/ }));
    expect(relayAddress()).toBeNull();
  });
});
