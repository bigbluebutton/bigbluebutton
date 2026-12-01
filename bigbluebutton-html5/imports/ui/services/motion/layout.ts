// Layout changes animated with View Transitions. The layout engine computes absolute pixels in
// JS, so the before and after states are only known around a dispatch: only discrete actions
// (a click opens a panel, the layout changes) animate, never resize, drag or computed outputs.
import { flushSync } from 'react-dom';
import { isMotionEnabled, isMotionReady, viewTransition } from '.';

type Action = { type: string; value?: unknown };
type Dispatch = (action: Action) => void;
type LayoutState = { input: { sidebarContent: { isOpen: boolean; sidebarContentPanel: string } } };

const DISCRETE = new Set([
  'setSidebarContentIsOpen',
  'setSidebarcontentPanel',
  'setSidebarContentAuxiliaryIsOpen',
  'setSidebarcontentAuxiliaryPanel',
  'setSidebarNavigationIsOpen',
  'setPresentationIsOpen',
  'setLayoutType',
  'setCameraDockPosition',
  'focusedId',
]);

// The kind decides the curves and durations (motion.css, html[data-bbb-vt]).
const kindOf = (actions: Action[], state: LayoutState) => {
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
const settle = () => new Promise<void>((resolve) => {
  const started = Date.now();
  let ticks = 10;
  const tick = () => {
    ticks -= 1;
    if (ticks > 0 || (whiteboardPending() && Date.now() - started < WHITEBOARD_WAIT_MS)) {
      setTimeout(tick, 8);
    } else {
      resolve();
    }
  };
  tick();
});

const wrapLayoutDispatch = (
  dispatch: Dispatch,
  getState: () => LayoutState,
): Dispatch => {
  let queue: Action[] = [];
  let running = false;

  const run = () => {
    const actions = queue;
    queue = [];
    const kind = kindOf(actions, getState());
    if (!kind) {
      actions.forEach(dispatch);
      running = false;
      return;
    }
    viewTransition(kind, () => flushSync(() => actions.forEach(dispatch)), settle).finally(() => {
      running = false;
      if (queue.length) run();
    });
  };

  return (action: Action) => {
    const animate = DISCRETE.has(action.type) && isMotionEnabled() && isMotionReady()
      && !!document.startViewTransition;
    // Anything else goes straight through, unless a transition is collecting or running:
    // then it waits its turn, so actions keep their order.
    if (!animate && !queue.length && !running) {
      dispatch(action);
      return;
    }
    if (!animate) {
      if (running) dispatch(action);
      else queue.push(action);
      return;
    }
    queue.push(action);
    if (queue.length === 1 && !running) {
      running = true;
      // Callers dispatch several actions in a row (open + panel): one transition for all.
      queueMicrotask(run);
    }
  };
};

export default wrapLayoutDispatch;
