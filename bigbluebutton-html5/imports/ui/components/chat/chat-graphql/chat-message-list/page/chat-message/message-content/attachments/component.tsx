import React, {
  useCallback, useEffect, useLayoutEffect, useRef, useState,
} from 'react';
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

interface MessageFocusListener {
  message: HTMLElement;
  listener: () => void;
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
  const viewerTrigger = useRef<{
    button: HTMLButtonElement;
    message: HTMLElement | null;
    index: number;
  } | null>(null);
  const shouldRestoreFocus = useRef(false);
  const messageFocusListener = useRef<MessageFocusListener | null>(null);
  const attachments = parseAttachments(messageMetadata)
    .filter((attachment) => attachmentRenderer(attachment, 'message') === 'image');

  const restoreFocus = useCallback(() => {
    const stored = viewerTrigger.current;
    if (!stored) return;
    const fallback = stored.message?.isConnected && stored.index >= 0
      ? stored.message.querySelectorAll<HTMLButtonElement>('[data-test="chatAttachmentImage"]')[stored.index]
      : null;
    (stored.button.isConnected ? stored.button : fallback)?.focus();
  }, []);

  useLayoutEffect(() => {
    if (viewerAttachment || !shouldRestoreFocus.current) return;
    shouldRestoreFocus.current = false;
    queueMicrotask(restoreFocus);
  }, [restoreFocus, viewerAttachment]);

  useEffect(() => () => {
    if (messageFocusListener.current) {
      const { message, listener } = messageFocusListener.current;
      message.removeEventListener('focus', listener);
    }
  }, []);

  if (attachments.length === 0) return null;

  const card = attachments.length === 1;
  const images = attachments.map((attachment) => (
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
            const storedMessage = viewerTrigger.current?.message;
            if (storedMessage?.classList.contains('chat-message-container-keyboard-focused')) {
              const listener = () => queueMicrotask(restoreFocus);
              messageFocusListener.current = { message: storedMessage, listener };
              storedMessage.addEventListener('focus', listener, { once: true });
            }
            shouldRestoreFocus.current = true;
            setViewerAttachment(null);
            onViewerOpenChange?.(false);
          }}
        />
      )}
    </>
  );
};

export default ChatMessageAttachments;
