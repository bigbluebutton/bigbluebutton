import styled from 'styled-components';
import { colorBorderSurface, colorGrayLightest } from '/imports/ui/stylesheets/styled-components/palette';

export const Preview = styled.div`
  align-items: center;
  display: flex;
  gap: 0.375rem;
  min-width: 0;
`;

export const Image = styled.img`
  background: ${colorGrayLightest};
  border: 1px solid ${colorBorderSurface};
  border-radius: 0.25rem;
  height: 3rem;
  object-fit: cover;
  width: 3rem;
`;

export const More = styled.span`
  flex: 0 0 auto;
`;

export default { Preview, Image, More };
