import type { StagedFile } from './staged-files/component';

// What the chat form keeps per chat while the participant composes a message with files. It
// lives outside the component so that switching chats does not drop it.
export const stagedFilesByChat = new Map<string, StagedFile[]>();
export const uploadsInFlightByChat = new Set<string>();
export const uploadAbortByChat = new Map<string, AbortController>();

// The browser keeps the memory of a staged file's preview until its object URL is revoked.
export const discardAllStagedFiles = () => {
  uploadAbortByChat.forEach((controller) => controller.abort());
  stagedFilesByChat.forEach((files) => files.forEach(({ previewUrl }) => {
    if (previewUrl.startsWith('blob:')) URL.revokeObjectURL(previewUrl);
  }));
  stagedFilesByChat.clear();
  uploadsInFlightByChat.clear();
  uploadAbortByChat.clear();
};

// A value below 1 means 10, as the server reads it.
export const maxAttachmentsPerMessage = (): number => {
  const configured = window.meetingClientSettings.public.chat.maxAttachmentsPerMessage;
  return Number.isInteger(configured) && configured > 0 ? configured : 10;
};
