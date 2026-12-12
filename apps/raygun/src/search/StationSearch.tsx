import { Link } from '@tanstack/react-router';
import { Radio } from 'lucide-react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { StationResults } from '../radio/StationResults';

/**
 * Search → Audio → Stations: every radio directory's stations named or tagged so; before anything
 * is typed, the most voted for, with the way to browse radio by country, language and tag.
 */
export const StationSearch: FC<{ query: string }> = ({ query }) => {
  const { t } = useTranslation();
  const wanted = query.trim();
  return (
    <div data-testid="station-search" className="flex flex-col gap-4">
      {wanted ? (
        <StationResults list="search" value={wanted} label={t('radio.results')} />
      ) : (
        <>
          <Link
            to="/radio"
            className="bg-surface flex items-center gap-2 self-start rounded-full px-4 py-1.5 text-sm font-medium"
          >
            <Radio aria-hidden size={16} />
            {t('radio.browse')}
          </Link>
          <h2 className="font-bold">{t('radio.tabs.top')}</h2>
          <StationResults list="votes" label={t('radio.tabs.top')} />
        </>
      )}
    </div>
  );
};
