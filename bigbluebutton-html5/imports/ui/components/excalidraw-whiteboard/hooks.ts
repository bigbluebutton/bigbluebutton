import { useEffect, useMemo, useState } from 'react';
import useDeduplicatedSubscription from '/imports/ui/core/hooks/useDeduplicatedSubscription';
import useMeeting from '/imports/ui/core/hooks/useMeeting';
import { filterByMeetingId } from '/imports/ui/core/utils/subscriptionFilters';
import {
  CURSOR_POSITIONS_STREAM,
  CURSOR_USERS_SUBSCRIPTION,
  CursorPosition,
  CursorPositionsResponse,
  CursorUser,
  CursorUsersResponse,
} from './queries';

export interface RemoteCursor extends CursorUser {
  /** Scene coordinates; -1 when the user has no position on the current page. */
  x: number;
  y: number;
}

/** Users allowed to show a cursor, with their last position on the current page. */
export const useRemoteCursors = (): RemoteCursor[] => {
  const { data: meeting } = useMeeting((m) => ({ meetingId: m.meetingId }));
  const [positions, setPositions] = useState<Record<string, CursorPosition>>({});

  const { data: usersData } = useDeduplicatedSubscription<CursorUsersResponse>(CURSOR_USERS_SUBSCRIPTION);
  const users = meeting?.meetingId
    ? filterByMeetingId(
      usersData?.user_whiteboardCursorAccess,
      meeting.meetingId,
      CURSOR_USERS_SUBSCRIPTION,
      (u: CursorUser) => ({ mismatchedUserId: u.userId, mismatchedName: u.name }),
    ) as CursorUser[]
    : [];
  const usersKey = JSON.stringify(users);

  const { data: positionsData } = useDeduplicatedSubscription<CursorPositionsResponse>(CURSOR_POSITIONS_STREAM);
  useEffect(() => {
    const stream = positionsData?.pres_page_cursor_stream;
    if (!stream?.length) return;
    setPositions((prev) => {
      const next = { ...prev };
      stream.forEach((p) => { next[p.userId] = p; });
      return next;
    });
  }, [positionsData]);

  return useMemo(() => users.map((u) => {
    const p = positions[u.userId];
    return { ...u, x: p ? p.xPercent : -1, y: p ? p.yPercent : -1 };
  }), [usersKey, positions]);
};

export default useRemoteCursors;
