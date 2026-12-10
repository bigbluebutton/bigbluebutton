import React, {
  useEffect, useMemo, useRef, memo,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import Icon from '/imports/ui/components/common/icon/icon-ts/component';
import { useMutation } from '@apollo/client';
import { RAISED_HAND_USERS } from '/imports/ui/core/graphql/queries/users';
import { filterByMeetingId } from '/imports/ui/core/utils/subscriptionFilters';
import { SET_RAISE_HAND } from '/imports/ui/core/graphql/mutations/userMutations';
import { CURRENT_PRESENTATION_PAGE_SUBSCRIPTION } from '/imports/ui/components/whiteboard/queries';
import useDeduplicatedSubscription from '/imports/ui/core/hooks/useDeduplicatedSubscription';
import useMeeting from '/imports/ui/core/hooks/useMeeting';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import { RaisedHandUser, User } from '/imports/ui/Types/user';
import { LockSettings, UsersPolicies } from '/imports/ui/Types/meeting';
import logger from '/imports/startup/client/logger';
import Styled from './styles';
import RaisedHandsList from './list/component';

const intlMessages = defineMessages({
  raisedHandsTitle: {
    id: 'app.statusNotifier.raisedHandsTitle',
    description: 'Raised hands section title with count',
  },
  lowerHandsLabel: {
    id: 'app.statusNotifier.lowerHands',
    description: 'Button label to lower all raised hands',
  },
});

const RaisedHandsContainer: React.FC<{ searchQuery?: string }> = ({ searchQuery }) => {
  const intl = useIntl();
  const [setRaiseHand] = useMutation(SET_RAISE_HAND);

  const { data: usersData, error: usersError } = useDeduplicatedSubscription<{
    user: RaisedHandUser[] }>(RAISED_HAND_USERS);

  const { data: meeting, loading: meetingLoading } = useMeeting((m) => ({
    lockSettings: m.lockSettings,
    usersPolicies: m.usersPolicies,
    isBreakout: m.isBreakout,
    meetingId: m.meetingId,
  }));

  const { data: currentUser } = useCurrentUser((u: Partial<User>) => ({
    userId: u.userId,
    name: u.name,
    presenter: u.presenter,
    isModerator: u.isModerator,
    raiseHand: u.raiseHand,
    locked: u.locked,
    color: u.color,
  }));

  const { data: presentationData } = useDeduplicatedSubscription<{
    pres_page_curr: Array<{ pageId: string }> }>(CURRENT_PRESENTATION_PAGE_SUBSCRIPTION);
  const pageId = presentationData?.pres_page_curr?.[0]?.pageId ?? '';

  if (usersError) {
    logger.error(
      { logCode: 'raisehand_notifier_container_subscription_error', extraInfo: { usersError } },
      'Error on requesting raise hand data',
    );
  }

  const raisedHands: RaisedHandUser[] = filterByMeetingId(
    usersData?.user,
    meeting?.meetingId,
    RAISED_HAND_USERS,
    (u) => ({ mismatchedUserId: u.userId, mismatchedName: u.name }),
  );

  const searchTerms = useMemo(
    () => (searchQuery ? searchQuery.trim().toLowerCase().split(/\s+/).filter(Boolean) : []),
    [searchQuery],
  );
  const filteredRaisedHands = useMemo(
    () => (searchTerms.length > 0
      ? raisedHands.filter((u) => {
        const nameLower = u.name.toLowerCase();
        return searchTerms.every((term) => nameLower.includes(term));
      })
      : raisedHands),
    [raisedHands, searchTerms],
  );

  // When the focused raised hand row goes away (for example the hand was lowered with the keyboard),
  // the focus would fall to the body: keep it in the user list instead.
  const focusedRowRef = useRef<{ name: string | null; index: number; userId: string } | null>(null);
  const listRef = useRef(filteredRaisedHands);
  listRef.current = filteredRaisedHands;

  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const row = (event.target as HTMLElement | null)?.closest?.<HTMLElement>('[id^="raised-user-"]');
      const index = row ? Number.parseInt(row.id.split('-')[2], 10) : Number.NaN;
      const user = listRef.current[index];
      focusedRowRef.current = user ? { name: user.name ?? null, index, userId: user.userId } : null;
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);

  useEffect(() => {
    const focused = focusedRowRef.current;
    if (!focused) return;
    const currentIndex = filteredRaisedHands.findIndex((u) => u.userId === focused.userId);
    if (currentIndex >= 0) {
      // Still listed: rows before it may have gone away, so keep the saved position current
      focused.index = currentIndex;
      return;
    }
    focusedRowRef.current = null;
    const { activeElement } = document;
    if (activeElement && activeElement !== document.body) return;

    const nextIndex = Math.min(focused.index, filteredRaisedHands.length - 1);
    const target = nextIndex >= 0
      ? document.getElementById(`raised-user-${nextIndex}`)
      : Array.from(document.querySelectorAll<HTMLElement>('[id^="user-index-"]'))
        .find((el) => el.getAttribute('aria-label') === focused.name)
        || document.querySelector<HTMLElement>('[role="list"][tabindex="0"]');
    target?.focus();
  }, [filteredRaisedHands]);

  if (!meeting || !currentUser || meetingLoading || filteredRaisedHands.length === 0) {
    return null;
  }

  const { isModerator, presenter: isPresenter } = currentUser;
  const canLowerAll = isModerator || isPresenter;

  const lowerUserHands = (userId: string) => {
    setRaiseHand({ variables: { userId, raiseHand: false } });
  };

  return (
    <>
      <Styled.RaisedHandsContainer className="bbb-raised-hands">
        <Styled.TitleContainer>
          <Styled.RaisedHandsTitle className="bbb-raised-hands__title">
            {intl.formatMessage(intlMessages.raisedHandsTitle, { count: filteredRaisedHands.length })}
          </Styled.RaisedHandsTitle>
          {canLowerAll && filteredRaisedHands.length > 1 && (
            <Styled.LowerAllHandsButton
              className="bbb-raised-hands__lower-all"
              onClick={() => raisedHands.forEach((u) => lowerUserHands(u.userId))}
              data-test="raiseHandRejection"
            >
              <Icon iconName="hand_off" />
              {intl.formatMessage(intlMessages.lowerHandsLabel)}
            </Styled.LowerAllHandsButton>
          )}
        </Styled.TitleContainer>

        <RaisedHandsList
          raisedHands={filteredRaisedHands}
          currentUser={currentUser as User}
          meeting={{
            isBreakout: meeting.isBreakout ?? false,
            lockSettings: meeting.lockSettings as LockSettings,
            usersPolicies: meeting.usersPolicies as UsersPolicies,
          }}
          pageId={pageId}
        />
      </Styled.RaisedHandsContainer>
      <Styled.Separator />
    </>
  );
};

export default memo(RaisedHandsContainer);
