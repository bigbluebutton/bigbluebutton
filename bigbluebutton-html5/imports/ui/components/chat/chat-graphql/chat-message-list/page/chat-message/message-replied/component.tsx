import React from 'react';
import { defineMessages, useIntl } from 'react-intl';
import Styled, { DeleteMessage } from './styles';
import KEYS from '/imports/utils/keys';
import { ChatEvents } from '/imports/ui/core/enums/chat';
import { getFirstVisibleLineHtml } from '/imports/ui/components/chat/chat-graphql/service';
import VisuallyHiddenStyles from '/imports/ui/components/common/visually-hidden/styles';

const { VisuallyHidden } = VisuallyHiddenStyles;

const intlMessages = defineMessages({
  deleteMessage: {
    id: 'app.chat.deleteMessage',
    description: '',
  },
  inReplyTo: {
    id: 'app.chat.reply.inReplyTo',
    description: '',
  },
});

interface MessageRepliedProps {
  message: string;
  sequence: number;
  deletedByUser: string | null;
  userName: string;
  keyboardFocused: boolean;
  // Runs the jump; the parent defers it until the focus trap of the message is released.
  onNavigate: (jump: () => void) => void;
}

const ChatMessageReplied: React.FC<MessageRepliedProps> = (props) => {
  const {
    message, sequence, deletedByUser, userName, keyboardFocused, onNavigate,
  } = props;

  const intl = useIntl();

  const jumpToOriginal = () => {
    onNavigate(() => {
      window.dispatchEvent(
        new CustomEvent(ChatEvents.CHAT_FOCUS_MESSAGE_REQUEST, {
          detail: {
            sequence,
          },
        }),
      );
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Keys pressed on a link inside the quote belong to the link
    if (e.target !== e.currentTarget) return;
    if (e.key === KEYS.ENTER || e.key === KEYS.SPACE) {
      e.preventDefault();
      e.stopPropagation();
      jumpToOriginal();
    }
  };

  return (
    <Styled.Container
      data-test="chatMessageReplied"
      role="button"
      tabIndex={keyboardFocused ? 0 : -1}
      onKeyDown={handleKeyDown}
      onClick={(e) => {
        e.stopPropagation();
        if (e.target instanceof HTMLAnchorElement) {
          return;
        }
        jumpToOriginal();
      }}
    >
      <VisuallyHidden>
        {intl.formatMessage(intlMessages.inReplyTo, { userName })}
      </VisuallyHidden>
      {!deletedByUser && (
        <Styled.Message>
          <Styled.HtmlContent
            // eslint-disable-next-line react/no-danger
            dangerouslySetInnerHTML={{ __html: getFirstVisibleLineHtml(message) }}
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
