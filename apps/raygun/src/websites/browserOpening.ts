import { create } from 'zustand';

import { useToastStore } from '../shell/toastStore';
import i18n from '../i18n';

/** What the loading page names: a site, or the page of a source or title. */
export type PageOpening = { name?: string | null; icon?: string | null };

type Opening = PageOpening & {
  run: number;
  /** The browser was asked to open; its page is on its way. */
  launched: boolean;
};

type OpeningState = {
  opening: Opening | null;
  show: (page: PageOpening) => number;
  launch: (run: number) => void;
  /** With a run, only that one's page goes (a later one stays). */
  close: (run?: number) => void;
};

let next = 1;

export const useBrowserOpening = create<OpeningState>((set, get) => ({
  opening: null,
  show: (page) => {
    const run = next++;
    set({ opening: { ...page, run, launched: false } });
    return run;
  },
  launch: (run) => {
    const { opening } = get();
    if (opening?.run === run) set({ opening: { ...opening, launched: true } });
  },
  close: (run) => {
    if (run === undefined || get().opening?.run === run) set({ opening: null });
  },
}));

/**
 * Opens something in the built-in browser: Raygun's own loading page shows from the tap, and the
 * browser comes up over it once its page has something to show (`OpeningPage`). A failure
 * takes the page away and says so.
 */
export const openInBrowser = async <Result>(page: PageOpening, open: () => Promise<Result>) => {
  const { show, launch, close } = useBrowserOpening.getState();
  const run = show(page);
  try {
    const result = await open();
    launch(run);
    return result;
  } catch (error) {
    close(run);
    useToastStore
      .getState()
      .show(i18n.t('websites.openFailed', { name: page.name ?? i18n.t('websites.thePage') }));
    throw error;
  }
};
