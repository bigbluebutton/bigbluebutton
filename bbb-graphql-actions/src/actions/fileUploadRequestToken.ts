import { RedisMessage } from '../types';
import { throwErrorIfInvalidInput } from '../imports/validation';
import { ValidationError } from '../types/ValidationError';

const SURFACES = new Set(['chat', 'whiteboard', 'sharedNotes']);
const CHAT_SURFACES = new Set(['chat']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default function buildRedisMessage(sessionVariables: Record<string, unknown>, input: Record<string, unknown>): RedisMessage {
  throwErrorIfInvalidInput(input, [
    { name: 'surface', type: 'string', required: true },
    { name: 'requestId', type: 'string', required: true },
    { name: 'chatId', type: 'string', required: false },
  ]);
  const surface = input.surface as string;
  const requestId = input.requestId as string;
  if (!SURFACES.has(surface)) throw new ValidationError('Invalid file upload surface', 400);
  if (!UUID.test(requestId)) throw new ValidationError('Invalid file upload requestId', 400);
  const chatId = CHAT_SURFACES.has(surface) ? (input.chatId as string | undefined) ?? '' : '';
  const eventName = 'FileUploadTokenReqMsg';
  const routing = { meetingId: sessionVariables['x-hasura-meetingid'] as String, userId: sessionVariables['x-hasura-userid'] as String };
  return { eventName, routing, header: { name: eventName, ...routing }, body: { surface, requestId, chatId } };
}
