const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
const MEETING_ID = /^[A-Za-z0-9-]+$/;
const FILE_ID = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-' +
  '[89ab][0-9a-f]{3}-[0-9a-f]{12}';

/**
 * Returns the filename from a canonical upload URL for one meeting.
 * @param {string} url upload URL
 * @param {string} meetingId expected meeting id
 * @return {?string} validated filename
 */
export function fileUploadFilename(url, meetingId) {
  if (typeof url !== 'string' || typeof meetingId !== 'string') return null;
  if (!MEETING_ID.test(meetingId)) return null;
  // Keep this rule aligned with FileUploadUrl.Pattern in akka-bbb-apps and
  // FILE_UPLOAD_URL_PATTERN in the HTML5 file-upload service.
  const expression = new RegExp(
      `^/bigbluebutton/fileUpload/${meetingId}/` +
      `(${FILE_ID}\\.([a-z0-9]{2,5}))$`);
  const match = expression.exec(url);
  if (!match || !IMAGE_EXTENSIONS.has(match[2])) return null;
  return match[1];
}

export {IMAGE_EXTENSIONS};
