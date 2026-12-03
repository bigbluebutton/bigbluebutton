// Layout changes animated with View Transitions. The layout engine computes absolute pixels in
// JS, so the before and after states are only known around a dispatch: only discrete actions
// (a click opens a panel, the layout changes) animate, never resize, drag or computed outputs.
// Minimizing the presentation is its own kind: only the presentation takes part and the page
// underneath stays live. Restoring is left to presentation.ts.
import { flushSync } from 'react-dom';
import logger from '/imports/startup/client/logger';
import { WHITEBOARD_FITTED_EVENT } from '/imports/ui/components/whiteboard/events';
import { isMotionEnabled, isMotionReady, viewTransition } from '.';
import { notePresentationToggle } from './presentation';
import { nameTiles } from './cameras';

type Action = { type: string; value?: unknown };
type Dispatch = (action: Action) => void;
type LayoutState = { input: { sidebarContent: { isOpen: boolean; sidebarContentPanel: string } } };

const DISCRETE = new Set([
  'setSidebarContentIsOpen',
  'setSidebarcontentPanel',
  'setSidebarContentAuxiliaryIsOpen',
  'setSidebarcontentAuxiliaryPanel',
  'setSidebarNavigationIsOpen',
  'setLayoutType',
  'setCameraDockPosition',
  'focusedId',
]);

// The kind decides the curves and durations (motion.css, html[data-bbb-vt]).
const minimizes = (a: Action) => a.type === 'setPresentationIsOpen' && a.value === false;

const kindOf = (actions: Action[], state: LayoutState) => {
  if (actions.some(minimizes)) return 'presentation-out';
  const { isOpen, sidebarContentPanel } = state.input.sidebarContent;
  const open = actions.find((a) => a.type === 'setSidebarContentIsOpen');
  const panel = actions.find((a) => a.type === 'setSidebarcontentPanel');
  if (open && open.value !== isOpen) return open.value ? 'panel-open' : 'panel-close';
  if (panel && panel.value !== sidebarContentPanel) return isOpen ? 'panel-switch' : 'panel-open';
  if (actions.every((a) => a.type.startsWith('setSidebar'))) return null;
  return 'layout';
};

// The engine derives its output in effects after the input renders, the camera grid takes one
// more pass and the whiteboard refits the slide after that: ~80ms before the new state is
// captured (less and the slide shows a blank band mid-transition).
// A presentation coming back mounts its whiteboard a moment later: wait for it (up to 600ms),
// or the new state is captured blank and the slide pops in after the transition.
const WHITEBOARD_WAIT_MS = 600;
const whiteboardPending = () => {
  const presentation = document.querySelector('[data-test=presentationContainer]');
  return !!presentation && !presentation.querySelector('.tl-canvas');
};
// A resized presentation refits its slide a few frames later: wait for it (up to 400ms), or the
// new state is captured with the slide at its old scale and it jumps after the transition.
const REFIT_WAIT_MS = 400;
const presentationBox = () => {
  const box = document.querySelector('[data-test=presentationContainer]')?.getBoundingClientRect();
  return box ? `${Math.round(box.width)}x${Math.round(box.height)}` : '';
};
const settle = (boxBefore: string) => new Promise<void>((resolve) => {
  const started = Date.now();
  let ticks = 10;
  // The layout can reach the presentation in more than one pass: the refit that counts is the
  // one made at its current size.
  let refittedAt = '';
  const onRefit = () => { refittedAt = presentationBox(); };
  globalThis.addEventListener(WHITEBOARD_FITTED_EVENT, onRefit);
  const refitPending = () => {
    const now = presentationBox();
    return !!boxBefore && now !== boxBefore && now !== refittedAt
      && Date.now() - started < REFIT_WAIT_MS;
  };
  const tick = () => {
    ticks -= 1;
    if (ticks > 0 || (whiteboardPending() && Date.now() - started < WHITEBOARD_WAIT_MS)
      || refitPending()) {
      setTimeout(tick, 8);
    } else {
      globalThis.removeEventListener(WHITEBOARD_FITTED_EVENT, onRefit);
      resolve();
    }
  };
  tick();
});

type Queued = { action: Action; animate: boolean };

const wrapLayoutDispatch = (
  dispatch: Dispatch,
  getState: () => LayoutState,
): Dispatch => {
  // Actions not applied yet, in dispatch order: the ones that animate and everything dispatched
  // after them.
  let queue: Queued[] = [];
  // A transition is collecting, capturing the old state or on screen.
  let running = false;
  // The running transition's batch is not applied yet (the old state is being captured).
  let unapplied = false;

  const run = () => {
    const batch = queue;
    queue = [];
    const animated = batch.filter((q) => q.animate).map((q) => q.action);
    const kind = animated.length ? kindOf(animated, getState()) : null;
    if (!kind) {
      batch.forEach((q) => dispatch(q.action));
      running = false;
      return;
    }
    const apply = () => {
      // Cleared first: a batch that throws midway is not applied twice.
      unapplied = false;
      batch.forEach((q) => dispatch(q.action));
      // What came in while the old state was captured follows the batch, up to the next action
      // that animates: that one waits for its own transition.
      while (queue.length && !queue[0].animate) dispatch((queue.shift() as Queued).action);
    };
    const boxBefore = presentationBox();
    const done = kind === 'presentation-out' ? () => Promise.resolve() : () => settle(boxBefore);
    const unname = kind === 'presentation-out' ? () => {} : nameTiles();
    unapplied = true;
    let transition: Promise<void>;
    try {
      transition = viewTransition(kind, () => flushSync(apply), done);
    } catch (error) {
      // A synchronous throw must still reach the finally below, or the queue stays stuck.
      transition = Promise.reject(error);
    }
    transition
      .catch((error) => {
        logger.warn({ logCode: 'layout_view_transition_failed' }, `Layout transition failed: ${error}`);
      })
      .finally(() => {
        // A batch the transition never applied still has to land.
        if (unapplied) apply();
        unname();
        if (queue.length) run();
        else running = false;
      });
  };

  return (action: Action) => {
    if (action.type === 'setPresentationIsOpen') notePresentationToggle(action.value === true);
    const animate = (DISCRETE.has(action.type) || minimizes(action)) && isMotionEnabled() && isMotionReady()
      && !!document.startViewTransition;
    // Anything else goes straight through unless something waits before it, so actions keep
    // their order.
    if (!animate && !queue.length && !unapplied) {
      dispatch(action);
      return;
    }
    queue.push({ action, animate });
    if (!running) {
      running = true;
      // Callers dispatch several actions in a row (open + panel): one transition for all.
      queueMicrotask(run);
    }
  };
};

export default wrapLayoutDispatch;
