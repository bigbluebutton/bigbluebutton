import React, { forwardRef, useImperativeHandle, useRef } from 'react';
import Styled from './styles';

export interface CursorItem {
  userId: string;
  name: string;
  x: number;
  y: number;
  color: string;
}

export interface CursorsHandle {
  setCamera: (x: number, y: number, z: number) => void;
}

/**
 * Other users' cursors over the board, in BBB's colors (presenter red, other writers green), at
 * their scene positions. Drawn here rather than as Excalidraw collaborators, whose color comes
 * from a hash of the user id.
 */
const RemoteCursors = forwardRef<CursorsHandle, { cursors: CursorItem[] }>(({ cursors }, ref) => {
  const layerRef = useRef<HTMLDivElement>(null);

  useImperativeHandle(ref, () => ({
    setCamera: (x: number, y: number, z: number) => {
      const layer = layerRef.current;
      if (!layer) return;
      layer.style.transform = `scale(${z}) translate(${x}px, ${y}px)`;
      layer.style.setProperty('--wb-inverse-zoom', String(1 / z));
    },
  }), []);

  return (
    <Styled.Viewport aria-hidden>
      <Styled.Layer ref={layerRef}>
        {cursors.map((cursor) => (
          <Styled.Cursor
            key={cursor.userId}
            data-test="wbRemoteCursor"
            data-user-id={cursor.userId}
            style={{ left: cursor.x, top: cursor.y }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16">
              <path d="M1 1l5.5 13 2-5.5 5.5-2z" fill={cursor.color} stroke="#fff" strokeWidth="1" />
            </svg>
            <Styled.Name style={{ background: cursor.color }}>{cursor.name}</Styled.Name>
          </Styled.Cursor>
        ))}
      </Styled.Layer>
    </Styled.Viewport>
  );
});

export default RemoteCursors;
