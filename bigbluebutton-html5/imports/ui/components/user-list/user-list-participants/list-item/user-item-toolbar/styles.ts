import styled from 'styled-components';
import {
  colorGrayIcons,
  colorGrayUserListToolbar,
  colorPrimary,
} from '/imports/ui/stylesheets/styled-components/palette';

const ToolbarContainer = styled.div`
  border-radius: 1.5rem;
  background-color: ${colorGrayUserListToolbar};
  display: flex;
  gap: 0.5rem;
  padding: 0.25rem 1rem;
  align-items: center;
`;

const buttonReset = `
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: none;
  border: none;
  margin: 0;
  padding: 0;
  font: inherit;
  line-height: 1;
  border-radius: 0.25rem;
  cursor: pointer;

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
`;

const Pipe = styled.span`
  display: inline-flex;
  align-items: center;
  line-height: 1;
  color: ${colorGrayIcons};
`;

export default {
  ToolbarContainer,
  ToolbarItemAnchor,
  ToolbarItem,
  MoreItems,
  Pipe,
};
