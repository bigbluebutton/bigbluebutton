import styled from 'styled-components';

// Over the canvas, never in the way of the pointer, and invisible: opacity 0 keeps the boxes
// in the layout (and in the accessibility tree) without painting anything.
const Viewport = styled.div`
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  opacity: 0;
  z-index: 1;

  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
`;

const Layer = styled.div`
  position: absolute;
  left: 0;
  top: 0;
  width: 0;
  height: 0;
  transform-origin: 0 0;
`;

const Slide = styled.div`
  position: absolute;
  left: 0;
  top: 0;
  background-size: 100% 100%;
`;

const Item = styled.li`
  position: absolute;
  overflow: hidden;
  white-space: pre-wrap;

  svg {
    position: absolute;
    left: 0;
    top: 0;
  }
`;

export default {
  Viewport,
  Layer,
  Slide,
  Item,
};
