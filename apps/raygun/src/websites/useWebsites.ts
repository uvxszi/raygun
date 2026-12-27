import { commands } from '@raygun/bindings';
import type { Website, WebsiteDataOptions } from '@raygun/bindings';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';

import { unwrapResult } from '../lib/commandResult';
import { SETTINGS_KEY } from '../settings/useSettings';
import { QUICK_ACCESS_KEY } from '../shell/railPrefs';
import { openInBrowser } from './browserOpening';

const WEBSITES = ['websites'] as const;

export const useWebsites = () =>
  useQuery({
    queryKey: WEBSITES,
    queryFn: () => unwrapResult(commands.websiteList()),
  });

/** What the loading page shows of a site, from the list already here. */
const siteNamed = (queryClient: QueryClient, id: string) => {
  const site = queryClient.getQueryData<Website[]>(WEBSITES)?.find((entry) => entry.id === id);
  return { name: site?.name, icon: site?.icon };
};

const useWebsiteMutation = <Args, Result>(run: (args: Args) => Promise<Result>) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: WEBSITES }),
  });
};

export const useAddWebsite = () =>
  useWebsiteMutation(({ name, url }: { name: string | null; url: string }) =>
    unwrapResult(commands.websiteAdd(name, url)),
  );

export const useEditWebsite = () =>
  useWebsiteMutation(({ id, name, url }: { id: string; name: string; url: string }) =>
    unwrapResult(commands.websiteEdit(id, name, url)),
  );

export const useResetWebsite = () =>
  useWebsiteMutation((id: string) => unwrapResult(commands.websiteReset(id)));

/** A site's own ad blocker, as its menu in the browser sets it. */
export const useSetWebsiteBlocking = () =>
  useWebsiteMutation(({ id, on }: { id: string; on: boolean }) =>
    unwrapResult(commands.websiteSetBlockAds(id, on)),
  );

const bookmarksKey = (id: string) => [...WEBSITES, 'bookmarks', id] as const;

/** Drop deleted bookmarks immediately, before a reopened sheet can display its cached list. */
export const refreshWebsiteData = (
  client: QueryClient,
  ids: string[],
  { bookmarks, preferences }: Pick<WebsiteDataOptions, 'bookmarks' | 'preferences'>,
) => {
  if (bookmarks) {
    for (const id of ids) client.removeQueries({ queryKey: bookmarksKey(id) });
  }
  if (preferences) void client.invalidateQueries({ queryKey: SETTINGS_KEY, exact: true });
  return client.invalidateQueries({ queryKey: WEBSITES });
};

type WebsiteDataChange =
  { action: 'remove'; id: string } | { action: 'clear'; id: string; options: WebsiteDataOptions };

export const useDeleteWebsiteData = () => {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (change: WebsiteDataChange) =>
      unwrapResult(
        change.action === 'remove'
          ? commands.websiteRemove(change.id)
          : commands.websiteClearSiteData(change.id, change.options),
      ),
    onSettled: (_, _error, change) => {
      if (change.action === 'remove') {
        void client.invalidateQueries({ queryKey: QUICK_ACCESS_KEY });
      }
      void refreshWebsiteData(
        client,
        [change.id],
        change.action === 'remove' ? { bookmarks: true, preferences: true } : change.options,
      );
    },
  });
};

/** A site's bookmarks, added in the built-in browser (M46.59). */
export const useWebsiteBookmarks = (id: string) =>
  useQuery({
    queryKey: bookmarksKey(id),
    queryFn: () => unwrapResult(commands.websiteBookmarks(id)),
  });

export const useRemoveWebsiteBookmark = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, url }: { id: string; url: string }) =>
      unwrapResult(commands.websiteBookmarkRemove(id, url)),
    onSuccess: (_, { id }) => void queryClient.invalidateQueries({ queryKey: bookmarksKey(id) }),
  });
};

/** Opens a site in the built-in browser at one of its bookmarks. */
export const useOpenWebsiteBookmark = () => {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: ({ id, url }: { id: string; url: string }) =>
      openInBrowser(siteNamed(queryClient, id), () =>
        unwrapResult(commands.websiteBookmarkOpen(id, url)),
      ),
  });
};

/** Opens a site in the built-in browser, behind Raygun's loading page until it shows. */
export const useOpenWebsite = () => {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: (id: string) =>
      openInBrowser(siteNamed(queryClient, id), () => unwrapResult(commands.websiteOpen(id))),
  });
};

export const useBlocklist = () =>
  useQuery({
    queryKey: [...WEBSITES, 'blocklist'],
    queryFn: () => unwrapResult(commands.websiteBlocklistStatus()),
  });

export const useUpdateBlocklist = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => unwrapResult(commands.websiteBlocklistUpdate()),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: [...WEBSITES, 'blocklist'] }),
  });
};

export const useClearWebsiteData = () =>
  useMutation({ mutationFn: () => unwrapResult(commands.websiteClearData()) });

const SITE_SCRIPTS = [...WEBSITES, 'siteScripts'] as const;

/** Installed site scripts and the websites they run on (Settings → Browse → Websites). */
export const useSiteScripts = () =>
  useQuery({
    queryKey: SITE_SCRIPTS,
    queryFn: () => unwrapResult(commands.websiteSiteScripts()),
  });

/** One site's switch for an extension's site scripts; applies when the site next opens. */
export const useSetSiteScripts = () =>
  useWebsiteMutation(
    ({ siteId, extensionId, on }: { siteId: string; extensionId: string; on: boolean }) =>
      unwrapResult(commands.websiteSetSiteScripts(siteId, extensionId, on)),
  );
