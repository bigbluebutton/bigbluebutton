// Interface motion. On while the `bbbMotion` class is on <html>: the user's "animations" setting
// is on and the system does not ask for reduced motion. Durations and curves live here and
// reach the stylesheet as --bbb-duration-* and --bbb-ease-* properties.
import { getSettingsSingletonInstance } from '/imports/ui/services/settings';
import Session from '/imports/ui/services/storage/in-memory';
import './motion.css';

// View Transitions API: missing from this TypeScript version's DOM lib.
declare global {
  interface Document {
    startViewTransition?: (update: () => Promise<void> | void) => { finished: Promise<void> };
  }
}

// Milliseconds.
export const DURATIONS = {
  panelIn: 340,
  panelInFade: 272,
  panelInDelay: 40,
  panelOut: 240,
  panelOutFade: 168,
  layout: 300,
  layoutFade: 210,
  swap: 140,
  modalIn: 200,
  modalFade: 160,
  modalMove: 260,
  modalOut: 140,
  popoverIn: 160,
  popoverMove: 224,
  popoverOut: 100,
  toastIn: 338,
  toastOut: 180,
  toastCollapse: 260,
  tooltip: 120,
  tooltipDelay: 400,
  blob: 360,
  blobFade: 160,
  icon: 260,
  iconFade: 160,
  button: 200,
  ring: 1200,
  reorder: 300,
  tileIn: 260,
  tileOut: 220,
  tileSwap: 240,
  feed: 200,
  avatarIn: 320,
  freeze: 600,
  arrowIn: 320,
  presentationIn: 240,
  presentationOut: 150,
  slide: 360,
} as const;

export const EASE = {
  out: 'cubic-bezier(.2, 0, 0, 1)',
  in: 'cubic-bezier(.3, 0, 1, 1)',
  inOut: 'cubic-bezier(.4, 0, .2, 1)',
  // ~3% overshoot; browsers without linear() get `out`. CSS.supports is read guarded: this
  // module loads with the layout context, also where there is no CSS object (jsdom).
  spring: typeof CSS !== 'undefined' && typeof CSS.supports === 'function'
    && CSS.supports('animation-timing-function', 'linear(0, 1)')
    ? 'linear(0, 0.07, 0.226, 0.409, 0.583, 0.73, 0.844, 0.925, 0.979, 1.01, 1.026, 1.031, 1.03, '
      + '1.026, 1.02, 1.014, 1.01, 1.006, 1.003, 1.001, 1, 0.999, 0.999, 0.999, 0.999, 0.999, 1)'
    : 'cubic-bezier(.2, 0, 0, 1)',
} as const;

// After the layout is first computed, the room still settles (audio modal, cameras, plugins):
// nothing animates until then.
const READY_DELAY_MS = 1500;

const html = () => document.documentElement;

// One query for the page's life: its `matches` follows the system setting.
const reducedMotionQuery = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
const reducedMotion = () => !!reducedMotionQuery?.matches;

const animationsSetting = () => {
  const settings = getSettingsSingletonInstance();
  return settings?.application?.animations !== false;
};

export const isMotionEnabled = (): boolean => !reducedMotion() && animationsSetting();

export const isMotionReady = (): boolean => html().classList.contains('bbbMotionReady');

export const ms = (name: keyof typeof DURATIONS): number => (isMotionEnabled() ? DURATIONS[name] : 0);

const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

export const applyMotion = () => {
  const { style, classList } = html();
  classList.toggle('bbbMotion', isMotionEnabled());
  Object.entries(DURATIONS).forEach(([name, value]) => {
    style.setProperty(`--bbb-duration-${kebab(name)}`, `${value}ms`);
  });
  Object.entries(EASE).forEach(([name, value]) => style.setProperty(`--bbb-ease-${kebab(name)}`, value));
};

// The element a person last pressed, so what opens can grow from it.
let lastTrigger: { element: Element; at: number } | null = null;

// A pointer is held down: something is being dragged (a panel edge, the camera dock).
let held = false;
export const isPointerHeld = () => held;
const release = () => { held = false; };

const rememberTrigger = (event: PointerEvent) => {
  held = true;
  const target = event.target as Element | null;
  if (!target?.closest) return;
  lastTrigger = { element: target.closest('button, [role=button], a') ?? target, at: Date.now() };
};

const markReadyOnceLaidOut = (layoutReady: unknown) => {
  if (layoutReady !== true) return;
  Session.revokeObserver('layoutReady', markReadyOnceLaidOut);
  setTimeout(() => html().classList.add('bbbMotionReady'), READY_DELAY_MS);
};

let initialized = false;

export const initMotion = () => {
  applyMotion();
  if (initialized) return;
  initialized = true;
  reducedMotionQuery?.addEventListener('change', applyMotion);
  document.addEventListener('pointerdown', rememberTrigger, true);
  globalThis.addEventListener('pointerup', release, true);
  globalThis.addEventListener('pointercancel', release, true);
  Session.registerObserver('layoutReady', markReadyOnceLaidOut);
};

// transform-origin, in the opening element's own box, of the trigger's center; null when
// nothing was pressed in the last moment (opened by keyboard or by code).
export const originFromTrigger = (opening: HTMLElement): string | null => {
  if (!lastTrigger || Date.now() - lastTrigger.at > 1500 || !lastTrigger.element.isConnected) return null;
  const trigger = lastTrigger.element.getBoundingClientRect();
  const box = opening.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  const x = trigger.left + trigger.width / 2 - box.left;
  const y = trigger.top + trigger.height / 2 - box.top;
  return `${Math.round(x)}px ${Math.round(y)}px`;
};

let running: Promise<void> = Promise.resolve();

// Runs `apply` inside a View Transition tagged `kind` (html[data-bbb-vt], motion.css), or plainly
// without motion. `done` resolves when the new state is on screen; the result, when it ends.
export const viewTransition = (
  kind: string,
  apply: () => void,
  done: () => Promise<void>,
): Promise<void> => {
  if (!isMotionEnabled() || !isMotionReady() || !document.startViewTransition) {
    apply();
    return Promise.resolve();
  }
  const root = document.documentElement;
  root.dataset.bbbVt = kind;
  const finished = document.startViewTransition(async () => {
    apply();
    await done();
  }).finished.finally(() => {
    if (root.dataset.bbbVt === kind) delete root.dataset.bbbVt;
  });
  running = finished.catch(() => {});
  return finished;
};

// Resolves once no View Transition is on screen: anything animated while one runs plays hidden
// under its snapshot.
export const viewTransitionDone = (): Promise<void> => running;
