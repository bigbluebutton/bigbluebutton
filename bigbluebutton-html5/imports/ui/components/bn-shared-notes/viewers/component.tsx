import React, { useEffect, useMemo } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import Auth from '/imports/ui/services/auth';
import useUsersBasicInfo from '/imports/ui/core/hooks/useUsersBasicInfo';
import TooltipContainer from '/imports/ui/components/common/tooltip/container';
import { UserBasicInfo } from '/imports/ui/Types/user';
import { useSharedNotesPresence } from '../presence-context';
import { useNotesViewerIds } from '../presence';
import Styled from './styles';

const MAX_VISIBLE_VIEWERS = 4;

const intlMessages = defineMessages({
  viewers: {
    id: 'app.notes.viewers.label',
    description: 'Accessible label of the list of users viewing the shared notes',
  },
  follow: {
    id: 'app.notes.viewers.follow',
    description: 'Label of the avatar of a user viewing the shared notes: click to follow',
  },
  stopFollowing: {
    id: 'app.notes.viewers.stopFollowing',
    description: 'Label of the avatar of the user being followed in the shared notes: click to stop',
  },
  more: {
    id: 'app.notes.viewers.more',
    description: 'Accessible label of the count of viewers of the shared notes that are not shown',
  },
});

/**
 * The other users who have the shared notes on screen, as small avatars in the
 * notes header. Clicking one follows that user in the editor.
 */
const NotesViewers: React.FC = () => {
  const intl = useIntl();
  const { awareness, followedUserId, setFollowedUserId } = useSharedNotesPresence();
  const viewerIds = useNotesViewerIds(awareness, (Auth.userID as string | undefined) ?? '');

  const { data: users } = useUsersBasicInfo((user) => ({
    userId: user.userId,
    name: user.name,
    color: user.color,
    avatar: user.avatar,
    isModerator: user.isModerator,
  }));

  // Names and avatars come from the meeting's user list: an id that is not in
  // it is not shown.
  const viewers = useMemo(() => {
    if (!users || viewerIds.length === 0) return [];
    const ids = new Set(viewerIds);
    const list = (users as Partial<UserBasicInfo>[]).filter((user) => user.userId && ids.has(user.userId));
    // Keep the followed user among the avatars that are shown
    return list.sort((a, b) => (
      Number(b.userId === followedUserId) - Number(a.userId === followedUserId)
    ));
  }, [users, viewerIds, followedUserId]);

  // The followed user stopped viewing the notes, or left
  const isFollowedUserViewing = viewerIds.includes(followedUserId ?? '');
  useEffect(() => {
    if (followedUserId && !isFollowedUserViewing) setFollowedUserId(null);
  }, [followedUserId, isFollowedUserViewing, setFollowedUserId]);

  if (viewers.length === 0) return null;

  const visible = viewers.slice(0, MAX_VISIBLE_VIEWERS);
  const hidden = viewers.slice(MAX_VISIBLE_VIEWERS);

  return (
    <Styled.Viewers
      data-test="notesViewers"
      aria-label={intl.formatMessage(intlMessages.viewers)}
    >
      {visible.map((user) => {
        const isFollowed = user.userId === followedUserId;
        const label = intl.formatMessage(
          isFollowed ? intlMessages.stopFollowing : intlMessages.follow,
          { name: user.name },
        );
        return (
          <Styled.Viewer key={user.userId}>
            <TooltipContainer title={label}>
              <Styled.Avatar
                type="button"
                data-test="notesViewerAvatar"
                data-user-id={user.userId}
                aria-label={label}
                aria-pressed={isFollowed}
                $color={user.color ?? ''}
                $avatar={user.avatar ?? ''}
                $moderator={!!user.isModerator}
                $followed={isFollowed}
                onClick={() => setFollowedUserId(isFollowed ? null : user.userId ?? null)}
              >
                {!user.avatar && (user.name ?? '').slice(0, 2)}
              </Styled.Avatar>
            </TooltipContainer>
          </Styled.Viewer>
        );
      })}
      {hidden.length > 0 && (
        <Styled.Viewer>
          <TooltipContainer title={hidden.map((user) => user.name).join(', ')}>
            <Styled.Overflow
              data-test="notesViewersOverflow"
              aria-label={intl.formatMessage(intlMessages.more, { count: hidden.length })}
            >
              {`+${hidden.length}`}
            </Styled.Overflow>
          </TooltipContainer>
        </Styled.Viewer>
      )}
    </Styled.Viewers>
  );
};

export default NotesViewers;
