import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { useLiveStation } from './liveStation';

/** In place of the seek bar while a station plays: a red "Live", and a note while it reconnects. */
export const LiveBar: FC<{ variant: 'sheet' | 'bar'; className?: string }> = ({
  variant,
  className = '',
}) => {
  const { t } = useTranslation();
  const station = useLiveStation();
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
      {station.reconnecting && <span role="status">{t('radio.reconnecting')}</span>}
    </div>
  );
};
