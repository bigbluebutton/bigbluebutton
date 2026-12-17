import { UploadedFile } from '/imports/ui/services/file-upload';

export type AttachmentView = 'message' | 'preview' | 'composer';
export type AttachmentRenderer = 'image' | 'label' | 'icon' | null;

type AttachmentViews = Record<AttachmentView, AttachmentRenderer>;

const IMAGE_VIEWS: AttachmentViews = {
  message: 'image',
  preview: 'image',
  composer: 'image',
};

const DEFAULT_VIEWS: AttachmentViews = {
  message: null,
  preview: 'label',
  composer: 'icon',
};

const VIEWS_BY_MIME: Record<string, AttachmentViews> = {
  'image/png': IMAGE_VIEWS,
  'image/jpeg': IMAGE_VIEWS,
  'image/gif': IMAGE_VIEWS,
  'image/webp': IMAGE_VIEWS,
};

export const attachmentRenderer = (
  attachment: UploadedFile,
  view: AttachmentView,
): AttachmentRenderer => VIEWS_BY_MIME[attachment.mime]?.[view] ?? DEFAULT_VIEWS[view];

export default attachmentRenderer;
