import { OverflowMenuEntry } from './types';

export const isSeparatorEntry = (entry: OverflowMenuEntry) => 'isSeparator' in entry && !!entry.isSeparator;

// Text rows (no onClick) are not actionable, but they still count as menu entries.
export const isActionableEntry = (entry: OverflowMenuEntry) => (
  !isSeparatorEntry(entry) && 'onClick' in entry && typeof entry.onClick === 'function'
);

export const normalizeSeparators = (entries: OverflowMenuEntry[]): OverflowMenuEntry[] => {
  const result: OverflowMenuEntry[] = [];
  entries.forEach((entry) => {
    const previous = result[result.length - 1];
    if (isSeparatorEntry(entry) && (!previous || isSeparatorEntry(previous))) return;
    result.push(entry);
  });
  while (result.length && isSeparatorEntry(result[result.length - 1])) result.pop();
  return result;
};
