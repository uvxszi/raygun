import type { SavedTrack } from '@raygun/bindings';
import type { FC, ReactNode } from 'react';

import { Artwork } from '../library/Artwork';
import { ArtistLinks } from '../music/ArtistLinks';
import { formatTime } from '../player/formatTime';
import { TrackMoreButton } from './TrackMoreButton';
import { fromSavedTrack } from './useCollections';
import { NowPlayingBars } from '../player/NowPlayingBars';
import { usePlayingMatch } from '../player/usePlayingMatch';
import { songCover } from '../library/coverTargets';
import { SongMarks } from '../music/SongMarks';
import { songReveal } from '../music/reveal';
import type { MenuItem } from '../shell/contextMenuStore';

type SavedTrackRowProps = {
  track: SavedTrack;
  onPlay: () => void;
  /** On a playlist page: lets the action sheet remove this item. */
  playlistItemId?: string;
  /** Replaces the more button, e.g. with reorder controls while editing. */
  actions?: ReactNode;
  /** The list's own lines at the end of the song's menu (Remove from Recently played). */
  listLines?: MenuItem[];
};

/** A favorite, playlist item or history entry. */
export const SavedTrackRow: FC<SavedTrackRowProps> = ({
  track,
  onPlay,
  playlistItemId,
  actions,
  listLines,
}) => {
  const playing = usePlayingMatch()(track);
  return (
    <div className="flex items-center" data-reveal={songReveal(track.title, track.artist)}>
      <button
        type="button"
        data-testid="saved-track-row"
        onClick={onPlay}
        // In a list whose rows are picked, a hold on it picks the row.
        data-pick-main=""
        className="flex h-14 min-w-0 flex-1 items-center gap-3 text-left"
      >
        <Artwork
          url={track.artworkUrl}
          fallback={songCover(track)}
          className="size-10 shrink-0 rounded"
          iconSize={18}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span
            className={`flex min-w-0 items-center gap-1.5 text-sm font-medium ${playing ? 'text-primary' : ''}`}
          >
            {playing && <NowPlayingBars playing={playing === 'playing'} />}
            <span className="truncate">{track.title}</span>
            <SongMarks title={track.title} artist={track.artist} />
          </span>
          <span className="text-muted block truncate text-xs">
            <ArtistLinks credit={track.artist} nested row />
            {track.album && <> · {track.album}</>}
          </span>
        </span>
        <span className="text-muted shrink-0 text-xs tabular-nums">
          {track.durationMs ? formatTime(track.durationMs) : ''}
        </span>
      </button>
      {actions ?? (
        <TrackMoreButton
          track={fromSavedTrack(track)}
          playlistItemId={playlistItemId}
          extras={{ onPlay, playlistItemId, listLines }}
        />
      )}
    </div>
  );
};
