import { commands } from '@raygun/bindings';
import type { RadioStation } from '@raygun/bindings';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileUp, Plus } from 'lucide-react';
import { useState } from 'react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { COLLECTIONS } from '../collections/useCollections';
import { unwrapResult } from '../lib/commandResult';
import { Sheet } from '../shell/Sheet';
import { TextField } from '../shell/TextField';
import { manualStation, readStations, streamAddress, streamIsHls } from './stations';
import { playStations, stationTrack } from './useRadio';

const AddForm: FC<{ onClose: () => void }> = ({ onClose }) => {
  const { t } = useTranslation();
  const [url, setUrl] = useState('');
  const [backup, setBackup] = useState('');
  const [name, setName] = useState('');
  const [hls, setHls] = useState(false);
  const [list, setList] = useState<RadioStation[]>([]);
  const [error, setError] = useState('');
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: (items: RadioStation[]) =>
      unwrapResult(commands.favoritesSetMany(items.map(stationTrack), true)),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: [COLLECTIONS] });
      onClose();
    },
  });
  const items = () => {
    if (list.length) return list;
    const address = streamAddress(url);
    const other = streamAddress(backup);
    if (!address || (backup.trim() && !other) || address === other) {
      setError(t('radio.invalid'));
      return [];
    }
    const station = manualStation(address, name, hls);
    if (other) station.alternates = [{ url: other, hls: streamIsHls(other) }];
    return [station];
  };
  const read = async (file: File) => {
    setError('');
    setList([]);
    if (file.size > 1_048_576) return setError(t('radio.tooLarge'));
    try {
      const entries = readStations(await file.text());
      if (entries.length === 0) setError(t('radio.invalidList'));
      else setList(entries);
    } catch {
      setError(t('radio.invalidList'));
    }
  };
  return (
    <Sheet title={t('radio.add')} onClose={onClose}>
      <form
        className="flex flex-col gap-3 p-3 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          const selected = items();
          if (selected.length) save.mutate(selected);
        }}
      >
        {list.length ? (
          <>
            <p className="font-semibold">{t('radio.found', { count: list.length })}</p>
            <ul className="text-muted max-h-44 overflow-y-auto">
              {list.map((entry) => (
                <li key={entry.url} className="truncate py-1">
                  {entry.name} · {new URL(entry.url).hostname}
                </li>
              ))}
            </ul>
            <button
              type="button"
              className="text-primary self-start font-medium"
              onClick={() => setList([])}
            >
              {t('radio.enterUrl')}
            </button>
          </>
        ) : (
          <>
            <TextField
              value={name}
              onChange={setName}
              placeholder={t('radio.name')}
              aria-label={t('radio.name')}
              maxLength={200}
            />
            <TextField
              value={url}
              onChange={setUrl}
              type="url"
              required
              placeholder="https://…"
              aria-label={t('radio.address')}
            />
            <TextField
              value={backup}
              onChange={setBackup}
              type="url"
              placeholder={t('radio.backup')}
              aria-label={t('radio.backup')}
            />
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={hls}
                onChange={(event) => setHls(event.target.checked)}
              />
              {t('radio.hls')}
            </label>
          </>
        )}
        <label className="text-primary hover:bg-surface flex cursor-pointer items-center gap-2 self-start rounded-lg py-2 font-medium focus-within:underline">
          <FileUp size={17} aria-hidden />
          {t('radio.import')}
          <input
            type="file"
            accept=".m3u,.m3u8,.pls,audio/x-mpegurl,audio/x-scpls"
            className="sr-only"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void read(file);
            }}
          />
        </label>
        <p className="text-muted text-xs">{t('radio.saveHint')}</p>
        {(error || save.error) && <p role="alert">{error || save.error?.message}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className="hover:bg-surface rounded-full px-4 py-2 font-semibold"
            onClick={() => {
              const selected = items();
              if (selected.length)
                void playStations(selected, 0)
                  .then(onClose)
                  .catch((cause: unknown) => setError(String(cause)));
            }}
          >
            {t('radio.listen')}
          </button>
          <button
            type="submit"
            disabled={save.isPending}
            className="bg-primary text-background rounded-full px-4 py-2 font-semibold"
          >
            {t('radio.save')}
          </button>
        </div>
      </form>
    </Sheet>
  );
};

export const AddStation: FC = () => {
  const { t } = useTranslation();
  const [adding, setAdding] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setAdding(true)}
        className="text-primary hover:bg-surface flex items-center gap-1 rounded-full px-2 py-1.5 text-sm font-semibold"
      >
        <Plus size={16} aria-hidden />
        {t('radio.add')}
      </button>
      {adding && <AddForm onClose={() => setAdding(false)} />}
    </>
  );
};
