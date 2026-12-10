import React from 'react';
import { defineMessages, useIntl } from 'react-intl';
import Auth from '/imports/ui/services/auth';
import Styled, { DeleteMessage } from './styles';
import { ChatEvents } from '/imports/ui/core/enums/chat';
import { getFirstVisibleLineHtml } from '/imports/ui/components/chat/chat-graphql/service';
import AttachmentPreview from '../message-content/attachments/preview/component';

const intlMessages = defineMessages({
  deleteMessage: {
    id: 'app.chat.deleteMessage',
    description: '',
  },
});

interface MessageRepliedProps {
  message: string;
  sequence: number;
  deletedByUser: string | null;
  messageMetadata?: string | null;
}

const ChatMessageReplied: React.FC<MessageRepliedProps> = (props) => {
  const {
    message, sequence, deletedByUser, messageMetadata,
  } = props;

  const intl = useIntl();

  return (
    <Styled.Container
      data-test="chatMessageReplied"
      onClick={(e) => {
        e.stopPropagation();
        if (e.target instanceof HTMLAnchorElement) {
          return;
        }
        window.dispatchEvent(
          new CustomEvent(ChatEvents.CHAT_FOCUS_MESSAGE_REQUEST, {
            detail: {
              sequence,
            },
          }),
        );
      }}
    >
      {!deletedByUser && (
        <Styled.Message>
          <AttachmentPreview messageMetadata={messageMetadata} />
          <Styled.HtmlContent
            // eslint-disable-next-line react/no-danger
            dangerouslySetInnerHTML={{ __html: getFirstVisibleLineHtml(message) }}
            $currentUserId={Auth.userID as string | undefined}
          />
        </Styled.Message>
      )}
      {deletedByUser && (
        <DeleteMessage>
          {intl.formatMessage(intlMessages.deleteMessage, { userName: deletedByUser })}
        </DeleteMessage>
      )}
    </Styled.Container>
  );
};

export default ChatMessageReplied;
