import React, { useCallback, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { defineMessages, useIntl } from 'react-intl';
import DownloadIcon from '@mui/icons-material/Download';
import InsertDriveFileIcon from '@mui/icons-material/InsertDriveFile';
import {
  fetchFile,
  FILE_EXTENSIONS,
  fileTypeLabel,
  IMAGE_EXTENSIONS,
  useSignedFileUrl,
} from '/imports/ui/services/file-upload';
import type { UploadedFile } from '/imports/ui/services/file-upload';
import logger from '/imports/startup/client/logger';
import { formatFileSize } from '/imports/ui/components/chat/chat-graphql/chat-message-form/staged-files/component';
import attachmentRenderer from './views';
import { parseAttachments } from './service';
import ImageViewer from './image-viewer/component';
import Styled from './styles';

interface ChatMessageAttachmentsProps {
  messageMetadata: string;
  onOpen?: (attachment: UploadedFile) => void;
  onViewerOpenChange?: (open: boolean, afterResume?: () => void) => void;
}

interface AttachmentImageProps {
  attachment: UploadedFile;
  card: boolean;
  onOpen?: (attachment: UploadedFile, trigger: HTMLButtonElement) => void;
}

const messages = defineMessages({
  download: { id: 'app.chat.attachments.download' },
});

interface AttachmentFileProps {
  attachment: UploadedFile;
}

const AttachmentImage: React.FC<AttachmentImageProps> = ({ attachment, card, onOpen }) => {
  const src = useSignedFileUrl(attachment.url, IMAGE_EXTENSIONS);

  if (!src) return null;

  return (
    <Styled.ImageButton
      type="button"
      className={`bbb-chat-attachment${card ? ' bbb-chat-attachment--card' : ''}`}
      data-test="chatAttachmentImage"
      onClick={(event) => {
        event.stopPropagation();
        onOpen?.(attachment, event.currentTarget);
      }}
      $card={card}
    >
      <Styled.Image
        className="bbb-chat-attachment__image"
        src={src}
        alt={attachment.name}
        $card={card}
      />
    </Styled.ImageButton>
  );
};

const AttachmentFile: React.FC<AttachmentFileProps> = ({ attachment }) => {
  const intl = useIntl();
  const download = async () => {
    try {
      const response = await fetchFile(attachment.url, FILE_EXTENSIONS);
      const objectUrl = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = attachment.name;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    } catch (error) {
      logger.error({
        logCode: 'chat_attachment_download_failed',
        extraInfo: { error, attachment: attachment.name },
      }, 'Failed to download chat attachment');
    }
  };

  return (
    <Styled.File
      className="bbb-chat-attachment__file"
      data-test="chatAttachmentFile"
    >
      <Styled.FileIcon className="bbb-chat-attachment__file-icon" aria-hidden="true">
        <InsertDriveFileIcon fontSize="inherit" />
      </Styled.FileIcon>
      <Styled.FileDetails>
        <Styled.FileName className="bbb-chat-attachment__file-name" title={attachment.name}>
          {attachment.name}
        </Styled.FileName>
        <Styled.FileMeta className="bbb-chat-attachment__file-meta">
          {fileTypeLabel(attachment.name, attachment.mime)}
          {' · '}
          {formatFileSize(attachment.size)}
        </Styled.FileMeta>
      </Styled.FileDetails>
      <Styled.FileDownload
        type="button"
        className="bbb-chat-attachment__download"
        data-test="chatAttachmentDownload"
        aria-label={intl.formatMessage(messages.download, { name: attachment.name })}
        onClick={download}
      >
        <DownloadIcon fontSize="small" />
      </Styled.FileDownload>
    </Styled.File>
  );
};

const ChatMessageAttachments: React.FC<ChatMessageAttachmentsProps> = ({
  messageMetadata,
  onOpen,
  onViewerOpenChange,
}) => {
  const [viewerAttachment, setViewerAttachment] = useState<UploadedFile | null>(null);
  const viewerTrigger = useRef<{
    button: HTMLButtonElement;
    message: HTMLElement | null;
    index: number;
  } | null>(null);
  const attachments = parseAttachments(messageMetadata);
  const imageAttachments = attachments
    .filter((attachment) => attachmentRenderer(attachment, 'message') === 'image');
  const fileAttachments = attachments
    .filter((attachment) => attachmentRenderer(attachment, 'message') === 'file');

  const restoreFocus = useCallback(() => {
    const stored = viewerTrigger.current;
    if (!stored) return;
    const fallback = stored.message?.isConnected && stored.index >= 0
      ? stored.message.querySelectorAll<HTMLButtonElement>('[data-test="chatAttachmentImage"]')[stored.index]
      : null;
    (stored.button.isConnected ? stored.button : fallback)?.focus();
  }, []);

  if (imageAttachments.length === 0 && fileAttachments.length === 0) return null;

  const card = imageAttachments.length === 1;
  const images = imageAttachments.map((attachment) => (
    <AttachmentImage
      key={attachment.url}
      attachment={attachment}
      card={card}
      onOpen={(selected, trigger) => {
        const message = trigger.closest<HTMLElement>('[data-test="chatMessageItem"]');
        const index = message
          ? Array.from(message.querySelectorAll('[data-test="chatAttachmentImage"]')).indexOf(trigger)
          : -1;
        setViewerAttachment(selected);
        viewerTrigger.current = { button: trigger, message, index };
        onViewerOpenChange?.(true);
        onOpen?.(selected);
      }}
    />
  ));

  return (
    <>
      <Styled.Attachments className="bbb-chat-attachments" data-test="chatAttachments">
        {images.length > 0 && (card ? images : (
          <Styled.Gallery className="bbb-chat-attachments__gallery">
            {images}
          </Styled.Gallery>
        ))}
        {fileAttachments.length > 0 && (
          <Styled.FileList>
            {fileAttachments.map((attachment) => (
              <AttachmentFile key={attachment.url} attachment={attachment} />
            ))}
          </Styled.FileList>
        )}
      </Styled.Attachments>
      {viewerAttachment && (
        <ImageViewer
          attachment={viewerAttachment}
          onClose={() => {
            flushSync(() => setViewerAttachment(null));
            onViewerOpenChange?.(false, restoreFocus);
          }}
        />
      )}
    </>
  );
};

export default ChatMessageAttachments;
