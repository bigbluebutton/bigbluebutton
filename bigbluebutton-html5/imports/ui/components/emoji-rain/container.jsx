import React, { useEffect, useRef, useState } from 'react';
import EmojiRain from './component';
import { getEmojisToRain } from './queries';
import useCurrentUser from '../../core/hooks/useCurrentUser';
import useDeduplicatedSubscription from '../../core/hooks/useDeduplicatedSubscription';
import useLockContext from '../lock-viewers/hooks/useLockContext';

const EmojiRainContainer = () => {
  const nowDate = useRef(new Date().toUTCString());

  const {
    data: emojisToRainData,
  } = useDeduplicatedSubscription(getEmojisToRain, {
    variables: {
      initialCursor: nowDate.current,
    },
  });
  const { data: currentUser } = useCurrentUser((u) => ({
    userId: u.userId,
    reactionEmoji: u.reactionEmoji,
  }));
  const { isLocked, lockSettings } = useLockContext();
  const [reactions, setReactions] = useState([]);

  // Keyed on the subscription data so a re-render of the parent does not
  // hand EmojiRain a new array and replay the reactions of the last second.
  useEffect(() => {
    const emojisArray = emojisToRainData?.user_reaction_stream || [];
    setReactions(emojisArray.map((reaction) => ({
      reaction: reaction.reactionEmoji,
      creationDate: new Date(reaction.createdAt),
    })));
  }, [emojisToRainData]);

  // The stream is answered once for the whole meeting, so while hideUserList is on it does not
  // bring a locked viewer their own reactions. They are taken from user_current.
  const ownReactionsAreHidden = isLocked && lockSettings.hideUserList;
  const ownReaction = currentUser?.userId ? currentUser.reactionEmoji ?? 'none' : undefined;
  const previousOwnReaction = useRef(undefined);
  useEffect(() => {
    // undefined: user not loaded yet, whose current reaction is not a new one
    const isNewReaction = previousOwnReaction.current !== undefined
      && ownReaction !== previousOwnReaction.current
      && ownReaction !== 'none';
    previousOwnReaction.current = ownReaction;
    if (isNewReaction && ownReactionsAreHidden) {
      setReactions([{ reaction: ownReaction, creationDate: new Date() }]);
    }
  }, [ownReaction]);

  return <EmojiRain reactions={reactions} />;
};

export default EmojiRainContainer;
