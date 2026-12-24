import styled from 'styled-components';
import {
  colorGrayIcons,
  colorGrayUserListToolbar,
  colorPrimary,
} from '/imports/ui/stylesheets/styled-components/palette';
import {
  minTargetSize,
  smPaddingX,
  xsPadding,
} from '/imports/ui/stylesheets/styled-components/general';

const ToolbarContainer = styled.div`
  border-radius: 1.5rem;
  background-color: ${colorGrayUserListToolbar};
  display: flex;
  gap: ${xsPadding};
  padding: 0.25rem ${smPaddingX};
  align-items: center;
`;

const buttonReset = `
  appearance: none;
  background: none;
  border: none;
  margin: 0;
  padding: 0;
  font: inherit;
  line-height: 1;
  border-radius: 0.25rem;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: ${minTargetSize};
  min-height: ${minTargetSize};

  &:focus-visible {
    outline: 2px solid ${colorPrimary};
    outline-offset: 2px;
  }
`;

const ToolbarItemAnchor = styled.span`
  display: inline-flex;
`;

const ToolbarItem = styled.button<{ hasText?: boolean }>`
  ${buttonReset}
  color: ${({ hasText }) => (hasText ? colorPrimary : colorGrayIcons)};

  &:disabled {
    cursor: not-allowed;
  }
`;

const MoreItems = styled.button`
  ${buttonReset}
  color: ${colorGrayIcons};
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: ${minTargetSize};
  min-height: ${minTargetSize};
`;

const Pipe = styled.span`
  color: ${colorGrayIcons};
`;

export default {
  ToolbarContainer,
  ToolbarItemAnchor,
  ToolbarItem,
  MoreItems,
  Pipe,
};
