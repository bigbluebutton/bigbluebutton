import React from 'react';
import { defineMessages, useIntl } from 'react-intl';
import {
  Container,
  Divider,
  EmojiButton,
  Root,
} from './styles';
import Tooltip from '/imports/ui/components/common/tooltip/component';
import { useIsPinChatMessageEnabled } from '/imports/ui/services/features';
import { fetchFile, IMAGE_EXTENSIONS } from '/imports/ui/services/file-upload';
import type { UploadedFile } from '/imports/ui/services/file-upload';
import logger from '/imports/startup/client/logger';
import { notify } from '/imports/ui/services/notification';

const intlMessages = defineMessages({
  downloadFailed: {
    id: 'app.chat.attachments.downloadFailed',
  },
  reply: {
    id: 'app.chat.toolbar.reply',
    description: 'reply label',
  },
  edit: {
    id: 'app.chat.toolbar.edit',
    description: 'edit label',
  },
  messageActions: {
    id: 'app.chat.toolbar.messageActions',
    description: 'aria label for the group of actions of a chat message',
  },
  editTooltip: {
    id: 'app.chat.header.tooltipEdit',
    description: '',
    defaultMessage: 'Edit message',
  },
  replyTooltip: {
    id: 'app.chat.header.tooltipReply',
    description: '',
    defaultMessage: 'Reply to message',
  },
  pinTooltip: {
    id: 'app.chat.header.tooltipPin',
    description: 'pin message tooltip',
    defaultMessage: 'Pin message',
  },
  unpinTooltip: {
    id: 'app.chat.header.tooltipUnpin',
    description: 'unpin message tooltip',
    defaultMessage: 'Unpin message',
  },
  deleteTooltip: {
    id: 'app.chat.header.tooltipDelete',
    description: '',
    defaultMessage: 'Delete message',
  },
  reactTooltip: {
    id: 'app.chat.header.tooltipReact',
    description: '',
    defaultMessage: 'React to message',
  },
  downloadTooltip: {
    id: 'app.chat.toolbar.downloadAttachments',
    description: 'Download every attachment from this chat message',
    defaultMessage: 'Download attachments',
  },
});

interface ChatMessageToolbarProps {
  isCustomPluginMessage: boolean;
  own: boolean;
  amIModerator: boolean;
  messageSequence: number;
  onReactionPopoverOpenChange(open: boolean): void;
  reactionPopoverIsOpen: boolean;
  hasToolbar: boolean;
  locked: boolean;
  deleted: boolean;
  isPinned: boolean;
  chatReplyEnabled: boolean;
  chatReactionsEnabled: boolean;
  chatEditEnabled: boolean;
  chatDeleteEnabled: boolean;
  onReply: (e: React.MouseEvent<HTMLButtonElement, MouseEvent>) => void;
  onEdit: (e: React.MouseEvent<HTMLButtonElement, MouseEvent>) => void;
  onDelete: (e: React.MouseEvent<HTMLButtonElement, MouseEvent>) => void;
  togglePin: (e: React.MouseEvent<HTMLButtonElement, MouseEvent>) => void;
  isPublicChat: boolean;
  attachments: UploadedFile[];
}

const ChatMessageToolbar: React.FC<ChatMessageToolbarProps> = (props) => {
  const {
    isCustomPluginMessage, deleted, isPinned, messageSequence, own, amIModerator,
    locked, onReactionPopoverOpenChange, reactionPopoverIsOpen, hasToolbar,
    chatDeleteEnabled, chatEditEnabled, chatReactionsEnabled, chatReplyEnabled,
    onDelete, onEdit, onReply, togglePin, isPublicChat, attachments,
  } = props;
  const intl = useIntl();
  const chatPinEnabled = useIsPinChatMessageEnabled();
  const SHOW_PIN_MESSAGE_TOOL = window.meetingClientSettings.public.chat.toolbar.includes('pin');

  // A locked participant can still read the chat, so only the buttons that write to it are hidden.
  const showReplyButton = chatReplyEnabled && !locked;
  const showReactionsButton = chatReactionsEnabled && !locked;
  const showEditButton = chatEditEnabled && own && !isCustomPluginMessage && !locked;
  const showDeleteButton = chatDeleteEnabled && (own || amIModerator) && !locked;
  const showPinMessageButton = chatPinEnabled && SHOW_PIN_MESSAGE_TOOL
    && amIModerator && !isCustomPluginMessage && isPublicChat && !locked;
  const showDownloadButton = attachments.length > 0;

  const downloadAttachments = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    let failed = 0;
    await attachments.reduce(async (previousDownload, attachment) => {
      await previousDownload;
      try {
        const response = await fetchFile(attachment.url, IMAGE_EXTENSIONS);
        const blob = await response.blob();
        const objectUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = attachment.name;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
      } catch (error) {
        failed += 1;
        logger.error({
          logCode: 'chat_attachment_download_failed',
          extraInfo: { error, attachment: attachment.name },
        }, 'Failed to download chat attachment');
      }
    }, Promise.resolve());
    if (failed > 0) notify(intl.formatMessage(intlMessages.downloadFailed, { count: failed }), 'error');
  };

  if ([
    showReplyButton,
    showReactionsButton,
    showEditButton,
    showDeleteButton,
    showPinMessageButton,
    showDownloadButton,
  ].every((showButton) => !showButton) || !hasToolbar || deleted) return null;

  const showDivider = (showReplyButton || showReactionsButton || showPinMessageButton)
    && (showEditButton || showDeleteButton);

  const container = (
    <Container
      className="chat-message-toolbar"
      data-test="chatMessageToolbar"
      role="group"
      aria-label={intl.formatMessage(intlMessages.messageActions)}
    >
      {showReplyButton && (
        <>
          <Tooltip title={intl.formatMessage(intlMessages.replyTooltip)}>
            <EmojiButton
              aria-label={intl.formatMessage(intlMessages.reply, { messageSequence })}
              icon="undo"
              color="light"
              onClick={onReply}
              data-test="replyMessageButton"
            />
          </Tooltip>
        </>
      )}
      {showReactionsButton && (
        <Tooltip title={intl.formatMessage(intlMessages.reactTooltip)}>
          <EmojiButton
            aria-label={intl.formatMessage(intlMessages.reactTooltip)}
            onClick={(e: React.MouseEvent<HTMLButtonElement, MouseEvent>) => {
              e.stopPropagation();
              onReactionPopoverOpenChange(true);
            }}
            svgIcon="reactions"
            color="light"
            data-test="reactMessageButton"
          />
        </Tooltip>
      )}
      {showPinMessageButton && (
        <Tooltip title={intl.formatMessage(isPinned ? intlMessages.unpinTooltip : intlMessages.pinTooltip)}>
          <span>
            <EmojiButton
              aria-label={intl.formatMessage(isPinned ? intlMessages.unpinTooltip : intlMessages.pinTooltip)}
              onClick={togglePin}
              icon={`pin-video_${isPinned ? 'off' : 'on'}`}
              color="light"
              data-test="pinMessageButton"
            />
          </span>
        </Tooltip>
      )}
      {showDownloadButton && (
        <Tooltip title={intl.formatMessage(intlMessages.downloadTooltip)}>
          <EmojiButton
            aria-label={intl.formatMessage(intlMessages.downloadTooltip)}
            onClick={downloadAttachments}
            icon="download"
            color="light"
            data-test="chatMessageDownload"
          />
        </Tooltip>
      )}
      {showDivider && <Divider role="separator" />}
      {showEditButton && (
        <Tooltip title={intl.formatMessage(intlMessages.editTooltip)}>
          <EmojiButton
            aria-label={intl.formatMessage(intlMessages.editTooltip)}
            onClick={onEdit}
            icon="pen_tool"
            color="light"
            data-test="editMessageButton"
          />
        </Tooltip>
      )}
      {showDeleteButton && (
        <Tooltip title={intl.formatMessage(intlMessages.deleteTooltip)}>
          <EmojiButton
            aria-label={intl.formatMessage(intlMessages.deleteTooltip)}
            onClick={onDelete}
            icon="delete"
            color="light"
            data-test="deleteMessageButton"
          />
        </Tooltip>
      )}
    </Container>
  );

  return (
    <Root
      $reactionPopoverIsOpen={reactionPopoverIsOpen}
    >
      {container}
    </Root>
  );
};

export default ChatMessageToolbar;
