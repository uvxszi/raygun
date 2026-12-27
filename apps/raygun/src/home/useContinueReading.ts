import { commands } from '@raygun/bindings';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { unwrapResult } from '../lib/commandResult';
import { useMangaLibrary } from '../manga/useManga';

/** Most titles in Continue reading. */
const CONTINUE_READING = 12;

export const CONTINUE_READING_KEY = ['continueReading'];

/**
 * Comics and books read lately, newest first (Rust leaves out the ones taken out of the row until
 * they're read again). Asked again whenever either library changes.
 */
export const useContinueReading = () => {
  const manga = useMangaLibrary('manga');
  const novels = useMangaLibrary('novel');
  return useQuery({
    queryKey: [...CONTINUE_READING_KEY, manga.dataUpdatedAt, novels.dataUpdatedAt],
    queryFn: () => unwrapResult(commands.continueReading(CONTINUE_READING)),
    placeholderData: keepPreviousData,
  });
};
