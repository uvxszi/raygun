import { CheckCheck } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { TFunction } from 'i18next';

import { withSelect } from '../select/withSelect';
import type { MenuItem } from '../shell/contextMenuStore';
import { showToast } from '../shell/toastStore';

/** Something items of a Home row can have done to them: the picked ones, or one from its ⋮. */
export type PickAction = {
  label: string;
  icon: LucideIcon;
  /** Asked first, in the bar or the menu (taking things out of the library). */
  confirm?: string;
  /** Does it; what it did, said in a toast. */
  run: () => Promise<string | null>;
};

/** An action as a line of an item's ⋮ menu; what it did, or why it couldn't, in a toast. */
export const pickMenuItem = (action: PickAction): MenuItem => ({
  label: action.label,
  icon: action.icon,
  confirm: action.confirm,
  onSelect: () =>
    void action.run().then(
      (message) => {
        if (message) showToast(message);
      },
      (error: unknown) => showToast(error instanceof Error ? error.message : String(error)),
    ),
});

/** A row's ⋯ menu with Select all first (picking starts there too); none once all are picked. */
export const withSelectAll = (
  items: MenuItem[],
  t: TFunction,
  onSelectAll: (() => void) | null,
): MenuItem[] =>
  withSelect(items, t, onSelectAll, { label: t('bulk.selectAll'), icon: CheckCheck });
