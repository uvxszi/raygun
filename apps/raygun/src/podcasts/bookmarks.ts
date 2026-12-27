export type SpokenBookmark = {
  episodeId: string;
  title: string;
  positionMs: number;
  note: string;
};

const key = (showId: string) => 'raygun.spoken.bookmarks.' + showId;

export function bookmarks(showId: string): SpokenBookmark[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(key(showId)) ?? '[]');
    if (Array.isArray(list))
      return list.filter(
        (mark) =>
          mark &&
          typeof mark.episodeId === 'string' &&
          typeof mark.title === 'string' &&
          typeof mark.note === 'string' &&
          Number.isFinite(mark.positionMs) &&
          mark.positionMs >= 0,
      );
  } catch {
    /* Storage can be unavailable in private browsers. */
  }
  return [];
}

export function saveBookmarks(showId: string, marks: SpokenBookmark[]) {
  if (marks.length) localStorage.setItem(key(showId), JSON.stringify(marks));
  else localStorage.removeItem(key(showId));
}
