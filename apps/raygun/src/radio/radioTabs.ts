/** Radio's tabs: three lists of stations, then what stations can be listed by. */
export type RadioTab = 'top' | 'popular' | 'trending' | 'countries' | 'languages' | 'tags';

export const RADIO_TABS: RadioTab[] = [
  'top',
  'popular',
  'trending',
  'countries',
  'languages',
  'tags',
];

export type RadioSearch = { tab?: RadioTab; value?: string; name?: string };
