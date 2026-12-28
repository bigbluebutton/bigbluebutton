import React, { useCallback, useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';

export type ResizeEdge = 'top' | 'right' | 'bottom' | 'left';

export interface ResizeHandleProps {
  /** the physical edge of the box the handle sits on; dragging away from the box grows it */
  edge: ResizeEdge;
  dataTest: string;
  disabled?: boolean;
  /** renders the handle inside a div with this class (the markup re-resizable used) */
  wrapperClassName?: string;
  /** overrides the default handle box (10 px across the edge, centred on it) */
  handleStyle?: React.CSSProperties;
  onResizeStart?: () => void;
  /** the growth in px since the drag started, at most once per animation frame */
  onResize?: (delta: number) => void;
  onResizeEnd?: (delta: number) => void;
  /**
   * Called instead of onResizeEnd when the drag ends because the handle was disabled or removed: the
   * box may already be drawn in a new state by then, so it is not the size the user dragged. Without
   * it, onResizeEnd is called as for any other end.
   */
  onResizeLost?: (delta: number) => void;
}

const DEFAULT_STYLES: Record<ResizeEdge, React.CSSProperties> = {
  top: {
    width: '100%', height: 10, top: -5, left: 0, cursor: 'row-resize',
  },
  bottom: {
    width: '100%', height: 10, bottom: -5, left: 0, cursor: 'row-resize',
  },
  left: {
    width: 10, height: '100%', top: 0, left: -5, cursor: 'col-resize',
  },
  right: {
    width: 10, height: '100%', top: 0, right: -5, cursor: 'col-resize',
  },
};

const growth = (edge: ResizeEdge, dx: number, dy: number) => {
  switch (edge) {
    case 'right': return dx;
    case 'left': return -dx;
    case 'bottom': return dy;
    default: return -dy;
  }
};

/**
 * A resize handle on one edge of a box, on Pointer Events with pointer capture. It reports how far the
 * user dragged; the box's size and its limits live in the layout state and the CSS. Primary button only.
 */
const ResizeHandle: React.FC<ResizeHandleProps> = ({
  edge,
  dataTest,
  disabled = false,
  wrapperClassName,
  handleStyle,
  onResizeStart,
  onResize,
  onResizeEnd,
  onResizeLost,
}) => {
  const start = useRef<{ x: number; y: number } | null>(null);
  // the pointer that started the drag: another finger on the same handle is not part of it
  const activePointer = useRef<number | null>(null);
  const latest = useRef(0);
  const frame = useRef<number | null>(null);

  // an event of a pointer other than the one dragging (events without a pointer id count as the same)
  const isOtherPointer = (e: React.PointerEvent<HTMLDivElement>) => (
    e.pointerId !== undefined && activePointer.current !== null && e.pointerId !== activePointer.current
  );

  const cancelFrame = () => {
    if (frame.current !== null) window.cancelAnimationFrame(frame.current);
    frame.current = null;
  };

  useEffect(() => cancelFrame, []);

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.currentTarget.setPointerCapture) e.currentTarget.setPointerCapture(e.pointerId);
    if (start.current) return;
    activePointer.current = e.pointerId ?? null;
    start.current = { x: e.clientX, y: e.clientY };
    latest.current = 0;
    onResizeStart?.();
  }, [onResizeStart]);

  // Ends the drag with the given growth. A cancelled drag, or one whose capture was lost (the tab was
  // hidden, the element went away), ends where the last move left it: the event that ends it may carry
  // no position. The final growth is drawn (a pending frame is dropped for it) before the end is
  // reported, since the end handlers measure the box.
  const end = useCallback((
    target: HTMLDivElement | null,
    pointerId: number | undefined,
    delta: number,
    { inEffect = false } = {},
  ) => {
    if (!start.current) return;
    start.current = null;
    activePointer.current = null;
    cancelFrame();
    if (target && pointerId !== undefined && target.releasePointerCapture
      && target.hasPointerCapture?.(pointerId)) {
      target.releasePointerCapture(pointerId);
    }
    // React cannot flush from an effect; there the box goes away or stops resizing anyway
    if (onResize && inEffect) onResize(delta);
    else if (onResize) flushSync(() => onResize(delta));
    if (inEffect && onResizeLost) onResizeLost(delta);
    else onResizeEnd?.(delta);
  }, [onResize, onResizeEnd, onResizeLost]);

  // a handle disabled or removed mid-drag hears no end: end the drag where the last move left it
  const endRef = useRef(end);
  endRef.current = end;
  useEffect(() => {
    if (disabled) endRef.current(null, undefined, latest.current, { inEffect: true });
  }, [disabled]);
  useEffect(() => () => endRef.current(null, undefined, latest.current, { inEffect: true }), []);

  const onPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!start.current || isOtherPointer(e)) return;
    // a mouse moving with no button down was released where this element did not hear it
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      end(e.currentTarget, e.pointerId, latest.current);
      return;
    }
    latest.current = growth(edge, e.clientX - start.current.x, e.clientY - start.current.y);
    if (frame.current !== null) return;
    frame.current = window.requestAnimationFrame(() => {
      frame.current = null;
      onResize?.(latest.current);
    });
  }, [edge, onResize, end]);

  const onPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!start.current || isOtherPointer(e)) return;
    end(e.currentTarget, e.pointerId, growth(edge, e.clientX - start.current.x, e.clientY - start.current.y));
  }, [edge, end]);

  const onDragLost = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (isOtherPointer(e)) return;
    end(e.currentTarget, e.pointerId, latest.current);
  }, [end]);

  if (disabled) return null;

  const handle = (
    <div
      data-test={dataTest}
      role="presentation"
      style={{
        position: 'absolute',
        userSelect: 'none',
        touchAction: 'none',
        ...DEFAULT_STYLES[edge],
        ...handleStyle,
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onDragLost}
      onLostPointerCapture={onDragLost}
    />
  );
  return wrapperClassName ? <div className={wrapperClassName}>{handle}</div> : handle;
};

export default ResizeHandle;
