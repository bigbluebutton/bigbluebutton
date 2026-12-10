import styled from 'styled-components';
import { colorGrayLightest } from '/imports/ui/stylesheets/styled-components/palette';

export const Viewer = styled.div`
  align-items: center;
  background: ${colorGrayLightest};
  box-sizing: border-box;
  display: flex;
  height: calc(100vh - 4.5rem);
  justify-content: center;
  min-height: 0;
  max-width: 100%;
  width: 100%;
`;

export const Image = styled.img`
  display: block;
  height: auto;
  max-height: 100%;
  max-width: 100%;
  object-fit: contain;
  width: auto;
`;

export default { Viewer, Image };
