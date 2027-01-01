import styled, { css } from 'styled-components';
import {
  colorGrayLighter,
  colorPrimary,
  colorWhite,
  colorWhiteSurface,
} from '/imports/ui/stylesheets/styled-components/palette';

const AVATAR_SIZE = '1.625rem';

const Viewers = styled.ul`
  display: flex;
  align-items: center;
  flex-shrink: 0;
  list-style: none;
  margin: 0 .25rem;
  padding: 0;
`;

const Viewer = styled.li`
  display: flex;
  margin-inline-start: -.3rem;

  &:first-child {
    margin-inline-start: 0;
  }
`;

const avatarShape = css<{ $moderator?: boolean }>`
  box-sizing: content-box;
  width: ${AVATAR_SIZE};
  height: ${AVATAR_SIZE};
  border-radius: ${({ $moderator }) => ($moderator ? '5px' : '50%')};
  border: 2px solid ${colorWhiteSurface};
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  padding: 0;
  font-size: .7rem;
  line-height: 1;
  color: ${colorWhite};
  user-select: none;
`;

const Avatar = styled.button<{
  $color: string;
  $avatar: string;
  $moderator: boolean;
  $followed: boolean;
}>`
  ${avatarShape}
  position: relative;
  cursor: pointer;
  text-transform: capitalize;
  background-color: ${({ $color }) => $color};
  ${({ $avatar }) => $avatar && css`
    background-image: url(${$avatar});
    background-repeat: no-repeat;
    background-position: center;
    background-size: cover;
  `}

  &:hover,
  &:focus-visible {
    z-index: 1;
    outline: none;
    box-shadow: 0 0 0 2px ${colorPrimary};
  }

  ${({ $followed, $color }) => $followed && css`
    z-index: 1;
    border-color: ${colorWhiteSurface};
    box-shadow: 0 0 0 2px ${$color};
  `}
`;

const Overflow = styled.span`
  ${avatarShape}
  background-color: ${colorGrayLighter};
  cursor: default;
`;

export default {
  Viewers,
  Viewer,
  Avatar,
  Overflow,
};
