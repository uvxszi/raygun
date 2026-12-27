import { commands } from '@raygun/bindings';
import type { SpokenItem } from '@raygun/bindings';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookmarkPlus, Pencil, Play, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { unwrapResult } from '../lib/commandResult';
import { formatTime } from '../player/formatTime';
import { useCurrentItem, usePlayerSelect } from '../player/usePlayback';
import { useIncognito } from '../privacy/useIncognito';
import { SourceIssue } from '../shell/SourceIssue';
import { bookmarks, saveBookmarks } from './bookmarks';
import type { SpokenBookmark } from './bookmarks';

const same = (a: SpokenBookmark, b: SpokenBookmark) =>
  a.episodeId === b.episodeId && a.positionMs === b.positionMs;

/** Capture the position on the first tap so the bookmark stays put as the listener types. */
function Capture({ spoken, edit }: { spoken: SpokenItem; edit: (mark: SpokenBookmark) => void }) {
  const { t } = useTranslation();
  const positionMs = usePlayerSelect((s) => Math.floor((s?.positionMs ?? 0) / 1000) * 1000);
  const item = useCurrentItem();
  return (
    <button
      type="button"
      className="text-primary flex items-center gap-2 self-start text-sm font-semibold"
      onClick={() =>
        edit({
          episodeId: spoken.episodeId,
          title: item?.title ?? spoken.show,
          positionMs,
          note: '',
        })
      }
    >
      <BookmarkPlus aria-hidden size={16} />
      {t('spoken.here', { time: formatTime(positionMs) })}
    </button>
  );
}

export function SpokenBookmarks({ id, spoken }: { id: string; spoken?: SpokenItem }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const incognito = useIncognito();
  const queryKey = ['spokenBookmarks', id];
  const { data: marks = [] } = useQuery({
    queryKey,
    queryFn: () => bookmarks(id),
    enabled: !incognito.on,
  });
  const [draft, setDraft] = useState<SpokenBookmark | null>(null);
  const [problem, setProblem] = useState(false);
  const jump = useMutation({
    mutationFn: (mark: SpokenBookmark) =>
      unwrapResult(commands.spokenPlayFrom(mark.episodeId, mark.positionMs)),
  });
  const commit = (mark: SpokenBookmark, remove = false) => {
    const next = bookmarks(id).filter((other) => !same(other, mark));
    if (!remove) next.unshift({ ...mark, note: mark.note.trim() });
    try {
      saveBookmarks(id, next);
      client.setQueryData(queryKey, next);
      setDraft(null);
      setProblem(false);
    } catch {
      setProblem(true);
    }
  };
  if (incognito.on || (!spoken && !marks.length)) return null;
  return (
    <section className="border-muted/20 mt-3 flex flex-col gap-2 border-t pt-3 text-sm">
      <h3 className="font-semibold">{t('spoken.bookmarks')}</h3>
      {spoken && !draft && (
        <Capture
          spoken={spoken}
          edit={(mark) => setDraft(marks.find((m) => same(mark, m)) ?? mark)}
        />
      )}
      {draft && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            commit(draft);
          }}
        >
          <span className="text-muted text-xs">
            {draft.title} · {formatTime(draft.positionMs)}
          </span>
          <textarea
            aria-label={t('spoken.note')}
            placeholder={t('spoken.note')}
            className="bg-background rounded-lg p-2"
            maxLength={2000}
            rows={3}
            value={draft.note}
            onChange={(event) => setDraft({ ...draft, note: event.target.value })}
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              className="bg-primary text-background rounded-full px-3 py-1.5 font-semibold"
            >
              {t('spoken.save')}
            </button>
            <button type="button" onClick={() => setDraft(null)}>
              {t('spoken.cancel')}
            </button>
            {marks.some((m) => same(m, draft)) && (
              <button
                type="button"
                className="text-muted ms-auto p-2"
                aria-label={t('spoken.delete')}
                onClick={() => commit(draft, true)}
              >
                <Trash2 size={16} aria-hidden />
              </button>
            )}
          </div>
        </form>
      )}
      {problem && <SourceIssue compact>{t('spoken.noStorage')}</SourceIssue>}
      {jump.error && <SourceIssue compact>{jump.error.message}</SourceIssue>}
      <div className="max-h-52 overflow-y-auto">
        {marks.map((mark) => (
          <div
            key={mark.episodeId + '-' + mark.positionMs}
            className="flex items-center gap-1 py-1.5"
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
              disabled={jump.isPending}
              onClick={() => jump.mutate(mark)}
            >
              <Play size={14} className="text-primary shrink-0" aria-hidden />
              <span className="min-w-0">
                <span className="text-muted block truncate text-xs">
                  {formatTime(mark.positionMs)} · {mark.title}
                </span>
                {mark.note && (
                  <span className="line-clamp-2 whitespace-pre-wrap wrap-anywhere">
                    {mark.note}
                  </span>
                )}
              </span>
            </button>
            <button
              type="button"
              className="text-muted p-2"
              aria-label={t('spoken.edit', { time: formatTime(mark.positionMs) })}
              onClick={() => setDraft(mark)}
            >
              <Pencil size={15} aria-hidden />
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
