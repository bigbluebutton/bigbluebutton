import React, { useEffect } from 'react';
import { FormattedMessage, useIntl } from 'react-intl';
import { Notification, NotificationResponse, getNotificationsStream } from './queries';
import useCurrentUser from '../../core/hooks/useCurrentUser';
import { notify } from '../../services/notification';
import {
  NotifyPublishedPoll,
  cameraEjected,
  layoutUpdate,
  pendingGuestAlert,
  userJoinPushAlert,
  userLeavePushAlert,
} from './service';
import Styled from './styles';
import useDeduplicatedSubscription from '../../core/hooks/useDeduplicatedSubscription';
import { uniqueId } from '/imports/utils/string-utils';
import { getRoomMode } from '/imports/ui/components/pre-flight/room-mode/modes';
import { notifyRoomModeNotApplied } from '/imports/ui/components/pre-flight/room-mode/apply-on-join';

const INSERT_PAGES_MESSAGE_PREFIX = 'app.presentation.insertPages.';
const ROOM_MODE_CHANGED_MESSAGE = 'app.settings.roomMode.changed';
const ROOM_MODE_NOT_APPLIED_MESSAGE = 'app.preFlight.roomMode.notAppliedModeSet';
const ROOM_MODE_IN_USE_MESSAGE = 'app.preFlight.roomMode.notAppliedModeInUse';

const Notifications: React.FC = () => {
  const [registeredAt, setRegisteredAt] = React.useState<string>(new Date().toISOString());
  const [greaterThanLastOne, setGreaterThanLastOne] = React.useState<number>(0);
  const intl = useIntl();

  // Resolve any messageValue that is itself an i18n key (starts with 'app.')
  // so the client-side translation is applied rather than a raw key string.
  const resolveMessageValues = (
    messageValues: Record<string, string>,
  ): Record<string, string> => Object.fromEntries(
    Object.entries(messageValues).map(([k, v]) => [
      k,
      typeof v === 'string' && v.startsWith('app.')
        ? intl.formatMessage({ id: v, defaultMessage: v })
        : v,
    ]),
  );

  const messageIndexRef = React.useRef<{
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]:(...arg: any[]) => void
      }>({
        'app.whiteboard.annotations.poll': NotifyPublishedPoll,
        'app.userList.guest.pendingGuestAlert': pendingGuestAlert,
        'app.notification.userJoinPushAlert': userJoinPushAlert,
        'app.notification.userLeavePushAlert': userLeavePushAlert,
        'app.layoutUpdate.label': layoutUpdate,
        'app.video.ejectedByModerator': cameraEjected,
        'app.video.ejectedByLockSettings': cameraEjected,
      });

  const {
    data: currentUser,
  } = useCurrentUser((u) => ({
    registeredAt: u.registeredAt,
    presenter: u.presenter,
    isModerator: u.isModerator,
  }));

  const {
    data: notificationsStream,
  } = useDeduplicatedSubscription<NotificationResponse>(getNotificationsStream, {
    variables: { initialCursor: '2000-01-01' },
  });

  const notifier = (notification: Notification) => {
    const resolvedValues = resolveMessageValues(notification.messageValues);
    // special guest alert notification, with user name as title
    if (notification.messageId === 'app.userList.guest.pendingGuestAlert') {
      notify(
        <Styled.TitleMessage>{notification.messageValues['0']}</Styled.TitleMessage>,
        notification.notificationType,
        notification.icon,
        null,
        <Styled.ContentMessage>
          <FormattedMessage
            id={notification.messageId}
            // @ts-ignore - JS code
            values={resolvedValues}
            description={notification.messageDescription}
          />
        </Styled.ContentMessage>,
        true,
      );
    } else if (notification.messageId === ROOM_MODE_NOT_APPLIED_MESSAGE) {
      // Shares the pre-flight's toast, which may already offer the pick.
      notifyRoomModeNotApplied(intl, 'modeSet');
    } else if (notification.messageId === ROOM_MODE_IN_USE_MESSAGE) {
      notifyRoomModeNotApplied(intl, 'modeInUse');
    } else if (notification.messageId === 'app.notification.presenterRequestApproved') {
      notify(
        <>
          <FormattedMessage
            id="app.notification.presenterRequestApproved.title"
            // @ts-ignore - JS code
            values={{ presenterName: <strong>{notification.messageValues.presenterName}</strong> }}
            description="Title for presenter request approved notification"
          />
          <Styled.ContentMessage>
            <FormattedMessage
              id={notification.messageId}
              // @ts-ignore - JS code
              values={resolvedValues}
              description={notification.messageDescription}
            />
          </Styled.ContentMessage>
        </>,
        notification.notificationType,
        notification.icon,
      );
    } else {
      // The server sends the mode's id: its name is translated here.
      if (notification.messageId === ROOM_MODE_CHANGED_MESSAGE) {
        const mode = getRoomMode(notification.messageValues['0'] ?? null);
        if (mode) resolvedValues['0'] = intl.formatMessage(mode.name);
      }
      notify(
        <FormattedMessage
          id={notification.messageId}
          // @ts-ignore - JS code
          values={resolvedValues}
          description={notification.messageDescription}
        />,
        notification.notificationType,
        notification.icon,
        // Each outcome of an insert of pages is a toast of its own: toasts with the same message merge.
        notification.messageId.startsWith(INSERT_PAGES_MESSAGE_PREFIX)
          ? { toastId: uniqueId('insert-pages-outcome-') }
          : undefined,
      );
    }
  };

  useEffect(() => {
    if (currentUser && currentUser.registeredAt) {
      if (registeredAt !== currentUser.registeredAt) {
        setRegisteredAt(currentUser.registeredAt);
      }
    }
  }, [currentUser]);

  useEffect(() => {
    if (notificationsStream && notificationsStream.notification_stream.length > 0) {
      notificationsStream.notification_stream.forEach((notification: Notification) => {
        const createdAt = new Date(notification.createdAt).getTime();
        if (createdAt > greaterThanLastOne) {
          setGreaterThanLastOne(createdAt);
          // Do something with the notification
          if (messageIndexRef.current[notification.messageId]) {
            messageIndexRef.current[notification.messageId](
              notification,
              notifier,
              currentUser?.isModerator,
              currentUser?.presenter,
            );
          } else {
            notifier(notification);
          }
        }
      });
    }
  }, [notificationsStream]);
  return null;
};

export default Notifications;
