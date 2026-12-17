import styled from 'styled-components';
import Button from '/imports/ui/components/common/button/component';
import { colorBlack, colorGrayLabel } from '/imports/ui/stylesheets/styled-components/palette';
import SpinnerStyles from '/imports/ui/components/common/loading-screen/styles';
import { fontSizeBase } from '/imports/ui/stylesheets/styled-components/typography';

const SpinnerOverlay = styled(SpinnerStyles.Spinner)`
  & > div {
    background-color: ${colorBlack};
  }
`;

const BoldLabel = styled.label`
  color: ${colorGrayLabel};
  font-size: ${fontSizeBase};
  font-weight: bold;
`;

const ExampleText = styled.p`
  flex-grow: 1;
  margin: 0;
  color: ${colorGrayLabel};
`;

const FontSizeButton = styled(Button)`
  &:focus:not(:focus-visible) {
    box-shadow: none;
  }
`;

export default {
  SpinnerOverlay,
  Bounce1: SpinnerStyles.Bounce1,
  Bounce2: SpinnerStyles.Bounce2,
  BoldLabel,
  ExampleText,
  FontSizeButton,
};
