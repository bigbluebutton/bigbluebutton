import React from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import {
  afterEach, beforeEach, describe, expect, it, vi,
} from 'vitest';
import Storage from '/imports/ui/services/storage/session';
import { DOCK_SIZE_STORAGE_KEY } from '/imports/ui/components/layout/dockSize';
import { INITIAL_INPUT_STATE } from '/imports/ui/components/layout/initState';
import { WebcamComponent } from './component';

// A camera dock resize that ends because its handle is disabled or removed mid-drag (the presenter's
// push closed the presentation, so the dock is now drawn filling its area) must not store the size of
// the new state: the box measured after the change is not the size the user dragged.

vi.mock('/imports/ui/components/video-provider/hooks', () => ({
  useIsGridEnabled: () => false,
  useVideoStreams: () => ({ streams: [], gridUsers: [] }),
}));
vi.mock('/imports/ui/components/video-provider/container', () => ({ default: () => null }));
vi.mock('/imports/ui/components/video-provider/service', () => ({ default: { updateActivePeers: vi.fn() } }));
vi.mock('./drop-areas/container', () => ({ default: () => null }));
vi.mock('/imports/ui/components/layout/context', () => ({
  layoutSelect: () => undefined,
  layoutSelectInput: () => undefined,
  layoutDispatch: () => () => {},
}));
vi.mock('/imports/ui/components/layout/shell/context', () => ({ useShellState: () => ({}) }));
vi.mock('/imports/ui/components/whiteboard/queries', () => ({ CURRENT_PRESENTATION_PAGE_SUBSCRIPTION: {} }));
vi.mock('/imports/ui/core/hooks/useCurrentUser', () => ({ default: () => ({ data: {} }) }));
vi.mock('/imports/ui/core/hooks/useDeduplicatedSubscription', () => ({ default: () => ({ data: undefined }) }));
vi.mock('/imports/ui/services/storage/hooks', () => ({ useStorageKey: () => undefined }));
vi.mock('../../services/settings/hooks/useSettings', () => ({ default: () => ({}) }));

const AREA = { width: 1000, height: 600 };
const DRAGGED = { width: 1000, height: 240 };

const box = (size: { width: number; height: number }) => ({
  ...size, x: 0, y: 0, top: 0, left: 0, right: size.width, bottom: size.height, toJSON: () => ({}),
}) as DOMRect;

const dispatch = vi.fn();

const webcam = (bottomEdge: boolean, snapToCameraGrid = false) => (
  <IntlProvider locale="en" messages={{}} onError={() => {}}>
    <WebcamComponent
      position="contentTop"
      isDraggable={false}
      resizableEdge={{
        top: false, right: false, bottom: bottomEdge, left: false,
      }}
      swapLayout={false}
      focusedId="none"
      layoutContextDispatch={dispatch}
      fullscreen={{ group: '', element: '' }}
      isPresenter={false}
      presentationIsOpen
      cameraOptimalGridSize={INITIAL_INPUT_STATE.cameraDock.cameraOptimalGridSize}
      snapToCameraGrid={snapToCameraGrid}
      isRTL={false}
    />
  </IntlProvider>
);

describe('WebcamComponent: a resize that ends without its handle', () => {
  let dockBox = DRAGGED;
  const stored = { width: 0, height: 0.4 };

  beforeEach(() => {
    vi.useFakeTimers();
    dockBox = DRAGGED;
    dispatch.mockClear();
    Storage.setItem(DOCK_SIZE_STORAGE_KEY, stored);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
      if (this.id === 'cameraDock') return box(dockBox);
      if (this.getAttribute('data-layout-region') === 'camera-dock-area') return box(AREA);
      return box({ width: 0, height: 0 });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Storage.removeItem(DOCK_SIZE_STORAGE_KEY);
  });

  const startDrag = (snapToCameraGrid = false) => {
    const utils = render(webcam(true, snapToCameraGrid));
    const handle = utils.container.querySelector('[data-test="cameraDockResizeHandle-bottom"]') as HTMLElement;
    fireEvent.pointerDown(handle, { button: 0, clientX: 0, clientY: 100 });
    fireEvent.pointerMove(handle, { clientX: 0, clientY: 150 });
    return utils;
  };

  it('stores the size the user dragged when the pointer is released', () => {
    const { container } = startDrag();
    const handle = container.querySelector('[data-test="cameraDockResizeHandle-bottom"]') as HTMLElement;
    fireEvent.pointerUp(handle, { clientX: 0, clientY: 150 });
    expect(Storage.getItem(DOCK_SIZE_STORAGE_KEY)).toEqual({ width: 0, height: 0.4 });
  });

  it('does not store the filled box when the handle is disabled mid-drag', () => {
    const { rerender } = startDrag();
    // the presenter's push closed the presentation: the dock now fills its area
    dockBox = { ...AREA };
    rerender(webcam(false));
    act(() => { vi.advanceTimersByTime(1000); });
    expect(Storage.getItem(DOCK_SIZE_STORAGE_KEY)).toEqual(stored);
  });

  it('does not store the filled box through the grid settle either (snap to the camera grid)', () => {
    const { rerender } = startDrag(true);
    dockBox = { ...AREA };
    rerender(webcam(false, true));
    // the 100 ms settle that follows a normal end runs here with nothing to settle
    act(() => { vi.advanceTimersByTime(1000); });
    expect(Storage.getItem(DOCK_SIZE_STORAGE_KEY)).toEqual(stored);
  });

  it('clears the resizing flag when the dock goes away within the grid settle delay', () => {
    const { container, unmount } = startDrag(true);
    const handle = container.querySelector('[data-test="cameraDockResizeHandle-bottom"]') as HTMLElement;
    fireEvent.pointerUp(handle, { clientX: 0, clientY: 150 });
    dispatch.mockClear();
    unmount();
    expect(dispatch).toHaveBeenCalledWith({ type: 'setCameraDockIsResizing', value: false });
  });

  it('does not store the filled box when the dock goes away mid-drag', () => {
    const { unmount } = startDrag();
    dockBox = { ...AREA };
    unmount();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(Storage.getItem(DOCK_SIZE_STORAGE_KEY)).toEqual(stored);
  });
});
