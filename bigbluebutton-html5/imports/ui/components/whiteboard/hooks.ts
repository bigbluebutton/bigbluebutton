import { useState, useEffect, useMemo } from 'react';
import {
  CursorCoordinates,
  CursorCoordinatesResponse,
  CURRENT_CURSORS_SUBSCRIPTION,
  CURRENT_PAGE_CURSORS_COORDINATES_STREAM,
  CURRENT_PAGE_WRITERS_SUBSCRIPTION,
  CurrentPageWritersResponse,
  UserWhiteboardCursor,
  UserWhiteboardCursorResponse,
} from './queries';
import useDeduplicatedSubscription from '../../core/hooks/useDeduplicatedSubscription';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import useMeeting from '/imports/ui/core/hooks/useMeeting';
import { filterByMeetingId } from '/imports/ui/core/utils/subscriptionFilters';

interface mergedData extends CursorCoordinates, UserWhiteboardCursor { }

// Custom hook to fetch and merge data
export const useMergedCursorData = () => {
  const { data: meeting } = useMeeting((m) => ({
    meetingId: m.meetingId,
  }));

  const [
    cursorCoordinates,
    setCursorCoordinates,
  ] = useState<{ [key: string]: CursorCoordinates }>({});

  const [
    userCursor,
    setUserCursor,
  ] = useState<{ [key: string]: UserWhiteboardCursor }>({});

  const [
    userCursorMerged,
    setUserCursorMerged,
  ] = useState<mergedData[]>([]);
  // Fetch cursor coordinates
  const { data: cursorUsersSubscriptionData } = useDeduplicatedSubscription<UserWhiteboardCursorResponse>(
    CURRENT_CURSORS_SUBSCRIPTION,
  );
  const filteredCursorUsers = meeting?.meetingId
    ? filterByMeetingId(
      cursorUsersSubscriptionData?.user_whiteboardCursorAccess,
      meeting.meetingId,
      CURRENT_CURSORS_SUBSCRIPTION,
      (u) => ({ mismatchedUserId: u.userId, mismatchedName: u.name }),
    )
    : [];
  const cursorUsersSubscriptionDataString = JSON.stringify(filteredCursorUsers);

  const { data: cursorCoordinatesData } = useDeduplicatedSubscription<CursorCoordinatesResponse>(
    CURRENT_PAGE_CURSORS_COORDINATES_STREAM,
  );
  const cursorCoordinatesDataString = JSON.stringify(cursorCoordinatesData);

  useEffect(() => {
    if (cursorCoordinatesData) {
      const cursorData = cursorCoordinatesData.pres_page_cursor_stream.reduce((acc, cursor) => {
        acc[cursor.userId] = cursor;
        return acc;
      }, {} as { [key: string]: CursorCoordinates });
      setCursorCoordinates((prev) => {
        return {
          ...prev,
          ...cursorData,
        };
      });
    }
  }, [cursorCoordinatesDataString]);

  useEffect(() => {
    if (filteredCursorUsers.length > 0) {
      const cursorData = filteredCursorUsers.reduce((acc, cursor) => {
        acc[cursor.userId] = cursor;
        return acc;
      }, {} as { [key: string]: UserWhiteboardCursor });
      setUserCursor(cursorData);
    }
  }, [cursorUsersSubscriptionDataString]);

  useEffect(() => {
    if (userCursor) {
      const mergedData = Object.keys(userCursor).map((userId) => {
        const cursor = userCursor[userId];
        const coordinates = cursorCoordinates[userId];
        if (coordinates) {
          return {
            ...coordinates,
            ...cursor,
          };
        }

        return {
          ...cursor,
          userId,
          xPercent: -1,
          yPercent: -1,
        };
      }) as mergedData[];
      setUserCursorMerged(mergedData);
    }
  }, [cursorCoordinates, userCursor]);

  return userCursorMerged;
};

// CURRENT_PAGE_WRITERS_SUBSCRIPTION is answered once for the whole meeting, so while
// hideViewersAnnotation is on it does not list the current user to themself when they are a locked
// viewer. Their own access is taken from user_current.
export const useWhiteboardWriters = (skip: boolean) => {
  const { data } = useDeduplicatedSubscription<CurrentPageWritersResponse>(
    CURRENT_PAGE_WRITERS_SUBSCRIPTION,
    { skip },
  );
  const { data: currentUser } = useCurrentUser((u) => ({
    userId: u.userId,
    name: u.name,
    presenter: u.presenter,
    isModerator: u.isModerator,
    whiteboardWriteAccess: u.whiteboardWriteAccess,
  }));

  return useMemo(() => {
    const writers = data?.user_whiteboardWriteAccess ?? [];
    if (
      !data
      || !currentUser?.userId
      || !(currentUser.whiteboardWriteAccess || currentUser.presenter)
      || writers.some((writer) => writer.userId === currentUser.userId)
    ) return writers;

    return [...writers, {
      userId: currentUser.userId,
      name: currentUser.name ?? '',
      presenter: currentUser.presenter ?? false,
      isModerator: currentUser.isModerator ?? false,
    }];
  }, [data, currentUser]);
};

export default {
  useWhiteboardWriters,
  useMergedCursorData,
};
