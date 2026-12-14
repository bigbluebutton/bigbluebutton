import styled from 'styled-components';
import Button from '@mui/material/Button';
import {
  colorBorder,
  colorBorderSurface,
  colorGrayLabel,
  colorGreen600,
  colorText,
  colorWhiteSurface,
} from '/imports/ui/stylesheets/styled-components/palette';
import {
  fontSizeBase,
  fontSizeSmall,
} from '/imports/ui/stylesheets/styled-components/typography';
import { xsPadding } from '/imports/ui/stylesheets/styled-components/general';
import VisuallyHiddenStyles from '/imports/ui/components/common/visually-hidden/styles';

const { VisuallyHidden } = VisuallyHiddenStyles;

const InputWrapper = styled.div`
  display: flex;
  flex-direction: row;
  width: 100%;
  border-radius: 0.75rem;
  overflow-y: hidden;
  border: 1px solid ${colorBorder};
  background-color: ${colorWhiteSurface};
  align-items: center;
  padding: 0.4rem 0.4rem 0.4rem 0;
  gap: 3px;

  &:focus-within {
    box-shadow: 0 0 0 ${xsPadding} ${colorBorderSurface};
  }
`;

const Input = styled.input`
  flex: 1;
  border: none;
  padding: 0.5rem 1rem;
  font-size: ${fontSizeBase};
  outline: none;
  background: transparent;
  color: ${colorText};

  &::placeholder {
    color: ${colorGrayLabel};
  }
`;

// @ts-ignore
const SendButton = styled(Button)`
  && {
    align-self: center;
    flex-shrink: 0;
    font-size: ${fontSizeSmall};
    border-radius: 0.75rem;
    min-width: 2.25rem;
    width: 2.25rem;
    height: 2.25rem;
    padding: 6px;
  }

  [dir="rtl"] & {
    transform: scale(-1, 1);
  }
`;

const SuccessMessage = styled.div`
  min-height: 1.25rem;
  color: ${colorGreen600};
  font-size: ${fontSizeBase};
`;

const SuccessContent = styled.span`
  display: flex;
  align-items: center;
  gap: 0.35rem;
`;

const TooltipWrapper = styled.span`
  display: inline-flex;
  align-self: center;
`;

export default {
  InputWrapper,
  Input,
  SendButton,
  SuccessMessage,
  SuccessContent,
  VisuallyHidden,
  TooltipWrapper,
};
