import { useEffect, useRef, useState } from 'react';
import { useMutation, useSubscription } from '@apollo/client';
import { USER_AGGREGATE_COUNT_SUBSCRIPTION } from '/imports/ui/core/graphql/queries/users';
import useDeduplicatedSubscription from '/imports/ui/core/hooks/useDeduplicatedSubscription';
import { PRES_STROKE_SUBMIT } from '/imports/ui/components/presentation/mutations';
import { LIVE_STROKE_STREAM } from '../queries';
import { sanitizeShape } from '../service';
import LiveStrokeSender from './sender';
import LiveStrokeViewer from './viewer';

const DEFAULT_INTERVAL = 150;
const MIN_INTERVAL = 50;
const DEFAULT_USER_LIMIT = 50;

/**
 * Strokes shown to others while they are being drawn (public.whiteboard.liveStrokes), as long as
 * the meeting is within the limits of the setting. akka-apps applies those too.
 * @returns {{sender: LiveStrokeSender, viewer: LiveStrokeViewer}|null} null when disabled
 */
const useLiveStrokes = (editor, pageId, { isPresenter, hasWBAccess, isMultiUserActive }) => {
  const {
    enabled = false, interval, userLimit = DEFAULT_USER_LIMIT, presenterOnly = true,
  } = window.meetingClientSettings.public.whiteboard.liveStrokes || {};
  const isAllowedAuthor = presenterOnly
    ? isPresenter && !isMultiUserActive
    : isPresenter || hasWBAccess;
  // Only who can draw needs to know how many would get the strokes.
  const { data: countData } = useDeduplicatedSubscription(USER_AGGREGATE_COUNT_SUBSCRIPTION, {
    skip: !enabled || !isAllowedAuthor || userLimit <= 0,
  });
  const userCount = countData?.user_aggregate?.aggregate?.count ?? 0;
  const isAllowed = Boolean(isAllowedAuthor && (userLimit <= 0 || userCount < userLimit));
  const [submitStroke] = useMutation(PRES_STROKE_SUBMIT);
  const editorRef = useRef(null);
  const pageIdRef = useRef(null);
  editorRef.current = editor;
  pageIdRef.current = pageId;

  const [liveStrokes] = useState(() => enabled && {
    sender: new LiveStrokeSender(async (stroke) => {
      const { data } = await submitStroke({ variables: { pageId: pageIdRef.current, stroke } });
      return Boolean(data?.presStrokeSubmit);
    }, Math.max(MIN_INTERVAL, interval || DEFAULT_INTERVAL)),
    viewer: new LiveStrokeViewer(() => editorRef.current, sanitizeShape),
  });

  // A subscription's data goes through onData and not through state, which would keep only the
  // last of several messages that arrive before a render.
  // It starts with the strokes being drawn at the moment, so there must be a place for them.
  useSubscription(LIVE_STROKE_STREAM, {
    skip: !enabled || !editor || !pageId,
    fetchPolicy: 'no-cache',
    ignoreResults: true,
    onData: ({ data: { data } }) => {
      data?.pres_live_stroke_stream?.forEach((row) => liveStrokes.viewer.receive(row));
    },
  });

  useEffect(() => {
    if (liveStrokes) liveStrokes.sender.setAllowed(isAllowed);
  }, [liveStrokes, isAllowed]);

  useEffect(() => {
    if (!liveStrokes) return;
    liveStrokes.sender.finish('cancelled');
    liveStrokes.viewer.setPage(pageId);
  }, [liveStrokes, pageId]);

  useEffect(() => () => {
    if (!liveStrokes) return;
    liveStrokes.sender.finish('cancelled');
    liveStrokes.viewer.stop();
  }, [liveStrokes]);

  return liveStrokes || null;
};

export default useLiveStrokes;
