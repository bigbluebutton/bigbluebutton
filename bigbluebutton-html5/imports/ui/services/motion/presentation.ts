// Restoring the presentation and switching to another one both build the whiteboard from
// scratch (minimizing is a View Transition, layout.ts). The slide's box shows at once as a
// surface and the slide fades in over it once the whiteboard has it decoded and fitted.
import {
  WHITEBOARD_PAGE_SWAP_EVENT, WHITEBOARD_READY_EVENT,
} from '/imports/ui/components/whiteboard/events';
import {
  EASE, isMotionEnabled, isMotionReady, ms,
} from '.';

// Only a restore or a switch animates: the presentation also mounts on join, after screen
// sharing and on layout changes.
let toggled = { open: true, at: 0 };
export const notePresentationToggle = (open: boolean) => { toggled = { open, at: Date.now() }; };
export const restoredJustNow = () => toggled.open && Date.now() - toggled.at < 1000;

// A whiteboard that never says it is ready (failed mount, no slide) must not keep it hidden.
const READY_MAX_MS = 2500;

export const playPresentationIn = (container: HTMLElement | null, switched = false) => {
  if (!container || !isMotionEnabled() || !isMotionReady()) return;
  if (!switched && !restoredJustNow()) return;
  const { dataset } = container;
  dataset.motionLoading = '';
  const timing = { duration: ms('presentationIn'), easing: EASE.out };
  const slideBox = () => container.querySelector<HTMLElement>('#presentationInnerWrapper');
  // Restored, the slide's box is sized a few frames after the mount: it comes in once it has
  // its final size.
  const enter = () => {
    const box = slideBox();
    if (!('motionLoading' in dataset)) return;
    if (!box?.offsetWidth || !box.offsetHeight) {
      requestAnimationFrame(enter);
      return;
    }
    box.animate([{ opacity: 0, scale: '.98' }, { opacity: 1, scale: '1' }], timing);
  };
  if (!switched) enter();
  let timer: ReturnType<typeof setTimeout>;
  const reveal = () => {
    clearTimeout(timer);
    globalThis.removeEventListener(WHITEBOARD_READY_EVENT, reveal);
    const box = slideBox();
    const surface = box ? getComputedStyle(box).backgroundColor : '';
    delete dataset.motionLoading;
    if (!box) return;
    box.animate([{ backgroundColor: surface }, { backgroundColor: 'transparent' }], timing);
    [...Array.from(box.children), container.querySelector('#presentationToolbarWrapper')].forEach((el) => {
      el?.animate([{ opacity: 0 }, { opacity: 1 }], timing);
    });
  };
  globalThis.addEventListener(WHITEBOARD_READY_EVENT, reveal);
  timer = setTimeout(reveal, READY_MAX_MS);
};

// Next or previous slide, like a carousel: a copy of the old page slides out to one side while
// the new one slides in from the other, the side it comes from.
const onPageSwap = (event: Event) => {
  if (!isMotionEnabled() || !isMotionReady()) return;
  const { from, to } = (event as CustomEvent<{ from: number; to: number }>).detail;
  const canvas = document.querySelector<HTMLElement>('[data-test=presentationContainer] .tl-canvas');
  if (!canvas || !Number.isFinite(from) || from === to) return;
  const shift = (to > from ? 1 : -1) * canvas.getBoundingClientRect().width;
  const old = canvas.cloneNode(true) as HTMLElement;
  old.inert = true;
  old.style.pointerEvents = 'none';
  canvas.after(old);
  const timing = { duration: ms('slide'), easing: EASE.inOut };
  const remove = () => old.remove();
  old.animate([{ transform: 'none' }, { transform: `translateX(${-shift}px)` }], timing)
    .finished.then(remove, remove);
  canvas.animate([{ transform: `translateX(${shift}px)` }, { transform: 'none' }], timing);
};

globalThis.addEventListener(WHITEBOARD_PAGE_SWAP_EVENT, onPageSwap);
