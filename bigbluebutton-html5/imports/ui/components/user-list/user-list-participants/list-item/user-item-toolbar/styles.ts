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

const ToolbarItem = styled.div<{ disabled?: boolean, hasText?: boolean }>`
  cursor: pointer;
  color: ${({ hasText }) => (hasText ? colorPrimary : colorGrayIcons)};

  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: ${minTargetSize};
  min-height: ${minTargetSize};

  ${({ disabled }) => disabled && `
    cursor: not-allowed;
  `}
`;

const MoreItems = styled.div`
  cursor: pointer;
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
  ToolbarItem,
  MoreItems,
  Pipe,
};
