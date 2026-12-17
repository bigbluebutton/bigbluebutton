export type FileUploadGroup = 'image' | 'file';

export interface ChatAttachmentGroup {
  group: FileUploadGroup;
  enabled: boolean;
}

export const enabledAttachmentGroups = (
  imageAttachmentsEnabled: boolean,
): ChatAttachmentGroup[] => [
  { group: 'image', enabled: imageAttachmentsEnabled },
];

export default enabledAttachmentGroups;
