import styled from 'styled-components';
import {
  colorBorder,
  colorBorderSurface,
  colorGray,
  colorPrimary,
  colorText,
  colorWhiteSurface,
  focusRingColor,
} from '/imports/ui/stylesheets/styled-components/palette';
import {
  smPaddingX,
  lgPadding,
  borderSize,
  borderSizeSmall,
  lgBorderRadius,
  smPaddingY,
} from '/imports/ui/stylesheets/styled-components/general';
import { fontSizeBase } from '/imports/ui/stylesheets/styled-components/typography';

const SearchContainer = styled.div`
  display: flex;
  align-items: center;
  position: relative;
  margin: ${lgPadding};
  background: ${colorWhiteSurface};
  border-radius: ${lgBorderRadius};
  border: 1px solid ${colorBorder};
  padding: ${smPaddingY} ${smPaddingX};
  width: auto;
  height: 40px;
  flex-shrink: 0;
  overflow: hidden;
  box-shadow: none;
  cursor: text;

  &:focus-within {
    outline: ${borderSize} solid ${focusRingColor};
    outline-offset: ${borderSizeSmall};
  }
`;

const SearchInput = styled.input`
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: ${colorText};
  font-size: ${fontSizeBase};
  padding: 0;
  margin-left: ${smPaddingX};

  &::placeholder {
    color: ${colorGray};
  }

  [dir="rtl"] & {
    margin-left: 0;
    margin-right: ${smPaddingX};
  }
`;

const ClearButton = styled.button`
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  cursor: pointer;
  color: ${colorGray};
  font-size: 1.5rem;
  line-height: 1;
  padding: 0;
  margin-left: ${smPaddingX};
  width: 1.5rem;
  height: 1.5rem;

  &:hover {
    color: ${colorText};
  }

  [dir="rtl"] & {
    margin-left: 0;
    margin-right: ${smPaddingX};
  }
`;

const SpinnerWrapper = styled.div`
  display: flex;
  align-items: center;
  justify-content: center;
  margin-left: ${smPaddingX};
  color: ${colorPrimary};

  [dir="rtl"] & {
    margin-left: 0;
    margin-right: ${smPaddingX};
  }
`;

export default {
  SearchContainer,
  SearchInput,
  ClearButton,
  SpinnerWrapper,
};
