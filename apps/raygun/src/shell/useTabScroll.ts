import { useLayoutEffect, useRef } from 'react';

import { useDragScroll } from './useDragScroll';

/** Reveal a selected tab on navigation and resize without scrolling the page vertically. */
export const useTabScroll = (active: string) => {
  const rowRef = useRef<HTMLElement>(null);
  const drag = useDragScroll(rowRef);
  useLayoutEffect(() => {
    const row = rowRef.current;
    const selected = row?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!row || !selected) return;
    const reveal = () => {
      if (row.scrollWidth <= row.clientWidth) return;
      const tab = selected.getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      if (tab.left < bounds.left || tab.right > bounds.right) {
        row.scrollLeft += tab.left - bounds.left + (tab.width - bounds.width) / 2;
      }
    };
    reveal();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reveal);
    observer.observe(row);
    observer.observe(selected);
    return () => observer.disconnect();
  }, [active]);
  return drag;
};
