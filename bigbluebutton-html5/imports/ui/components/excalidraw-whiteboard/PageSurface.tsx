import React, { forwardRef, useImperativeHandle, useRef } from 'react';
import styled from 'styled-components';

// The page under the slide (as tldraw's page background was): a surface the size of the slide,
// under the transparent canvas, so a slide with a transparent background shows on the page and not
// on the layout around the board. It is a DOM layer that follows the camera like the mirror, not a
// scene element: never selected, synced, exported or part of a snapshot.

export interface PageSurfaceHandle {
  setCamera: (x: number, y: number, z: number) => void;
}

interface PageSurfaceProps {
  /** The slide's size in scene units; null without a slide shown. */
  page: { width: number; height: number } | null;
}

const Viewport = styled.div`
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
`;

// Light theme: the white-ish page of tldraw; dark theme: the surface token of theme-dark.css.
const Page = styled.div`
  position: absolute;
  left: 0;
  top: 0;
  transform-origin: 0 0;
  background-color: var(--color-white-surface, #F9FAFB);
`;

/** First in the board, so the canvas and every layer after it paint over it. */
const PageSurface = forwardRef<PageSurfaceHandle, PageSurfaceProps>(({ page }, ref) => {
  const pageRef = useRef<HTMLDivElement>(null);

  useImperativeHandle(ref, () => ({
    setCamera: (x: number, y: number, z: number) => {
      const el = pageRef.current;
      if (el) el.style.transform = `scale(${z}) translate(${x}px, ${y}px)`;
    },
  }), []);

  return (
    <Viewport aria-hidden>
      <Page
        ref={pageRef}
        data-test="wbPageSurface"
        style={page ? { width: page.width, height: page.height } : { display: 'none' }}
      />
    </Viewport>
  );
});

export default PageSurface;
