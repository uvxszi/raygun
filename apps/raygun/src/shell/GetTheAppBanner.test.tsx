import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { markWebBuild } from '../lib/webBuild';
import { seedBindings } from '../test/bindingsMock';
import { renderWithProviders } from '../test/renderWithProviders';
import { GetTheAppBanner } from './GetTheAppBanner';

vi.mock('@raygun/bindings', async () => (await import('../test/bindingsMock')).bindingsMock);

const APP_RELEASES_URL = 'https://github.com/uvxszi/raygun/releases/latest';

const unmarkWeb = () => {
  delete (globalThis as { __RAYGUN_WEB__?: boolean }).__RAYGUN_WEB__;
};

describe('Get the app', () => {
  beforeEach(() => {
    seedBindings();
    localStorage.clear();
    unmarkWeb();
  });

  afterEach(() => {
    unmarkWeb();
  });

  it('stays off the native apps', () => {
    renderWithProviders(<GetTheAppBanner />);
    expect(screen.queryByTestId('get-the-app-banner')).not.toBeInTheDocument();
  });

  it('offers the latest release on the web, with a note about sources and plugins', () => {
    markWebBuild();
    renderWithProviders(<GetTheAppBanner />);
    expect(screen.getByTestId('get-the-app-banner')).toHaveTextContent(
      'The desktop app supports more sources and plugins than this web version.',
    );
    const link = screen.getByRole('link', { name: 'Get the app' });
    expect(link).toHaveAttribute('href', APP_RELEASES_URL);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('hides the note after × and keeps Get the app', async () => {
    markWebBuild();
    const user = userEvent.setup();
    renderWithProviders(<GetTheAppBanner />);
    expect(screen.getByText(/desktop app supports more sources/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Hide the download note' }));
    expect(screen.queryByText(/desktop app supports more sources/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Get the app' })).toHaveAttribute(
      'href',
      APP_RELEASES_URL,
    );
  });
});
