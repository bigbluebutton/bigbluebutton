import styled from 'styled-components';
import {
  colorBorderSurface, colorGrayDark, colorPrimary, colorWhiteSurface,
} from '/imports/ui/stylesheets/styled-components/palette';

const Overlay = styled.div`
  position: absolute;
  inset: 0;
  z-index: 20;
  padding: .5rem;
  background: ${colorWhiteSurface};
  opacity: .95;
`;

const Box = styled.div`
  height: 100%;
  border: 2px dashed ${colorPrimary};
  border-radius: .75rem;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  color: ${colorGrayDark};
  box-shadow: inset 0 0 0 1px ${colorBorderSurface};
`;

const Title = styled.strong`
  margin-bottom: .375rem;
`;

const Hint = styled.span`
  font-size: .75rem;
`;

export default {
  Overlay, Box, Title, Hint,
};
