const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
const FILE_ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * Returns the filename from a canonical upload URL for one meeting.
 * @param {string} url upload URL
 * @param {string} meetingId expected meeting id
 * @return {?string} validated filename
 */
export function fileUploadFilename(url, meetingId) {
  if (typeof url !== 'string' || typeof meetingId !== 'string') return null;
  const escapedMeetingId = meetingId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const expression = new RegExp(
      `^/bigbluebutton/fileUpload/${escapedMeetingId}/` +
      `(${FILE_ID}\\.([a-z]+))$`);
  const match = expression.exec(url);
  if (!match || !IMAGE_EXTENSIONS.has(match[2])) return null;
  return match[1];
}

export {IMAGE_EXTENSIONS};
