// Camera grid motion: tiles glide to new places (FLIP) when cameras join, leave or reorder, a new
// tile grows in, a camera turning off or on hands over between its video and the avatar, and
// paging slides the whole page like a carousel (View Transition).
import {
  EASE, isMotionEnabled, isMotionReady, isPointerHeld, ms, viewTransition, viewTransitionDone,
} from '.';
import { restoredJustNow } from './presentation';

type Rects = Map<string, DOMRect>;
const TILE = '[data-motion-key]';
const ARROW = '[data-motion-arrow]';
const arrowKey = (el: HTMLElement) => `arrow:${el.dataset.motionArrow}`;
const MOVE = 'tile-move';

const keyOf = (el: HTMLElement) => el.dataset.motionKey as string;
const paging = () => (document.documentElement.dataset.bbbVt ?? '').startsWith('page');

const invert = (from: DOMRect, to: DOMRect) => (
  `translate(${from.left - to.left}px, ${from.top - to.top}px) `
  + `scale(${from.width / (to.width || 1)}, ${from.height / (to.height || 1)})`
);

const moved = (a: DOMRect, b: DOMRect) => (
  Math.abs(a.left - b.left) > 1 || Math.abs(a.top - b.top) > 1
  || Math.abs(a.width - b.width) > 1 || Math.abs(a.height - b.height) > 1
);

let unpainted: Rects | null = null;

// Where each tile is on screen now, a running glide included. Dragging a panel edge or the dock
// resizes the grid at every step: a glide per step lags and wobbles, so tiles follow the size
// directly and glide only when the grid rearranges (`reflow`: its columns change).
export const measureTiles = (grid: HTMLElement | null, reflow = false): Rects | null => {
  if ((isPointerHeld() && !reflow) || paging() || !isMotionEnabled() || !isMotionReady()) return null;
  const rects: Rects = new Map();
  // No grid yet (first camera): every tile is new and grows in.
  if (!grid) return rects;
  // Updates before a paint (the grid re-fits right after a tile comes in) are one change: tiles
  // move from where they were last painted, not from a layout nobody saw.
  if (unpainted) return unpainted;
  unpainted = rects;
  requestAnimationFrame(() => { unpainted = null; });
  parting.clear();
  grid.parentElement?.querySelectorAll<HTMLElement>(ARROW).forEach((arrow) => {
    rects.set(arrowKey(arrow), arrow.getBoundingClientRect());
  });
  grid.querySelectorAll<HTMLElement>(TILE).forEach((el) => {
    rects.set(keyOf(el), el.getBoundingClientRect());
    if (el.dataset.motionUser) {
      parting.set(keyOf(el), { el, frames: Array.from(el.querySelectorAll('video')).map(still) });
    }
  });
  return rects;
};

// A tile that leaves is gone before it can animate, so it leaves as its own removed element,
// each video swapped for the frame it showed when measured (a removed video goes black).
type Part = { el: HTMLElement; frames: HTMLCanvasElement[] };
const parting = new Map<string, Part>();

const still = (video: HTMLVideoElement) => {
  const frame = document.createElement('canvas');
  frame.width = video.videoWidth;
  frame.height = video.videoHeight;
  try {
    frame.getContext('2d')?.drawImage(video, 0, 0);
  } catch {
    // Not drawable yet: the frame stays blank.
  }
  const css = getComputedStyle(video);
  frame.className = video.className;
  Object.assign(frame.style, {
    width: css.width, height: css.height, objectFit: css.objectFit, transform: css.transform,
  });
  return frame;
};

const ghost = (part: Part, rect: DOMRect) => {
  const { el, frames } = part;
  el.querySelectorAll('video').forEach((video, i) => { if (frames[i]) video.replaceWith(frames[i]); });
  // Inside the dock, so it stacks with the tiles whatever the layout puts above the dock.
  const dock = document.getElementById('cameraDock') ?? document.body;
  const base = dock.getBoundingClientRect();
  Object.assign(el.style, {
    position: 'absolute',
    left: `${rect.left - base.left - dock.clientLeft}px`,
    top: `${rect.top - base.top - dock.clientTop}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    margin: '0',
    transformOrigin: '0 0',
    pointerEvents: 'none',
  });
  el.removeAttribute('data-motion-key');
  el.inert = true;
  dock.append(el);
  return el;
};

// A camera that turns on connects for a moment: its avatar stays until the first frame.
const FIRST_FRAME_MAX_MS = 2500;
const firstFrame = (tile: HTMLElement) => new Promise<void>((resolve) => {
  if (tile.dataset.videoType !== 'stream') {
    resolve();
    return;
  }
  const started = performance.now();
  const check = () => {
    const video = tile.querySelector('video');
    if (!tile.isConnected || (video && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA)
      || performance.now() - started > FIRST_FRAME_MAX_MS) {
      resolve();
      return;
    }
    requestAnimationFrame(check);
  };
  check();
});

// A camera turning off holds its last frame, dimmed, for a moment before anything moves: the
// neighbours, the avatar it becomes and the tiles that come in all wait for it.
let holdUntil = 0;
const holdLeft = () => Math.max(0, holdUntil - performance.now());
const hold = () => {
  holdUntil = Math.max(holdUntil, performance.now() + ms('freeze'));
  return holdLeft();
};
const freeze = (copy: HTMLElement) => copy.querySelectorAll('canvas').forEach((frame) => {
  frame.animate(
    [{ filter: 'none', opacity: 1 }, { filter: 'grayscale(.5)', opacity: 0.5 }],
    { duration: ms('feed'), easing: 'ease', fill: 'forwards' },
  );
});

// The avatar grows in where the video was, or shrinks away when the video comes.
const avatarIn = (tile: HTMLElement, delay: number) => {
  const avatar = tile.querySelector<HTMLElement>('[data-motion-avatar]');
  avatar?.animate([{ scale: '.85' }, { scale: '1' }], {
    duration: ms('avatarIn'), easing: EASE.spring, delay, fill: 'backwards',
  });
  avatar?.animate([{ opacity: 0 }, { opacity: 1 }], {
    duration: ms('tileSwap'), easing: 'ease', delay, fill: 'backwards',
  });
};
const avatarOut = (tile: HTMLElement) => tile.querySelector<HTMLElement>('[data-motion-avatar]')
  ?.animate([{ opacity: 1, scale: '1' }, { opacity: 0, scale: '.85' }], {
    duration: ms('tileSwap'), easing: EASE.out, fill: 'forwards',
  });

// Camera off: the frozen video fades out of the tile and the avatar grows in, travelling to the
// avatar tile's place if it lands elsewhere.
const turnOff = (part: Part, from: DOMRect, arrival: HTMLElement) => {
  const copy = ghost(part, from);
  const remove = () => copy.remove();
  const to = arrival.getBoundingClientRect();
  const delay = hold();
  freeze(copy);
  copy.animate(
    [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: invert(to, from) }],
    {
      duration: ms('tileSwap'), easing: EASE.out, delay, fill: 'backwards',
    },
  ).finished.then(remove, remove);
  arrival.animate([{ opacity: 0 }, { opacity: 1 }], {
    duration: ms('feed'), easing: 'ease', delay, fill: 'backwards',
  });
  avatarIn(arrival, delay);
};

// Camera on: the avatar stays until the video's first frame, then shrinks away as the video
// fades in. `entering`: the avatar had already gone (seen by others), so it grows back first.
const turnOn = (part: Part, from: DOMRect, arrival: HTMLElement, entering = false) => {
  const copy = ghost(part, from);
  const remove = () => copy.remove();
  const to = arrival.getBoundingClientRect();
  const timing = { duration: ms('tileSwap'), easing: EASE.out };
  const { style } = arrival;
  style.opacity = '0';
  if (entering) {
    copy.animate([{ opacity: 0, scale: '.85' }, { opacity: 1, scale: '1' }], {
      duration: ms('tileIn'), easing: EASE.spring,
    });
  } else {
    copy.animate([{ transform: 'none' }, { transform: invert(to, from) }], { ...timing, fill: 'forwards' });
  }
  firstFrame(arrival).then(() => {
    style.opacity = '';
    avatarOut(copy);
    copy.animate([{ opacity: 1 }, { opacity: 0 }], timing).finished.then(remove, remove);
    arrival.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms('feed'), easing: 'ease' });
  });
};

// A camera that goes with no avatar to become: frozen, then it fades and shrinks while its
// neighbours close the gap.
const leaveGrid = (part: Part, from: DOMRect) => {
  const copy = ghost(part, from);
  const remove = () => copy.remove();
  const delay = hold();
  freeze(copy);
  copy.animate(
    [{ opacity: 1, scale: '1' }, { opacity: 0, scale: '.9' }],
    {
      duration: ms('tileOut'), easing: EASE.in, delay, fill: 'backwards',
    },
  ).finished.then(remove, remove);
};

// Seen by others, a camera turning on arrives in two steps: the avatar goes, the video comes a
// moment later. The avatar is kept that long to stand in for it.
const AVATAR_WAIT_MS = 1000;
const gone = new Map<string, { part: Part; at: number }>();

// Tiles leaving: cameras turning off or on hand over between the video and the avatar; a camera
// with no avatar to become leaves the grid. Avatars and the overflow tile leaving on their own
// just go.
const leave = (grid: HTMLElement, first: Rects) => {
  gone.forEach(({ at }, user) => { if (Date.now() - at > AVATAR_WAIT_MS) gone.delete(user); });
  const present = new Set(Array.from(grid.querySelectorAll<HTMLElement>(TILE)).map(keyOf));
  const arrivals = new Map<string, HTMLElement>();
  grid.querySelectorAll<HTMLElement>(TILE).forEach((el) => {
    const user = el.dataset.motionUser;
    if (user && !first.has(keyOf(el))) arrivals.set(user, el);
  });
  const swapped = new Set<HTMLElement>();
  parting.forEach((part, key) => {
    const from = first.get(key);
    if (present.has(key) || !from) return;
    const user = part.el.dataset.motionUser ?? '';
    const arrival = arrivals.get(user);
    const camera = part.el.dataset.videoType === 'stream';
    if (arrival) {
      swapped.add(arrival);
      if (camera) turnOff(part, from, arrival);
      else turnOn(part, from, arrival);
    } else if (camera) {
      leaveGrid(part, from);
    } else {
      gone.set(user, { part, at: Date.now() });
    }
  });
  arrivals.forEach((arrival, user) => {
    const avatar = gone.get(user);
    if (swapped.has(arrival) || arrival.dataset.videoType !== 'stream' || !avatar) return;
    gone.delete(user);
    swapped.add(arrival);
    turnOn(avatar.part, arrival.getBoundingClientRect(), arrival, true);
  });
  parting.clear();
  return swapped;
};

const grow = (el: HTMLElement) => el.animate(
  [{ opacity: 0, scale: '.85' }, { opacity: 1, scale: '1' }],
  {
    duration: ms('tileIn'), easing: EASE.spring, delay: holdLeft(), fill: 'backwards',
  },
);

// From where it was on screen to its new place.
const glide = (el: HTMLElement, from: DOMRect) => {
  el.getAnimations().forEach((a) => { if (a.id === MOVE) a.cancel(); });
  const last = el.getBoundingClientRect();
  if (!moved(from, last)) return;
  // The origin stays out of the keyframes: transform alone runs on the compositor and keeps
  // moving while the main thread is busy (the whiteboard mounting).
  const { style } = el;
  style.transformOrigin = '0 0';
  el.animate(
    [{ transform: invert(from, last) }, { transform: 'none' }],
    {
      id: MOVE, duration: ms('reorder'), easing: EASE.out, delay: holdLeft(), fill: 'backwards',
    },
  ).finished.then(() => { style.transformOrigin = ''; }, () => {});
};

// Restoring the presentation reaches the cameras in passes some frames apart (the grid turns off
// inside the big dock, then the dock moves up): a glide started on the first pass heads for a
// place the tiles never keep. They hold still until the grid's box stops changing, then glide
// once from where they were.
const SETTLE_MAX_MS = 500;
let settling: { grid: HTMLElement; first: Rects; hidden: Set<HTMLElement> } | null = null;

const box = (el: HTMLElement) => {
  const r = el.getBoundingClientRect();
  return [r.left, r.top, r.width, r.height].map(Math.round).join();
};

const holdStill = (grid: HTMLElement, first: Rects, hidden: Set<HTMLElement>) => {
  grid.querySelectorAll<HTMLElement>(TILE).forEach((el) => {
    el.getAnimations().forEach((a) => { if (a.id === MOVE) a.cancel(); });
    const from = first.get(keyOf(el));
    if (!from) {
      el.style.setProperty('opacity', '0');
      hidden.add(el);
      return;
    }
    const at = invert(from, el.getBoundingClientRect());
    el.style.setProperty('transform-origin', '0 0');
    el.animate([{ transform: at }, { transform: at }], {
      id: MOVE, duration: SETTLE_MAX_MS * 2, fill: 'forwards',
    });
  });
};

const settleThen = (grid: HTMLElement, first: Rects) => {
  if (settling) {
    settling.grid = grid;
    holdStill(grid, settling.first, settling.hidden);
    return;
  }
  const current = { grid, first, hidden: new Set<HTMLElement>() };
  settling = current;
  holdStill(grid, first, current.hidden);
  const started = performance.now();
  let last = '';
  let still = 0;
  const check = () => {
    const now = box(current.grid);
    still = now === last ? still + 1 : 0;
    last = now;
    if (still < 2 && performance.now() - started < SETTLE_MAX_MS) {
      requestAnimationFrame(check);
      return;
    }
    settling = null;
    current.hidden.forEach((el) => el.style.removeProperty('opacity'));
    animateTiles(current.grid, current.first, true);
  };
  requestAnimationFrame(check);
};

// Each tile glides from where it is on screen to its new place. The grid settles over a few
// passes after the dock resizes; each pass restarts the glide from the current position, so the
// passes read as one movement. Under a View Transition moves are its own; new tiles wait for it.
export const animateTiles = (grid: HTMLElement, first: Rects, settled = false) => {
  // Minimizing the presentation leaves the page live: only the presentation is in that transition.
  const vt = document.documentElement.dataset.bbbVt;
  const underTransition = !!vt && vt !== 'presentation-out';
  if (!underTransition && !settled && restoredJustNow()) {
    settleThen(grid, first);
    return;
  }
  const swapped = underTransition ? new Set<HTMLElement>() : leave(grid, first);
  grid.querySelectorAll<HTMLElement>(TILE).forEach((el) => {
    const from = first.get(keyOf(el));
    if (swapped.has(el)) return;
    if (!from) {
      if (!underTransition) {
        grow(el);
        return;
      }
      const { style } = el;
      style.opacity = '0';
      viewTransitionDone().then(() => {
        style.opacity = '';
        if (el.isConnected) grow(el);
      });
      return;
    }
    if (!underTransition) glide(el, from);
  });
  if (underTransition) return;
  // The page arrows sit beside the grid: they move with it, and one that appears waits for a
  // frozen camera like the tiles do.
  grid.parentElement?.querySelectorAll<HTMLElement>(ARROW).forEach((arrow) => {
    const from = first.get(arrowKey(arrow));
    if (from) glide(arrow, from);
    else arrow.style.setProperty('animation-delay', `${holdLeft()}ms`);
  });
};

// Panels and layout changes resize the stage inside a View Transition: for it each tile and
// page arrow gets a name of its own, so each travels from its old place and size to the new one
// instead of the dock stretching as one picture while its grid rearranges. Names are set here,
// not with `view-transition-name: match-element`, which needs a newer browser.
// `arrowsOnly`: paging, where the page slides as one picture and only the arrows travel alone.
export const nameTiles = (arrowsOnly = false) => {
  const named = Array.from(document.querySelectorAll<HTMLElement>(
    arrowsOnly ? ARROW : `[data-test=webcamVideoList] ${TILE}, ${ARROW}`,
  ));
  named.forEach((el) => {
    const id = el.dataset.motionArrow ? `arrow-${el.dataset.motionArrow}` : keyOf(el);
    el.style.setProperty('view-transition-name', `bbb-tile-${id.replace(/[^\w-]/g, '-')}`);
    el.style.setProperty('view-transition-class', 'bbb-tile');
  });
  return () => named.forEach((el) => {
    el.style.removeProperty('view-transition-name');
    el.style.removeProperty('view-transition-class');
  });
};

const tileKeys = (grid: HTMLElement | null) => (grid
  ? Array.from(grid.querySelectorAll<HTMLElement>(TILE)).map(keyOf).join('|') : '');

// Pages slide in from the side they come from; outgoing tiles leave the other way.
export const changePage = (apply: () => void, direction: 1 | -1, grid: HTMLElement | null) => {
  if (!isMotionEnabled() || !isMotionReady()) {
    apply();
    return;
  }
  const before = tileKeys(grid);
  const unname = nameTiles(true);
  viewTransition(direction > 0 ? 'page-next' : 'page-prev', apply, () => new Promise((resolve) => {
    const started = Date.now();
    const check = () => {
      if (tileKeys(grid) !== before || Date.now() - started > 400) {
        setTimeout(resolve, 16);
      } else {
        setTimeout(check, 8);
      }
    };
    check();
  })).finally(unname).catch(() => {});
};
