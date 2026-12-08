import React from 'react';
import {
  IMAGE_EXTENSIONS,
  useSignedFileUrl,
} from '/imports/ui/services/file-upload';
import type { UploadedFile } from '/imports/ui/services/file-upload';
import attachmentRenderer from './views';
import Styled from './styles';

interface ChatMessageAttachmentsProps {
  messageMetadata: string;
  onOpen?: (attachment: UploadedFile) => void;
}

interface AttachmentImageProps {
  attachment: UploadedFile;
  card: boolean;
  onOpen?: (attachment: UploadedFile) => void;
}

const AttachmentImage: React.FC<AttachmentImageProps> = ({ attachment, card, onOpen }) => {
  const src = useSignedFileUrl(attachment.url, IMAGE_EXTENSIONS);

  if (!src) return null;

  return (
    <Styled.ImageButton
      type="button"
      className={`bbb-chat-attachment${card ? ' bbb-chat-attachment--card' : ''}`}
      data-test="chatAttachmentImage"
      onClick={() => onOpen?.(attachment)}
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

const parseAttachments = (messageMetadata: string): UploadedFile[] => {
  try {
    const metadata = JSON.parse(messageMetadata) as { attachments?: unknown };
    return Array.isArray(metadata.attachments) ? metadata.attachments as UploadedFile[] : [];
  } catch {
    return [];
  }
};

const ChatMessageAttachments: React.FC<ChatMessageAttachmentsProps> = ({
  messageMetadata,
  onOpen,
}) => {
  const attachments = parseAttachments(messageMetadata)
    .filter((attachment) => attachmentRenderer(attachment, 'message') === 'image');

  if (attachments.length === 0) return null;

  const card = attachments.length === 1;
  const images = attachments.map((attachment) => (
    <AttachmentImage
      key={attachment.url}
      attachment={attachment}
      card={card}
      onOpen={onOpen}
    />
  ));

  return (
    <Styled.Attachments className="bbb-chat-attachments" data-test="chatAttachments">
      {card ? images : (
        <Styled.Gallery className="bbb-chat-attachments__gallery">
          {images}
        </Styled.Gallery>
      )}
    </Styled.Attachments>
  );
};

export default ChatMessageAttachments;
