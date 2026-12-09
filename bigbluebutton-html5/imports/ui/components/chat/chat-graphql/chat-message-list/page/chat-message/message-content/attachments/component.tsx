import React, { useState } from 'react';
import {
  IMAGE_EXTENSIONS,
  useSignedFileUrl,
} from '/imports/ui/services/file-upload';
import type { UploadedFile } from '/imports/ui/services/file-upload';
import attachmentRenderer from './views';
import { parseAttachments } from './service';
import ImageViewer from './image-viewer/component';
import Styled from './styles';

interface ChatMessageAttachmentsProps {
  messageMetadata: string;
  onOpen?: (attachment: UploadedFile) => void;
  onViewerOpenChange?: (open: boolean) => void;
}

interface AttachmentImageProps {
  attachment: UploadedFile;
  card: boolean;
  onOpen?: (attachment: UploadedFile, trigger: HTMLButtonElement) => void;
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

const ChatMessageAttachments: React.FC<ChatMessageAttachmentsProps> = ({
  messageMetadata,
  onOpen,
  onViewerOpenChange,
}) => {
  const [viewerAttachment, setViewerAttachment] = useState<UploadedFile | null>(null);
  const [viewerTrigger, setViewerTrigger] = useState<HTMLButtonElement | null>(null);
  const attachments = parseAttachments(messageMetadata)
    .filter((attachment) => attachmentRenderer(attachment, 'message') === 'image');

  if (attachments.length === 0) return null;

  const card = attachments.length === 1;
  const images = attachments.map((attachment) => (
    <AttachmentImage
      key={attachment.url}
      attachment={attachment}
      card={card}
      onOpen={(selected, trigger) => {
        setViewerAttachment(selected);
        setViewerTrigger(trigger);
        onViewerOpenChange?.(true);
        onOpen?.(selected);
      }}
    />
  ));

  return (
    <>
      <Styled.Attachments className="bbb-chat-attachments" data-test="chatAttachments">
        {card ? images : (
          <Styled.Gallery className="bbb-chat-attachments__gallery">
            {images}
          </Styled.Gallery>
        )}
      </Styled.Attachments>
      {viewerAttachment && (
        <ImageViewer
          attachment={viewerAttachment}
          onClose={() => {
            const triggerName = viewerAttachment.name;
            setViewerAttachment(null);
            onViewerOpenChange?.(false);
            setTimeout(() => {
              const currentTrigger = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-test="chatAttachmentImage"]'))
                .find((button) => button.querySelector('img')?.alt === triggerName);
              (currentTrigger ?? viewerTrigger)?.focus();
            }, 500);
          }}
        />
      )}
    </>
  );
};

export default ChatMessageAttachments;
