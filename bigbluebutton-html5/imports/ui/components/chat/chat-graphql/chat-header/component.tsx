import React, { useCallback } from 'react';
import { useMutation, useQuery } from '@apollo/client';
import { defineMessages, useIntl } from 'react-intl';
import { GET_CHAT_DATA, GetChatDataResponse, CLOSE_PRIVATE_CHAT_MUTATION } from './queries';
import { layoutSelect, layoutDispatch } from '/imports/ui/components/layout/context';
import { useShortcut } from '/imports/ui/core/hooks/useShortcut';
import { Layout } from '/imports/ui/components/layout/layoutTypes';
import { PANELS } from '/imports/ui/components/layout/enums';
import PanelHeader from '/imports/ui/components/common/panel-header/component';
import Styled from './styles';

interface ChatHeaderProps {
  chatId: string;
  isPublicChat?: boolean;
  title: string;
}

const intlMessages = defineMessages({
  genericMinimizePanel: {
    id: 'app.sidebarContent.minimizePanelLabel',
    description: 'Generic minimize label for panels',
  },
  messagesTitle: {
    id: 'app.userList.messagesTitle',
    description: 'Title for the messages list',
  },

});

const ChatHeader: React.FC<ChatHeaderProps> = ({
  chatId, isPublicChat, title,
}) => {
  const HIDE_CHAT_AK = useShortcut('hideprivatechat');
  const layoutContextDispatch = layoutDispatch();
  const [updateVisible] = useMutation(CLOSE_PRIVATE_CHAT_MUTATION);
  const closeButtonDataTest = isPublicChat === undefined
    ? undefined
    : `hide${isPublicChat ? 'Public' : 'Private'}Chat`;

  const onBeforeClose = useCallback(() => {
    updateVisible({ variables: { chatId, visible: false } });
  }, [updateVisible, layoutContextDispatch, chatId]);

  return (
    <PanelHeader
      panelId={PANELS.CHAT}
      title={title}
      dataTest="chatTitle"
      closeButtonDataTest={closeButtonDataTest}
      closeButtonProps={{ accessKey: HIDE_CHAT_AK }}
      onBeforeClose={isPublicChat === undefined ? undefined : onBeforeClose}
      customRightButton={isPublicChat ? <Styled.ChatActionsContainer /> : null}
    />
  );
};

const isChatResponse = (data: unknown): data is GetChatDataResponse => {
  return typeof data === 'object' && data !== null && 'chat' in data;
};

const ChatHeaderContainer: React.FC = () => {
  const intl = useIntl();
  const idChatOpen = layoutSelect((i: Layout) => i.idChatOpen);

  const {
    data: chatData,
    loading: chatDataLoading,
    error: chatDataError,
  } = useQuery<GetChatDataResponse>(GET_CHAT_DATA, {
    variables: { chatId: idChatOpen },
    skip: !idChatOpen,
  });

  const title = intl.formatMessage(intlMessages.messagesTitle);
  const header = (
    <ChatHeader
      chatId={idChatOpen}
      isPublicChat={isChatResponse(chatData) ? chatData.chat[0]?.public : undefined}
      title={title}
    />
  );

  if (!idChatOpen || chatDataLoading) return header;
  if (chatDataError) {
    return (
      <>
        {header}
        <div>
          Error:
          {JSON.stringify(chatDataError)}
        </div>
      </>
    );
  }
  if (!isChatResponse(chatData)) {
    return (
      <>
        {header}
        <div>
          Error:
          {JSON.stringify(chatData)}
        </div>
      </>
    );
  }
  return header;
};

export default ChatHeaderContainer;
