import { useEffect } from 'react';
import type { Awareness } from 'y-protocols/awareness';
import type { Doc } from 'yjs';
import {
  CURSOR_USER_ID_ATTRIBUTE,
  SCROLL_FIELD,
  ScrollState,
  VIEWER_FIELD,
  getFollowTarget,
} from './presence';

const EDITOR_SELECTOR = '.bn-editor';
const BLOCK_SELECTOR = '.bn-block-outer[data-id]';
// ms
const SCROLL_PUBLISH_INTERVAL = 150;
const FOLLOW_SYNC_DELAY = 30;
// Input in the editor that means the user took over the scrolling.
const TAKE_OVER_EVENTS = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

const escapeAttributeValue = (value: string) => (
  window.CSS?.escape ? window.CSS.escape(value) : value.replace(/["\\]/g, '\\$&')
);

/** Where the editor is scrolled to, anchored to the deepest block at its top edge. */
export const readScrollState = (scroller: HTMLElement): ScrollState => {
  const top = scroller.getBoundingClientRect().top + 1;
  const maxScrollTop = scroller.scrollHeight - scroller.clientHeight;
  const ratio = maxScrollTop > 0 ? clamp(scroller.scrollTop / maxScrollTop, 0, 1) : 0;

  let anchor: HTMLElement | null = null;
  let anchorRect: DOMRect | null = null;
  // In document order: a block comes before the blocks nested in it
  const blocks = scroller.querySelectorAll<HTMLElement>(BLOCK_SELECTOR);
  for (let i = 0; i < blocks.length; i += 1) {
    const rect = blocks[i].getBoundingClientRect();
    if (rect.top > top) {
      // below the top edge, as is every block after it
      if (!anchor) {
        anchor = blocks[i];
        anchorRect = rect;
      }
      break;
    }
    if (rect.bottom > top) {
      anchor = blocks[i];
      anchorRect = rect;
    }
  }

  if (!anchor || !anchorRect || anchorRect.height <= 0) {
    return { blockId: null, offset: 0, ratio };
  }
  return {
    blockId: anchor.getAttribute('data-id'),
    offset: clamp((top - anchorRect.top) / anchorRect.height, 0, 1),
    ratio,
  };
};

const scrollTo = (scroller: HTMLElement, top: number) => {
  const maxScrollTop = Math.max(scroller.scrollHeight - scroller.clientHeight, 0);
  const target = clamp(top, 0, maxScrollTop);
  if (Math.abs(target - scroller.scrollTop) < 2) return;
  scroller.scrollTo({ top: target, behavior: 'smooth' });
};

/** Scrolls the editor to the position another client published. */
export const applyScrollState = (scroller: HTMLElement, state: ScrollState) => {
  const block = state.blockId
    ? scroller.querySelector<HTMLElement>(`.bn-block-outer[data-id="${escapeAttributeValue(state.blockId)}"]`)
    : null;
  if (!block) {
    scrollTo(scroller, state.ratio * (scroller.scrollHeight - scroller.clientHeight));
    return;
  }
  const scrollerRect = scroller.getBoundingClientRect();
  const blockRect = block.getBoundingClientRect();
  scrollTo(
    scroller,
    scroller.scrollTop + (blockRect.top - scrollerRect.top) + state.offset * blockRect.height,
  );
};

/**
 * Brings a user's collaboration cursor into view, if the editor shows one.
 * Returns whether it does.
 */
export const scrollCursorIntoView = (scroller: HTMLElement, userId: string): boolean => {
  const cursor = scroller.querySelector<HTMLElement>(
    `[${CURSOR_USER_ID_ATTRIBUTE}="${escapeAttributeValue(userId)}"]`,
  );
  if (!cursor) return false;
  const scrollerRect = scroller.getBoundingClientRect();
  const cursorRect = cursor.getBoundingClientRect();
  // Keep the cursor clear of the edges, so the lines around it are readable
  const margin = Math.min(64, scrollerRect.height / 4);
  const isInView = cursorRect.top >= scrollerRect.top + margin
    && cursorRect.bottom <= scrollerRect.bottom - margin;
  if (!isInView) {
    scrollTo(
      scroller,
      scroller.scrollTop + (cursorRect.top - scrollerRect.top) - scrollerRect.height / 3,
    );
  }
  return true;
};

const isInsideEditor = (target: EventTarget | null) => (
  target instanceof Element && target.closest(EDITOR_SELECTOR) !== null
);

interface PublishPresenceOptions {
  awareness: Awareness | null;
  ydoc: Doc;
  userId: string;
  /** Whether the notes are on this user's screen. */
  isVisible: boolean;
  /** Element the editor is rendered in; it outlives the editor's own view. */
  wrapper: HTMLElement | null;
  getScroller: () => HTMLElement | null;
}

/** Tells the other clients that this user is viewing the notes, and where. */
export const usePublishPresence = ({
  awareness, ydoc, userId, isVisible, wrapper, getScroller,
}: PublishPresenceOptions) => {
  useEffect(() => {
    if (!awareness || !userId) return;
    const viewer = { userId, viewing: isVisible };
    if (awareness.getLocalState() === null) {
      awareness.setLocalState({ [VIEWER_FIELD]: viewer });
    } else {
      awareness.setLocalStateField(VIEWER_FIELD, viewer);
    }
  }, [awareness, userId, isVisible]);

  useEffect(() => {
    if (!awareness || !wrapper || !isVisible) return undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let published = '';

    const publish = () => {
      timeout = undefined;
      const scroller = getScroller();
      if (!scroller || awareness.getLocalState() === null) return;
      const state = readScrollState(scroller);
      const serialized = JSON.stringify(state);
      if (serialized === published) return;
      published = serialized;
      awareness.setLocalStateField(SCROLL_FIELD, state);
    };
    const schedule = () => {
      if (timeout === undefined) timeout = setTimeout(publish, SCROLL_PUBLISH_INTERVAL);
    };
    const handleScroll = (event: Event) => {
      if (event.target === getScroller()) schedule();
    };

    schedule();
    // 'scroll' does not bubble: capture it on the way down to the editor
    wrapper.addEventListener('scroll', handleScroll, true);
    // An edit above the viewport moves what is at its top without a scroll
    ydoc.on('update', schedule);
    return () => {
      wrapper.removeEventListener('scroll', handleScroll, true);
      ydoc.off('update', schedule);
      if (timeout !== undefined) clearTimeout(timeout);
    };
  }, [awareness, ydoc, wrapper, isVisible, getScroller]);
};

interface FollowUserOptions {
  awareness: Awareness | null;
  ydoc: Doc;
  followedUserId: string | null;
  stopFollowing: () => void;
  wrapper: HTMLElement | null;
  getScroller: () => HTMLElement | null;
}

/**
 * Keeps the followed user's cursor in view. A user without a cursor (reading,
 * or read-only) is followed by their scroll position instead. Scrolling,
 * clicking or typing in the editor stops following.
 */
export const useFollowUser = ({
  awareness, ydoc, followedUserId, stopFollowing, wrapper, getScroller,
}: FollowUserOptions) => {
  useEffect(() => {
    if (!awareness || !followedUserId || !wrapper) return undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;

    const sync = () => {
      timeout = undefined;
      const scroller = getScroller();
      if (!scroller) return;
      const target = getFollowTarget(awareness, followedUserId);
      if (!target) return;
      if (target.hasCursor && scrollCursorIntoView(scroller, followedUserId)) return;
      if (target.scroll) applyScrollState(scroller, target.scroll);
    };
    // Deferred, so the editor has rendered the cursors of this awareness change
    const schedule = () => {
      if (timeout === undefined) timeout = setTimeout(sync, FOLLOW_SYNC_DELAY);
    };
    const handleTakeOver = (event: Event) => {
      if (isInsideEditor(event.target)) stopFollowing();
    };

    schedule();
    awareness.on('change', schedule);
    ydoc.on('update', schedule);
    TAKE_OVER_EVENTS.forEach((type) => {
      wrapper.addEventListener(type, handleTakeOver, { capture: true, passive: true });
    });
    return () => {
      awareness.off('change', schedule);
      ydoc.off('update', schedule);
      TAKE_OVER_EVENTS.forEach((type) => {
        wrapper.removeEventListener(type, handleTakeOver, { capture: true });
      });
      if (timeout !== undefined) clearTimeout(timeout);
    };
  }, [awareness, ydoc, followedUserId, stopFollowing, wrapper, getScroller]);
};
