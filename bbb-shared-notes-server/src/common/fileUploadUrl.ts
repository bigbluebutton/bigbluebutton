const FILE_UPLOAD_PATH = '/bigbluebutton/fileUpload/';
const FILE_NAME_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.([a-z0-9]{2,5})$/;

export const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);

export interface FileUploadUrl {
  meetingId: string;
  fileName: string;
  extension: string;
}

export function parseFileUploadUrl(
  value: string,
  expectedMeetingId: string,
  extensions: ReadonlySet<string> = IMAGE_EXTENSIONS,
): FileUploadUrl | undefined {
  if (!value.startsWith(FILE_UPLOAD_PATH) || value.trim() !== value) return undefined;

  const remainder = value.slice(FILE_UPLOAD_PATH.length);
  const parts = remainder.split('/');
  if (parts.length !== 2) return undefined;

  const [meetingId, fileName] = parts;
  if (!/^[A-Za-z0-9-]+$/.test(meetingId) || meetingId !== expectedMeetingId) return undefined;

  const match = FILE_NAME_PATTERN.exec(fileName);
  if (!match || !extensions.has(match[1])) return undefined;

  return { meetingId, fileName, extension: match[1] };
}

export function meetingIdFromDocumentName(documentName: string): string | undefined {
  const prefix = 'bn-document__';
  if (!documentName.startsWith(prefix)) return undefined;
  const meetingId = documentName.slice(prefix.length);
  return /^[A-Za-z0-9-]+$/.test(meetingId) ? meetingId : undefined;
}
