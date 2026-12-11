import { RedisMessage } from '../types';
import {isBreakout, throwErrorIfInvalidInput, throwErrorIfNotModerator} from "../imports/validation";
import {ValidationError} from "../types/ValidationError";

// The allowed keys: keep in step with RoomConfig.Keys in bbb-common-message.
const ROOM_CONFIG_FEATURES = [
  'virtualBackgrounds',
  'userReactions',
  'reactions',
  'raiseHand',
  'polls',
  'quizzes',
  'breakoutRooms',
  'allowStartStopRecording',
];

export default function buildRedisMessage(sessionVariables: Record<string, unknown>, input: Record<string, unknown>): RedisMessage {
  throwErrorIfNotModerator(sessionVariables);
  // Akka refuses it too (UpdateRoomConfigCmdMsgHdlr), but only after answering true,
  // and with ejectOnViolation on it ejects the moderator from the breakout.
  if (isBreakout(sessionVariables)) {
    throw new ValidationError('Room config cannot be changed in a breakout room.', 400);
  }
  throwErrorIfInvalidInput(input,
      [
        {name: 'roomConfig', type: 'json', required: true},
      ]
  )

  // Only the features that change are sent, each one on or off.
  const changes = input.roomConfig as Record<string, unknown>;
  if (Array.isArray(changes) || Object.keys(changes).length === 0) {
    throw new ValidationError('Invalid roomConfig: expected at least one feature.', 400);
  }
  Object.keys(changes).forEach((feature) => {
    if (!ROOM_CONFIG_FEATURES.includes(feature)) {
      throw new ValidationError(`Invalid roomConfig: unknown feature ${feature}.`, 400);
    }
    if (typeof changes[feature] !== 'boolean') {
      throw new ValidationError(`Invalid roomConfig: ${feature} must be true or false.`, 400);
    }
  });

  const eventName = 'UpdateRoomConfigCmdMsg';

  const routing = {
    meetingId: sessionVariables['x-hasura-meetingid'] as String,
    userId: sessionVariables['x-hasura-userid'] as String
  };

  const header = {
    name: eventName,
    meetingId: routing.meetingId,
    userId: routing.userId
  };

  const body = {
    changes,
    setBy: routing.userId,
  };

  return { eventName, routing, header, body };
}
