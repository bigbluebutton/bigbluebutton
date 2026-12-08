import { UploadedFile } from '/imports/ui/services/file-upload';

export type AttachmentView = 'message' | 'preview' | 'composer';
export type AttachmentRenderer = 'image' | 'file' | 'label' | 'icon' | null;

type AttachmentViews = Record<AttachmentView, AttachmentRenderer>;

const IMAGE_VIEWS: AttachmentViews = {
  message: 'image',
  preview: 'image',
  composer: 'image',
};

const FILE_VIEWS: AttachmentViews = {
  message: 'file',
  preview: 'label',
  composer: 'icon',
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
  'application/pdf': FILE_VIEWS,
  'video/mp4': FILE_VIEWS,
  'audio/mpeg': FILE_VIEWS,
  'application/x-7z-compressed': FILE_VIEWS,
  'application/vnd.rar': FILE_VIEWS,
  'application/x-tar': FILE_VIEWS,
  'application/gzip': FILE_VIEWS,
  'application/x-bzip2': FILE_VIEWS,
  'application/x-xz': FILE_VIEWS,
  'application/zstd': FILE_VIEWS,
  'application/zip': FILE_VIEWS,
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': FILE_VIEWS,
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': FILE_VIEWS,
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': FILE_VIEWS,
  'application/vnd.oasis.opendocument.text': FILE_VIEWS,
  'application/vnd.oasis.opendocument.spreadsheet': FILE_VIEWS,
  'application/vnd.oasis.opendocument.presentation': FILE_VIEWS,
  'text/plain; charset=utf-8': FILE_VIEWS,
};

export const attachmentRenderer = (
  attachment: UploadedFile,
  view: AttachmentView,
): AttachmentRenderer => VIEWS_BY_MIME[attachment.mime]?.[view] ?? DEFAULT_VIEWS[view];

export default attachmentRenderer;
