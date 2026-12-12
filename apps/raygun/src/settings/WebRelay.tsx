import { commands } from '@raygun/bindings';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { FC } from 'react';
import { useTranslation } from 'react-i18next';

import { isWebBuild } from '../lib/webBuild';
import { builtInRelay, relayAddressOf, relayChoice, setRelayChoice } from '../web/extensions/relay';
import type { RelayChoice } from '../web/extensions/relay';
import { PrefSwitch, PrefText } from './prefs';

/**
 * Raygun on the web's relay for sources (docs/WEB.md "Relay"): whether to use one, and an address
 * of the person's own instead of the one the page was built with. Kept in this browser only.
 */
export const WebRelay: FC = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState<RelayChoice>(relayChoice);
  if (!isWebBuild()) return null;
  const builtIn = builtInRelay();
  const save = (next: RelayChoice) => {
    setRelayChoice(next);
    setChoice(next);
    // Sources start again with the relay (or without it), and the catalogue says what runs now.
    void commands.extensionsReload().finally(() => void queryClient.invalidateQueries());
  };
  return (
    <>
      <PrefSwitch
        title={t('settings.webRelay.use')}
        summary={t('settings.webRelay.hint')}
        checked={choice.on}
        onChange={(on) => save({ ...choice, on })}
      />
      <PrefText
        title={t('settings.webRelay.address')}
        summary={t('settings.webRelay.addressHint')}
        value={choice.address}
        placeholder={builtIn ?? t('settings.webRelay.none')}
        disabled={!choice.on}
        check={(text) =>
          text === '' || relayAddressOf(text) ? null : t('settings.webRelay.invalid')
        }
        onChange={(address) => save({ ...choice, address })}
      />
    </>
  );
};
