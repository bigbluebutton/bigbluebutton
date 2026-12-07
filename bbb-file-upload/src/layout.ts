// Part of the recording format; see docs/docs/development/recording.md.
export const UPLOADS_DIRECTORY = 'file-uploads';
export const MEETING_ID = /^[0-9a-f]{40}-[0-9]+$/;
export const STORED_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(png|jpg|gif|webp)$/;
export function validLayout(meetingId: string, name: string): boolean { return MEETING_ID.test(meetingId) && STORED_NAME.test(name); }
