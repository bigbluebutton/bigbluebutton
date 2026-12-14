import React, { useEffect } from 'react';
import injectNotify from '/imports/ui/components/common/toast/inject-notify/component';
import { PANELS, ACTIONS } from '/imports/ui/components/layout/enums';
import Styled from './styles';

interface ChatPushAlertProps {
  notify: (...args: unknown[]) => void;
  chatId: string;
  title: React.ReactNode;
  content: React.ReactNode;
  alertDuration: number;
  layoutContextDispatch: (...args: unknown[]) => void;
}

const ChatPushAlert: React.FC<ChatPushAlertProps> = (props) => {
  useEffect(() => {
    showNotify();
  });

  const openChat = (chatId: string) => {
    const { layoutContextDispatch } = props;

    layoutContextDispatch({
      type: ACTIONS.SET_SIDEBAR_CONTENT_IS_OPEN,
      value: true,
    });
    layoutContextDispatch({
      type: ACTIONS.SET_ID_CHAT_OPEN,
      value: chatId,
    });
    layoutContextDispatch({
      type: ACTIONS.SET_SIDEBAR_CONTENT_PANEL,
      value: PANELS.CHAT,
    });
  };

  // The title is the one keyboard stop of the toast.
  const titleLink = (title: React.ReactNode, chatId: string) => (
    <Styled.TitleButton
      key={chatId}
      type="button"
      onClick={() => openChat(chatId)}
    >
      {title}
    </Styled.TitleButton>
  );

  // The content only widens the click target for the mouse; the title button above does the same for the keyboard.
  const contentLink = (content: React.ReactNode, chatId: string) => (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div
      key={chatId}
      onClick={() => openChat(chatId)}
    >
      {content}
    </div>
  );

  const showNotify = () => {
    const {
      notify,
      chatId,
      title,
      content,
      alertDuration,
    } = props;

    return notify(
      titleLink(title, chatId),
      'info',
      'chat',
      { autoClose: alertDuration },
      contentLink(content, chatId),
      true,
    );
  };

  return null;
};

export default injectNotify(ChatPushAlert);
