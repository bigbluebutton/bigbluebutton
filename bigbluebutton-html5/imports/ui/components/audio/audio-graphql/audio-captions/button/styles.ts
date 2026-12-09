import styled from 'styled-components';
import Button from '/imports/ui/components/common/button/component';
import {
  colorDangerDark,
  colorOffWhite,
  colorPrimary,
  colorSuccess,
  colorWhiteBorder,
} from '/imports/ui/stylesheets/styled-components/palette';

// @ts-ignore - as button comes from JS, we can't provide its props
const ClosedCaptionToggleButton = styled(Button)`
  ${({ ghost }) => ghost && `
    span {
      box-shadow: none;
      background-color: transparent !important;
      border-color: ${colorWhiteBorder} !important;
    }
  `}
`;

const SpanButtonWrapper = styled.span`
  position: relative;
  span {
    i {
      width: 98% !important;
    }
  }
`;

const TitleLabel = {
  fontWeight: 'bold',
  opacity: 1,
};

const EnableTrascription = {
  color: colorSuccess,
};

const DisableTrascription = {
  color: colorDangerDark,
};

const SelectedLabel = {
  color: colorPrimary,
  backgroundColor: colorOffWhite,
};

export default {
  ClosedCaptionToggleButton,
  SpanButtonWrapper,
  TitleLabel,
  EnableTrascription,
  DisableTrascription,
  SelectedLabel,
};
