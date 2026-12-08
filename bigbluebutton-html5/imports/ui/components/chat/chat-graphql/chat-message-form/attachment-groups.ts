export type FileUploadGroup = 'image' | 'file';

export interface ChatAttachmentGroup {
  group: FileUploadGroup;
  enabled: boolean;
}

export const enabledAttachmentGroups = (
  imageAttachmentsEnabled: boolean,
  fileAttachmentsEnabled: boolean,
): ChatAttachmentGroup[] => [
  { group: 'image', enabled: imageAttachmentsEnabled },
  { group: 'file', enabled: fileAttachmentsEnabled },
];

export default enabledAttachmentGroups;
