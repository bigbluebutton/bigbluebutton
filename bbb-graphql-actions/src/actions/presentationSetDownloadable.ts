import { RedisMessage } from '../types';
import {throwErrorIfInvalidInput, throwErrorIfNotPresenter} from "../imports/validation";
import {ValidationError} from "../types/ValidationError";

export default function buildRedisMessage(sessionVariables: Record<string, unknown>, input: Record<string, unknown>): RedisMessage {
  throwErrorIfNotPresenter(sessionVariables);
  throwErrorIfInvalidInput(input,
      [
        {name: 'presentationId', type: 'string', required: true},
        {name: 'downloadable', type: 'boolean', required: true},
        {name: 'fileStateType', type: 'string', required: true},
      ]
  )

  const allowedFileStateTypes = ['Original', 'Converted'];
  if (typeof input.fileStateType !== 'string' || !allowedFileStateTypes.includes(input.fileStateType)) {
    throw new ValidationError(
        `Field fileStateType is invalid (allowed ${allowedFileStateTypes.join(' or ')})`,
        400
    );
  }

  const eventName = `SetPresentationDownloadablePubMsg`;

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
    podId: 'DEFAULT_PRESENTATION_POD',
    presentationId: input.presentationId,
    downloadable: input.downloadable,
    fileStateType: input.fileStateType,
  };

  return { eventName, routing, header, body };
}
