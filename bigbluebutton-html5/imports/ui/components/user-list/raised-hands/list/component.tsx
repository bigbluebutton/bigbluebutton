import React, { useMemo, useRef, useState } from 'react';
import Styled from '../styles';
import { User, RaisedHandUser } from '/imports/ui/Types/user';
import { LockSettings, UsersPolicies } from '/imports/ui/Types/meeting';
import RaisedHandsListItem from '../list-item/component';
import deviceInfo from '/imports/utils/deviceInfo';
import roveBuilder from '/imports/ui/core/utils/keyboardRove';

const { isMobile } = deviceInfo;

interface RaisedHandsListProps {
  titleId: string;
  raisedHands: RaisedHandUser[];
  currentUser: User;
  meeting: {
    isBreakout: boolean;
    lockSettings: LockSettings;
    usersPolicies: UsersPolicies;
  };
  pageId: string;
}

const RaisedHandsList: React.FC<RaisedHandsListProps> = ({
  titleId,
  raisedHands,
  currentUser,
  meeting,
  pageId,
}) => {
  const [openUserAction, setOpenUserAction] = useState<string | null>(null);
  const selectedUserRef = useRef<HTMLElement | null>(null);
  const rove = useMemo(() => roveBuilder(selectedUserRef, 'raised-user'), []);

  const listContent = raisedHands.map((user, index) => (
    <Styled.RaisedHandsItem key={user.userId}>
      <RaisedHandsListItem
        index={index}
        user={user}
        currentUser={currentUser}
        lockSettings={meeting.lockSettings}
        usersPolicies={meeting.usersPolicies}
        isBreakout={meeting.isBreakout}
        pageId={pageId}
        openUserAction={openUserAction}
        setOpenUserAction={setOpenUserAction}
      />
    </Styled.RaisedHandsItem>
  ));

  return !isMobile ? (
    <Styled.ScrollableList role="list" aria-labelledby={titleId} tabIndex={0} onKeyDown={rove}>
      <Styled.List>{listContent}</Styled.List>
    </Styled.ScrollableList>
  ) : (
    <div role="list" aria-labelledby={titleId}>{listContent}</div>
  );
};

export default RaisedHandsList;
