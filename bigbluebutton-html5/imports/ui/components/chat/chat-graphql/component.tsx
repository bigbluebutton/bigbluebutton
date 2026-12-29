import React, {
  useEffect,
  useMemo, useRef, useState,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { Button } from '@mui/material';
import KEYS from '/imports/utils/keys';
import BackButton from '/imports/ui/components/chat/chat-graphql/private-back-button/component';
import ChatHeader from './chat-header/component';
import { layoutSelect, layoutSelectInput } from '../../layout/context';
import { Input, Layout } from '../../layout/layoutTypes';
import Styled from './styles';
import ChatMessageListContainer from './chat-message-list/component';
import PrivateChatListContainer from './private-chat-list/component';
import ChatMessageFormContainer from './chat-message-form/component';
import ChatFileDrop from './file-drop/component';
import {
  useIsChatFileAttachmentsEnabled,
  useIsChatImageAttachmentsEnabled,
} from '/imports/ui/services/features';
import { PANELS, ACTIONS } from '/imports/ui/components/layout/enums';
import usePendingChat from '/imports/ui/core/local-states/usePendingChat';
import useChat from '/imports/ui/core/hooks/useChat';
import { Chat as ChatType } from '/imports/ui/Types/chat';
import { layoutDispatch } from '/imports/ui/components/layout/context';
import { GraphqlDataHookSubscriptionResponse } from '/imports/ui/Types/hook';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import { ChatEvents } from '/imports/ui/core/enums/chat';
import {
  colorWhite,
  colorOffWhite,
  colorGrayLight,
  colorDanger,
  btnPrimaryBg,
} from '/imports/ui/stylesheets/styled-components/palette';

const intlMessages = defineMessages({
  messagesTitle: {
    id: 'app.userList.messagesTitle',
    description: 'Title for the messages list',
  },
  titlePublic: {
    id: 'app.chat.titlePublic',
    description: 'title for public chat',
  },
  titlePrivate: {
    id: 'app.chat.titlePrivate',
    description: 'Private chat title',
  },
  titlePrivateToUser: {
    id: 'app.chat.titlePrivateToUser',
    description: 'Private chat title displayed when conversation with a specific user is opened',
  },
});

interface ChatProps {
  publicUnreadMessages: boolean;
  privateUnreadMessages: boolean;
  chatId: string;
  participantName: string;
  allPrivateChats: Partial<ChatType>[];
  shouldShowChatButtons: boolean;
}

interface ChatLoadingProps {
  isRTL: boolean;
}

const Chat: React.FC<ChatProps> = ({
  publicUnreadMessages,
  privateUnreadMessages,
  chatId,
  participantName,
  allPrivateChats,
  shouldShowChatButtons,
}) => {
  const CHAT_CONFIG = window.meetingClientSettings.public.chat;
  const PUBLIC_GROUP_CHAT_ID = CHAT_CONFIG.public_group_id;
  const imageAttachmentsEnabled = useIsChatImageAttachmentsEnabled();
  const fileAttachmentsEnabled = useIsChatFileAttachmentsEnabled();
  const enabledAttachmentGroups = [
    ...(imageAttachmentsEnabled ? ['image'] : []),
    ...(fileAttachmentsEnabled ? ['file'] : []),
  ];

  const isEditingMessage = useRef(false);
  const [privateList, setPrivateList] = useState(false);
  const layoutContextDispatch = layoutDispatch();
  const intl = useIntl();
  const isPrivateChat = chatId !== PUBLIC_GROUP_CHAT_ID;
  const isPublicChat = chatId === PUBLIC_GROUP_CHAT_ID && !privateList;

  const handleClickSelectChat = (selectPublicChat: boolean) => {
    if (selectPublicChat) {
      setPrivateList(false);
      layoutContextDispatch({
        type: ACTIONS.SET_ID_CHAT_OPEN,
        value: PUBLIC_GROUP_CHAT_ID,
      });
    } else if (allPrivateChats.length > 0) {
      // There are private chats (with or without messages), show the private chat list
      setPrivateList(true);
    } else {
      // No private chat exists, stay on public chat
      layoutContextDispatch({
        type: ACTIONS.SET_ID_CHAT_OPEN,
        value: PUBLIC_GROUP_CHAT_ID,
      });
    }
  };

  const handleClickReturnPrivateList = () => {
    if (allPrivateChats.length > 0) {
      // There are private chats, show the list
      setPrivateList(true);
    } else {
      // No private chats, go back to public chat
      layoutContextDispatch({
        type: ACTIONS.SET_ID_CHAT_OPEN,
        value: PUBLIC_GROUP_CHAT_ID,
      });
    }
  };

  React.useEffect(() => {
    const handleMouseDown = (e: MouseEvent) => {
      if (window.getSelection && e.button !== 2) {
        const selection = window.getSelection();
        if (selection) {
          selection.removeAllRanges();
        }
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === KEYS.ESCAPE && isEditingMessage.current) {
        window.dispatchEvent(
          new CustomEvent(ChatEvents.CHAT_CANCEL_EDIT_REQUEST),
        );
      }
    };

    const handleEditingMessage = (e: Event) => {
      if (e instanceof CustomEvent) {
        isEditingMessage.current = true;
      }
    };

    const handleCancelEditingMessage = (e: Event) => {
      if (e instanceof CustomEvent) {
        isEditingMessage.current = false;
      }
    };

    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener(ChatEvents.CHAT_EDIT_REQUEST, handleEditingMessage);
    window.addEventListener(ChatEvents.CHAT_CANCEL_EDIT_REQUEST, handleCancelEditingMessage);

    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener(ChatEvents.CHAT_EDIT_REQUEST, handleEditingMessage);
      window.removeEventListener(ChatEvents.CHAT_CANCEL_EDIT_REQUEST, handleCancelEditingMessage);
    };
  }, []);

  const renderChatPanelContent = () => {
    if (privateList) {
      return (
        <PrivateChatListContainer
          privateChatSelectedCallback={() => setPrivateList(false)}
          chats={allPrivateChats}
        />
      );
    }
    return (
      <>
        {isPrivateChat && (
          <BackButton onClick={handleClickReturnPrivateList} title={participantName} />
        )}
        <ChatMessageListContainer />
        <ChatMessageFormContainer />
      </>
    );
  };

  const privateChatButtonLabel = isPrivateChat && !privateList
    ? intl.formatMessage(intlMessages.titlePrivateToUser, { participantName })
    : intl.formatMessage(intlMessages.titlePrivate);

  return (
    <>
      <ChatHeader />
      <Styled.Separator />
      <Styled.ContentWrapper
        className="bbb-chat"
        id="scroll-box"
      >
        {shouldShowChatButtons ? (
          <Styled.ButtonsWrapper>
            <Button
              variant={isPublicChat ? 'contained' : 'outlined'}
              color="primary"
              size="medium"
              data-test="publicChatButton"
              sx={{
                position: 'relative',
                borderRadius: '16px',
                width: '100%',
                marginRight: '8px',
                padding: '8px 16px',
                textTransform: 'none',
                backgroundColor: isPublicChat ? btnPrimaryBg : colorOffWhite,
                color: isPublicChat ? colorWhite : colorGrayLight,
                border: `1px solid ${btnPrimaryBg}`,
                display: 'block',
                textAlign: 'center',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
              onClick={() => handleClickSelectChat(true)}
            >
              {intl.formatMessage(intlMessages.titlePublic)}
              {publicUnreadMessages && (
                <span
                  data-test="publicUnreadIndicator"
                  style={{
                    position: 'absolute',
                    bottom: '8px',
                    right: '8px',
                    width: '8px',
                    height: '8px',
                    backgroundColor: colorDanger,
                    borderRadius: '50%',
                  }}
                />
              )}
            </Button>
            <Button
              variant={isPrivateChat || privateList ? 'contained' : 'outlined'}
              color="primary"
              size="medium"
              data-test="privateChatButton"
              sx={{
                position: 'relative',
                borderRadius: '16px',
                width: '100%',
                padding: '8px 16px',
                textTransform: 'none',
                backgroundColor: isPrivateChat || privateList ? btnPrimaryBg : colorOffWhite,
                color: isPrivateChat || privateList ? colorWhite : colorGrayLight,
                border: `1px solid ${btnPrimaryBg}`,
                display: 'block',
                textAlign: 'center',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
              onClick={() => handleClickSelectChat(false)}
            >
              {privateChatButtonLabel}
              {privateUnreadMessages && (
                <span
                  data-test="privateUnreadIndicator"
                  style={{
                    position: 'absolute',
                    bottom: '8px',
                    right: '8px',
                    width: '8px',
                    height: '8px',
                    backgroundColor: colorDanger,
                    borderRadius: '50%',
                  }}
                />
              )}
            </Button>
          </Styled.ButtonsWrapper>
        ) : null}
        <ChatFileDrop enabledGroups={enabledAttachmentGroups}>
          {renderChatPanelContent()}
        </ChatFileDrop>
      </Styled.ContentWrapper>
    </>
  );
};

export const ChatLoading: React.FC<ChatLoadingProps> = () => {
  return (
    <Styled.LoadingWrapper>
      <Styled.CircularProgressContainer />
    </Styled.LoadingWrapper>
  );
};

const ChatContainer: React.FC = () => {
  const idChatOpen = layoutSelect((i: Layout) => i.idChatOpen);
  const isRTL = layoutSelect((i: Layout) => i.isRTL);
  const sidebarContent = layoutSelectInput((i: Input) => i.sidebarContent);
  const sidebarContentAuxiliary = layoutSelectInput((i: Input) => i.sidebarContentAuxiliary);
  const layoutContextDispatch = layoutDispatch();
  const { data: chats } = useChat((chat) => {
    return {
      chatId: chat.chatId,
      participant: chat.participant,
      totalUnread: chat.totalUnread,
      public: chat.public,
      totalMessages: chat.totalMessages,
      lastMessage: chat.lastMessage,
      lastMessageMetadata: chat.lastMessageMetadata,
      lastMessageAt: chat.lastMessageAt,
      lastMessageDeletedByName: chat.lastMessageDeletedByName,
    };
  }) as GraphqlDataHookSubscriptionResponse<Partial<ChatType>[]>;

  const [pendingChat, setPendingChat] = usePendingChat();

  const PUBLIC_GROUP_CHAT_ID = window.meetingClientSettings.public.chat.public_group_id;
  const publicUnreadMessages = useMemo(() => (!!chats?.some((chat) => (
    chat.chatId === PUBLIC_GROUP_CHAT_ID
    && chat?.totalUnread
    && chat.totalUnread > 0
  ))), [chats]);
  const privateUnreadMessages = useMemo(() => (!!chats?.some((chat) => (
    chat.chatId !== PUBLIC_GROUP_CHAT_ID
    && chat?.totalUnread
    && chat.totalUnread > 0
  ))), [chats]);

  // All private chats (including empty ones) for navigation
  const allPrivateChats = useMemo(() => (chats || [] as ChatType[]).filter(
    (chat) => !chat.public,
  ), [chats]);

  // Check if any private chat exists (even empty ones)
  const hasAnyPrivateChat = allPrivateChats.length > 0;

  const pendingChatTarget = useMemo(() => {
    if (!pendingChat || !chats) return undefined;
    return chats.find((c) => c.participant?.userId === pendingChat);
  }, [pendingChat, chats]);

  useEffect(() => {
    if (!pendingChatTarget) return;
    setPendingChat('');
    layoutContextDispatch({
      type: ACTIONS.SET_ID_CHAT_OPEN,
      value: pendingChatTarget.chatId,
    });
  }, [pendingChatTarget, setPendingChat, layoutContextDispatch]);

  const resolvedChatId = pendingChatTarget?.chatId ?? idChatOpen;

  let participantName = '';
  const currentChat = chats?.find((chat) => chat.chatId === resolvedChatId);
  if (currentChat && currentChat.participant) {
    participantName = currentChat.participant.name || '';
  }

  const { data: currentUser } = useCurrentUser((c) => ({
    userLockSettings: c?.userLockSettings,
    locked: c?.locked,
  }));

  const isLocked = currentUser?.locked || currentUser?.userLockSettings?.disablePublicChat;

  if (sidebarContent.sidebarContentPanel !== PANELS.CHAT
    && sidebarContentAuxiliary.sidebarContentPanel !== PANELS.CHAT) {
    return null;
  }
  if (!resolvedChatId && !isLocked) {
    if (
      (sidebarContent.isOpen && sidebarContent.sidebarContentPanel === PANELS.CHAT)
      || (sidebarContentAuxiliary.isOpen && sidebarContentAuxiliary.sidebarContentPanel === PANELS.CHAT)
    ) {
      return (
        <>
          <ChatHeader />
          <Styled.Separator />
          <ChatLoading isRTL={isRTL} />
        </>
      );
    }
    return null;
  }

  return (
    <Chat
      publicUnreadMessages={publicUnreadMessages}
      privateUnreadMessages={privateUnreadMessages}
      participantName={participantName}
      chatId={resolvedChatId}
      allPrivateChats={allPrivateChats}
      shouldShowChatButtons={hasAnyPrivateChat || Boolean(pendingChat)}
    />
  );
};

export default ChatContainer;
