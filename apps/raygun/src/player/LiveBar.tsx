import { useEffect, useState } from 'react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { useLiveStation } from './liveStation';
import { sendControl, usePlayerSelect, useUpNext } from './usePlayback';

const Countdown: FC<{ delay: number }> = ({ delay }) => {
  const { t } = useTranslation();
  const [left, setLeft] = useState(Math.ceil(delay / 1000));
  useEffect(() => {
    const end = Date.now() + delay;
    const timer = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      setLeft(remaining);
      if (!remaining) clearInterval(timer);
    }, 500);
    return () => clearInterval(timer);
  }, [delay]);
  return <span>{left ? t('radio.retryIn', { seconds: left }) : t('radio.reconnecting')}</span>;
};

const Recovery: FC = () => {
  const { t } = useTranslation();
  const { id, delay, failed } = usePlayerSelect((state) => ({
    id: state?.currentItemId,
    delay: state?.reconnectAfterMs,
    failed: state?.status === 'error',
  }));
  const next = useUpNext()[0];
  if (!id) return null;
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"
      onClick={(event) => event.stopPropagation()}
    >
      {failed ? (
        <span role="status">{t('radio.dropped')}</span>
      ) : delay ? (
        <Countdown key={id + delay} delay={delay} />
      ) : (
        <span role="status">{t('radio.reconnecting')}</span>
      )}
      <button
        type="button"
        className="text-primary py-1 font-semibold hover:underline"
        onClick={() => void sendControl({ type: 'playItem', itemId: id })}
      >
        {t('radio.retryNow')}
      </button>
      {next && (
        <button
          type="button"
          className="text-primary py-1 font-semibold hover:underline"
          onClick={() => void sendControl({ type: 'next' })}
        >
          {t(next.source.kind === 'station' ? 'radio.nextStation' : 'radio.next')}
        </button>
      )}
    </div>
  );
};

/** In place of the seek bar while a station plays: a red "Live", and a note while it reconnects. */
export const LiveBar: FC<{ variant: 'sheet' | 'bar'; className?: string }> = ({
  variant,
  className = '',
}) => {
  const { t } = useTranslation();
  const station = useLiveStation();
  const failed = usePlayerSelect((state) => state?.live && state.status === 'error');
  return (
    <div
      data-testid="live-bar"
      className={`text-muted flex min-w-0 items-center gap-2 text-xs ${
        variant === 'bar' ? 'flex-1' : 'w-full justify-center py-1'
      } ${className}`}
    >
      <span className="rounded-md bg-red-600 px-1.5 py-0.5 text-3xs font-bold tracking-wide text-white uppercase">
        {t('radio.liveBadge')}
      </span>
      {variant === 'bar' && <span className="h-px min-w-0 flex-1 bg-current opacity-30" />}
      {(station.reconnecting || failed) && <Recovery />}
    </div>
  );
};
