import {
  useState,
  useEffect,
  useMemo,
  useRef,
} from 'react';
import {
  CursorCoordinates,
  CursorCoordinatesResponse,
  CURRENT_CURSORS_SUBSCRIPTION,
  CURRENT_PAGE_CURSORS_COORDINATES_STREAM,
  UserWhiteboardCursor,
  UserWhiteboardCursorResponse,
} from './queries';
import useDeduplicatedSubscription from '../../core/hooks/useDeduplicatedSubscription';
import useMeeting from '/imports/ui/core/hooks/useMeeting';
import { filterByMeetingId } from '/imports/ui/core/utils/subscriptionFilters';

interface mergedData extends CursorCoordinates, UserWhiteboardCursor { }

type MeetingProjectionArg = Parameters<NonNullable<Parameters<typeof useMeeting>[0]>>[0];

const EMPTY_CURSOR_USERS: UserWhiteboardCursor[] = [];

const projectMeetingForCursorData = (m: MeetingProjectionArg) => ({
  meetingId: m.meetingId,
});

// Custom hook to fetch and merge data
export const useMergedCursorData = () => {
  const { data: meeting } = useMeeting(projectMeetingForCursorData);

  const [
    cursorCoordinates,
    setCursorCoordinates,
  ] = useState<{ [key: string]: CursorCoordinates }>({});

  const [
    userCursor,
    setUserCursor,
  ] = useState<{ [key: string]: UserWhiteboardCursor }>({});

  const prevCursorUsersJsonRef = useRef<string>('');
  const prevCursorCoordsJsonRef = useRef<string>('');

  // Fetch cursor coordinates
  const { data: cursorUsersSubscriptionData } = useDeduplicatedSubscription<UserWhiteboardCursorResponse>(
    CURRENT_CURSORS_SUBSCRIPTION,
  );
  const filteredCursorUsers = useMemo(
    () => (meeting?.meetingId
      ? filterByMeetingId(
        cursorUsersSubscriptionData?.user_whiteboardCursorAccess,
        meeting.meetingId,
        CURRENT_CURSORS_SUBSCRIPTION,
        (u) => ({ mismatchedUserId: u.userId, mismatchedName: u.name }),
      )
      : EMPTY_CURSOR_USERS),
    [cursorUsersSubscriptionData?.user_whiteboardCursorAccess, meeting?.meetingId],
  );

  const { data: cursorCoordinatesData } = useDeduplicatedSubscription<CursorCoordinatesResponse>(
    CURRENT_PAGE_CURSORS_COORDINATES_STREAM,
  );

  useEffect(() => {
    if (!cursorCoordinatesData) return;
    const serialized = JSON.stringify(cursorCoordinatesData);
    if (serialized === prevCursorCoordsJsonRef.current) return;
    prevCursorCoordsJsonRef.current = serialized;

    const cursorData = cursorCoordinatesData.pres_page_cursor_stream.reduce((acc, cursor) => {
      acc[cursor.userId] = cursor;
      return acc;
    }, {} as { [key: string]: CursorCoordinates });
    setCursorCoordinates((prev) => ({
      ...prev,
      ...cursorData,
    }));
  }, [cursorCoordinatesData]);

  useEffect(() => {
    if (filteredCursorUsers.length === 0) return;
    const serialized = JSON.stringify(filteredCursorUsers);
    if (serialized === prevCursorUsersJsonRef.current) return;
    prevCursorUsersJsonRef.current = serialized;

    const cursorData = filteredCursorUsers.reduce((acc, cursor) => {
      acc[cursor.userId] = cursor;
      return acc;
    }, {} as { [key: string]: UserWhiteboardCursor });
    setUserCursor(cursorData);
  }, [filteredCursorUsers]);

  const userCursorMerged = useMemo(() => (
    Object.keys(userCursor).map((userId) => {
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
    }) as mergedData[]
  ), [cursorCoordinates, userCursor]);

  return userCursorMerged;
};

export default {
  useMergedCursorData,
};
