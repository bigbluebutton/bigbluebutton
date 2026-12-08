import { FILE_TYPES } from "./types.js";

// Part of the recording format; see docs/docs/development/recording.md.
export const UPLOADS_DIRECTORY = "file-uploads";
export const MEETING_ID = /^[A-Za-z0-9-]+$/;
export const STORED_NAME =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.([a-z0-9]{2,5})$/;
export function validLayout(meetingId: string, name: string): boolean {
  const match = STORED_NAME.exec(name);
  return (
    MEETING_ID.test(meetingId) &&
    Boolean(match && FILE_TYPES.some(({ ext }) => ext === match[1]))
  );
}
