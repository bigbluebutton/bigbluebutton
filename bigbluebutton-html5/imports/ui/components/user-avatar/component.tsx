import React from 'react';
import cx from 'classnames';
import useSettings from '/imports/ui/services/settings/hooks/useSettings';
import { SETTINGS } from '/imports/ui/services/settings/enums';
import Styled from './styles';
import browserInfo from '/imports/utils/browserInfo';

interface UserAvatarProps {
  children?: React.ReactNode;
  moderator?: boolean;
  presenter?: boolean;
  you?: boolean;
  talking?: boolean;
  muted?: boolean;
  color?: string;
  emoji?: boolean;
  avatar?: string | null;
  className?: string;
  isSkeleton?: boolean;
}

const { isChrome, isFirefox, isEdge } = browserInfo;

const UserAvatar: React.FC<UserAvatarProps> = ({
  children = null,
  moderator = false,
  presenter = false,
  you = false,
  className = '',
  talking = false,
  muted = false,
  color = '#000',
  emoji = false,
  avatar = '',
  isSkeleton = false,
}) => {
  const { animations } = useSettings(SETTINGS.APPLICATION) as { animations?: boolean };

  return (
    <>
      {isSkeleton && (<Styled.Skeleton>{children}</Styled.Skeleton>)}

      {!isSkeleton && (
        <Styled.Avatar
          aria-hidden="true"
          data-test={moderator ? 'moderatorAvatar' : 'viewerAvatar'}
          moderator={moderator}
          presenter={presenter}
          you={you}
          viewer={!you && !moderator}
          className={cx('bbb-avatar', {
            'bbb-avatar--moderator': moderator,
            'bbb-avatar--presenter': presenter,
            'bbb-avatar--you': you,
            'bbb-avatar--talking': talking && !muted,
          }, className)}
          isChrome={isChrome}
          isFirefox={isFirefox}
          isEdge={isEdge}
          color={color}
        >

          <Styled.Talking
            className="bbb-avatar__talking"
            talking={talking && !muted}
            animations={animations}
          />

          {avatar != null && avatar.length !== 0 && !emoji
            ? (
              <Styled.Image>
                <Styled.Img
                  moderator={moderator}
                  src={avatar}
                />
              </Styled.Image>
            ) : (
              <Styled.Content>
                {children}
              </Styled.Content>
            )}
        </Styled.Avatar>
      )}
    </>
  );
};

export default UserAvatar;
