import styled from 'styled-components';
import { btnDefaultBg, colorWhite } from '/imports/ui/stylesheets/styled-components/palette';
import Button from '/imports/ui/components/common/button/component';

const PresentationButton = styled(Button)`
  &.buttonWrapper:focus:not(:focus-visible) > span {
    box-shadow: none !important;
    background-color: ${btnDefaultBg};
  }

  ${({ $isDarkThemeEnabled }) => $isDarkThemeEnabled && `
    & > span {
      color: ${colorWhite};
    }
  `}
`;

export default {
  PresentationButton,
};
