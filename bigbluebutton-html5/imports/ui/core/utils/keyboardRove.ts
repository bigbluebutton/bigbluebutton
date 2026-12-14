import React from 'react';
import logger from '/imports/startup/client/logger';
import KEYS from '/imports/utils/keys';

const TOOLBAR_SELECTOR = '.bbb-user-list-item__toolbar';
const ENABLED_ACTIONS_SELECTOR = 'button:not(:disabled)';

const getEnabledActions = (row: HTMLElement) => Array.from(
  row.querySelectorAll<HTMLElement>(`${TOOLBAR_SELECTOR} ${ENABLED_ACTIONS_SELECTOR}`),
);

// The toolbar sits at the inline end of the row: the arrow that points to it
// depends on the text direction.
const getEnterActionsKey = (row: HTMLElement) => (
  getComputedStyle(row).direction === 'rtl' ? KEYS.ARROW_LEFT : KEYS.ARROW_RIGHT
);

const roveBuilder = (
  selectedRef: React.MutableRefObject<HTMLElement | null>,
  prefixId: string,
) => (ev: React.KeyboardEvent<HTMLElement>) => {
  // Keys that come from anything else (the open options menu, a modal, an input)
  // are not ours to handle, even though React bubbles them through portals.
  const target = ev.target as HTMLElement;
  const isList = target === ev.currentTarget;
  const isRow = !isList && target.id?.startsWith(`${prefixId}-`);
  const row = target.closest?.<HTMLElement>(`[id^="${prefixId}-"]`) ?? null;
  const isAction = !isList && !isRow && !!row
    && !!target.closest?.(`${TOOLBAR_SELECTOR} button`)
    && ev.currentTarget.contains(target);
  if (!isList && !isRow && !isAction) return;

  const handled = () => {
    ev.preventDefault();
    ev.stopPropagation();
  };

  const focusRow = (el: HTMLElement) => {
    /* eslint-disable no-param-reassign */
    selectedRef.current = el;
    el.focus();
  };

  if (isRow) selectedRef.current = target;

  if (isAction && row) {
    // Space and Enter belong to the button itself.
    if (ev.key === KEYS.ESCAPE) {
      handled();
      focusRow(row);
      return;
    }

    const isForward = ev.key === getEnterActionsKey(row);
    const isBackward = ev.key === (getEnterActionsKey(row) === KEYS.ARROW_RIGHT
      ? KEYS.ARROW_LEFT : KEYS.ARROW_RIGHT);
    if (isForward || isBackward) {
      handled();
      const actions = getEnabledActions(row);
      const nextAction = actions[actions.indexOf(target.closest<HTMLElement>('button')!)
        + (isForward ? 1 : -1)];
      if (nextAction) {
        nextAction.focus();
      } else if (isBackward) {
        focusRow(row);
      }
      return;
    }

    if (ev.key !== KEYS.ARROW_DOWN && ev.key !== KEYS.ARROW_UP) return;
    selectedRef.current = row;
  } else if (isRow && ev.key === getEnterActionsKey(target)) {
    handled();
    getEnabledActions(target)[0]?.focus();
    return;
  }

  const isActionKey = ev.key === KEYS.ENTER || ev.key === KEYS.SPACE;
  const isInitialArrowDown = ev.key === KEYS.ARROW_DOWN && selectedRef.current !== document.activeElement
    && !isAction;
  if (isActionKey || isInitialArrowDown) {
    handled();
    if (selectedRef.current && (selectedRef.current === document.activeElement)) {
      selectedRef.current.click();
    } else {
      const userItem = document.getElementById(`${prefixId}-0`);
      if (userItem) {
        focusRow(userItem);
      }
    }
    return;
  }

  if (ev.key === KEYS.ARROW_DOWN || ev.key === KEYS.ARROW_UP) {
    handled();
    const sum = ev.key === KEYS.ARROW_DOWN ? 1 : -1;
    const el = selectedRef.current;
    if (el) {
      try {
        const currentId = Number.parseInt(el.id.split('-')[2], 10);
        if (Number.isNaN(currentId)) throw new Error('Invalid ID format');

        const nextId = currentId + sum;
        if (nextId < 0) return; // Prevent negative indices

        const nextEl = document.getElementById(`${prefixId}-${nextId}`);
        if (nextEl) {
          focusRow(nextEl);
        }
      } catch (error) {
        logger.error('Navigation error:', error);
      }
    }
  }
};

export default roveBuilder;
