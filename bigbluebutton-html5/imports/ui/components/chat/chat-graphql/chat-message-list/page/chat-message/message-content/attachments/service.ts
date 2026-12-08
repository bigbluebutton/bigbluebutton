import type { IntlShape } from 'react-intl';
import type { UploadedFile } from '/imports/ui/services/file-upload';

export const parseAttachments = (messageMetadata: string | null | undefined): UploadedFile[] => {
  try {
    const metadata = JSON.parse(messageMetadata || '{}') as { attachments?: unknown };
    return Array.isArray(metadata.attachments) ? metadata.attachments as UploadedFile[] : [];
  } catch {
    return [];
  }
};

export const attachmentLabel = (intl: IntlShape, attachment: UploadedFile) => (
  intl.formatMessage({ id: 'app.chat.attachedFile', defaultMessage: '[Attached file] {name}' }, {
    name: attachment.name,
  })
);

export const attachmentSummary = (intl: IntlShape, attachments: UploadedFile[]) => {
  if (attachments.length === 0) return '';
  const remaining = attachments.length > 1 ? ` +${attachments.length - 1}` : '';
  return `${attachmentLabel(intl, attachments[0])}${remaining}`;
};
