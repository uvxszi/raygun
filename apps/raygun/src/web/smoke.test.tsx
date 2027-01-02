// Raygun on the web, start to finish without a browser: the whole app drawn by React against the
// web core (no bindings mock), with the empty answers built from the real bindings.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { commandAnswers } from '../../web-build/commandAnswers';
import { createAppRouter } from '../router';
import { setRemoteConnected } from './remoteState';
import { openCore } from './test/webCore';
import type { TestCore } from './test/webCore';

// Tests run in apps/raygun.
const answers = commandAnswers('../../packages/bindings/src/index.ts');

let open: TestCore | null = null;

afterEach(() => {
  // The app lets go of its listeners after this turn: the stand-in stays until the next test
  // puts its own in.
  cleanup();
  open = null;
});

const renderApp = async (path: string) => {
  open = await openCore({}, { answers });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, networkMode: 'always' } },
  });
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return open;
};

describe('Raygun on the web', () => {
  it('starts on Home with the library kept in the browser', async () => {
    const { core } = await renderApp('/');
    core.collections.createPlaylist('Road trip');
    expect(await screen.findByRole('heading', { name: 'Home' }, { timeout: 10_000 })).toBeVisible();
    expect(await screen.findByTestId('get-the-app-banner')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Get the app' })).toHaveAttribute(
      'href',
      'https://github.com/uvxszi/raygun/releases/latest',
    );
    // A narrow browser has bottom tabs and opens quick access from the header.
    expect(screen.getByTestId('bottom-tabs')).toBeVisible();
    await userEvent.click(screen.getByTestId('quick-access-button'));
    // Quick access lists the playlist the core holds.
    expect(
      await screen.findAllByText('Road trip', undefined, { timeout: 10_000 }),
    ).not.toHaveLength(0);
  }, 30_000);

  it('moves navigation and search together as the browser resizes', async () => {
    let wide = true;
    const media = new EventTarget();
    vi.stubGlobal('matchMedia', (query: string) =>
      Object.assign(media, {
        matches: wide && query === '(min-width: 1024px)',
      }),
    );
    try {
      await renderApp('/browse?tab=search&q=coast');
      const bar = await screen.findByTestId('app-bar', undefined, { timeout: 10_000 });
      expect(within(bar).getByRole('searchbox')).toHaveValue('coast');
      expect(screen.queryByTestId('bottom-tabs')).not.toBeInTheDocument();
      wide = false;
      act(() => {
        media.dispatchEvent(new Event('change'));
      });
      expect(screen.queryByTestId('app-bar')).not.toBeInTheDocument();
      expect(screen.getByTestId('bottom-tabs')).toBeVisible();
      expect(within(screen.getByTestId('browse-page')).getByRole('searchbox')).toHaveValue('coast');
    } finally {
      vi.unstubAllGlobals();
    }
  }, 30_000);

  it('links devices by scanning or pasting a code, never by showing one', async () => {
    await renderApp('/settings/devices');
    const page = await screen.findByTestId('linked-devices', undefined, { timeout: 10_000 });
    // Once the page knows it runs on the web.
    expect(await within(page).findByText(/open Devices and show the link code/)).toBeVisible();
    expect(within(page).queryByText('Show this device’s link code')).not.toBeInTheDocument();
    await userEvent.click(within(page).getByText('Scan a link code'));
    const field = await screen.findByRole('textbox', { name: 'Paste a link code' });
    await userEvent.type(field, 'raygun:link?at=192.168.1.20%3A8820&code=abc&name=Old');
    await userEvent.click(screen.getByRole('button', { name: 'Link' }));
    // An app without the browser fields says what to do.
    expect(await screen.findByText(/can't link with a browser yet/)).toBeVisible();
  }, 30_000);

  it('imports dropped files in this browser and keeps the browser controls while linked', async () => {
    await renderApp('/local-files');
    const page = await screen.findByTestId('local-files-page', undefined, { timeout: 10_000 });
    const area = within(page);
    expect(await area.findByRole('button', { name: 'Add files' })).toBeVisible();
    expect(await area.findByRole('button', { name: 'Add a folder' })).toBeVisible();
    fireEvent.drop(page, { dataTransfer: { files: [new File(['sample'], 'Reading test.txt')] } });
    expect(await area.findByText('Reading test.txt')).toBeVisible();
    act(() => setRemoteConnected(true));
    try {
      expect(area.getByText('Reading test.txt')).toBeVisible();
      expect(area.queryByRole('note')).not.toBeInTheDocument();
    } finally {
      act(() => setRemoteConnected(false));
    }
  }, 30_000);

  it('says what needs the app, until a linked app answers for the page', async () => {
    await renderApp('/settings/data');
    const note = await screen.findByRole('note', undefined, { timeout: 10_000 });
    expect(within(note).getByText(/needs the Raygun app/)).toBeVisible();
    act(() => setRemoteConnected(true));
    try {
      await waitFor(() => expect(screen.queryByRole('note')).not.toBeInTheDocument());
    } finally {
      act(() => setRemoteConnected(false));
    }
  }, 30_000);
});
