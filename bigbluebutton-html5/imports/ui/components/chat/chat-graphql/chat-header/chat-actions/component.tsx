/* eslint-disable @typescript-eslint/ban-ts-comment */
import React, {
  useCallback, useEffect, useMemo, useRef, useState,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import BBBMenu from '/imports/ui/components/common/menu/component';
import { layoutSelect } from '/imports/ui/components/layout/context';
import { Layout } from '/imports/ui/components/layout/layoutTypes';
import { useLazyQuery, useMutation } from '@apollo/client';
import { uid } from 'radash';
import {
  GET_CHAT_MESSAGE_HISTORY, getChatMessageHistory,
} from './queries';
import Trigger from '/imports/ui/components/common/control-header/right/component';
import { generateExportedMessages } from './services';
import { getDateString } from '/imports/utils/string-utils';
import { CHAT_PUBLIC_CLEAR_HISTORY } from './mutations';
import useMeetingSettings from '/imports/ui/core/local-states/useMeetingSettings';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import useMeeting from '/imports/ui/core/hooks/useMeeting';
import ConfirmationModal from '/imports/ui/components/common/modal/confirmation/component';
import { useModalRegistration } from '/imports/ui/core/singletons/modalController';

const intlMessages = defineMessages({
  clear: {
    id: 'app.chat.dropdown.clear',
    description: 'Clear button label',
  },
  save: {
    id: 'app.chat.dropdown.save',
    description: 'Clear button label',
  },
  copy: {
    id: 'app.chat.dropdown.copy',
    description: 'Copy button label',
  },
  copySuccess: {
    id: 'app.chat.copySuccess',
    description: 'aria success alert',
  },
  copyErr: {
    id: 'app.chat.copyErr',
    description: 'aria error alert',
  },
  options: {
    id: 'app.chat.dropdown.options',
    description: 'Chat Options',
  },
  clearConfirmationTitle: {
    id: 'app.chat.dropdown.clear.confirmationTitle',
    description: 'Title of the dialog that confirms clearing the public chat',
  },
  clearConfirmationDescription: {
    id: 'app.chat.dropdown.clear.confirmationDescription',
    description: 'Warning shown before the public chat history is cleared',
  },
  clearConfirmButton: {
    id: 'app.chat.dropdown.clear.confirmButton',
    description: 'Button that confirms clearing the public chat',
  },
  clearCancelButton: {
    id: 'app.chat.toolbar.delete.cancelLabel',
    description: 'Button that keeps the public chat history',
  },
});

const ChatActions: React.FC = () => {
  const [MeetingSettings] = useMeetingSettings();
  const chatConfig = MeetingSettings.public.chat;
  const { enableSaveAndCopyPublicChat, clearPublicChatConfirmationStep = true } = chatConfig;
  const intl = useIntl();
  const isRTL = layoutSelect((i: Layout) => i.isRTL);
  const uniqueIdsRef = useRef<string[]>([uid(1), uid(2), uid(3), uid(4)]);
  const downloadOrCopyRef = useRef<'download' | 'copy' | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [userIsModerator, setUserIsModerator] = useState<boolean>(false);
  const [meetingIsBreakout, setMeetingIsBreakout] = useState<boolean>(false);
  const [chatPublicClearHistory] = useMutation(CHAT_PUBLIC_CLEAR_HISTORY);
  const {
    isOpen: isClearModalOpen,
    open: openClearModal,
    close: closeClearModal,
  } = useModalRegistration({
    id: 'chatPublicClearHistoryModal',
    priority: 'high',
  });
  const closeClearModalAndRestoreFocus = useCallback(() => {
    closeClearModal();
    // closeClearModal() gives focus back to the menu item that opened the modal,
    // which stays mounted but hidden, so move it on to the menu trigger.
    setTimeout(() => triggerRef.current?.focus(), 0);
  }, [closeClearModal]);
  const { data: currentUserData, loading: currentUserLoading } = useCurrentUser((u) => ({
    isModerator: u.isModerator,
  }));
  const { data: meetingData, loading: meetingLoading } = useMeeting((m) => ({
    isBreakout: m.isBreakout,
    name: m.name,
  }));

  const [
    getChatMessageHistory,
    {
      error: errorHistory,
      data: dataHistory,
    }] = useLazyQuery<getChatMessageHistory>(GET_CHAT_MESSAGE_HISTORY, { fetchPolicy: 'no-cache' });

  useEffect(() => {
    if (dataHistory) {
      const exportedString = generateExportedMessages(
        dataHistory.chat_message_public,
        intl,
      );
      if (downloadOrCopyRef.current === 'download') {
        const link = document.createElement('a');
        const mimeType = 'text/plain';
        link.setAttribute('download', `bbb-${dataHistory.meeting[0].name}[public-chat]_${getDateString()}.txt`);
        link.setAttribute(
          'href',
          `data: ${mimeType};charset=utf-8,`
          + `${encodeURIComponent(exportedString)}`,
        );
        link.dispatchEvent(new MouseEvent('click', { bubbles: false, cancelable: true, view: window }));
        downloadOrCopyRef.current = null;
      } else if (downloadOrCopyRef.current === 'copy') {
        navigator.clipboard.writeText(exportedString);
        downloadOrCopyRef.current = null;
      }
    }
  }, [dataHistory]);

  // A failed export renders only the error below, which drops the clear
  // confirmation; close its registration so it does not keep the modal slot.
  useEffect(() => {
    if (errorHistory) closeClearModal();
  }, [errorHistory, closeClearModal]);

  useEffect(() => {
    if (currentUserData) {
      setUserIsModerator(!!currentUserData.isModerator);
    }
    if (meetingData) {
      setMeetingIsBreakout(!!meetingData.isBreakout);
    }
  }, [currentUserData, meetingData]);

  const actions = useMemo(() => {
    const dropdownActions = [
      {
        key: uniqueIdsRef.current[0],
        enable: enableSaveAndCopyPublicChat,
        icon: 'download',
        dataTest: 'chatSave',
        label: intl.formatMessage(intlMessages.save),
        onClick: () => {
          getChatMessageHistory();
          downloadOrCopyRef.current = 'download';
        },
      },
      {
        key: uniqueIdsRef.current[1],
        enable: enableSaveAndCopyPublicChat,
        icon: 'copy',
        id: 'clipboardButton',
        dataTest: 'chatCopy',
        label: intl.formatMessage(intlMessages.copy),
        onClick: () => {
          getChatMessageHistory();
          downloadOrCopyRef.current = 'copy';
        },
      },
      {
        key: uniqueIdsRef.current[2],
        enable: true,
        disabled: !userIsModerator,
        icon: 'delete',
        dataTest: 'chatClear',
        label: intl.formatMessage(intlMessages.clear),
        onClick: () => {
          if (clearPublicChatConfirmationStep) {
            openClearModal();
          } else {
            chatPublicClearHistory();
          }
        },
        loading: currentUserLoading || meetingLoading,
      },
    ];
    return dropdownActions.filter((action) => action.enable);
  }, [
    userIsModerator, meetingIsBreakout, currentUserLoading, meetingLoading, intl.locale,
    clearPublicChatConfirmationStep, openClearModal,
  ]);
  if (errorHistory) {
    return (
      <p>
        Error loading chat history:
        {JSON.stringify(errorHistory)}
      </p>
    );
  }

  return (
    <>
      <BBBMenu
        trigger={(
          <Trigger
            label={intl.formatMessage(intlMessages.options)}
            aria-label={intl.formatMessage(intlMessages.options)}
            hideLabel
            icon="more"
            data-test="chatOptionsMenu"
            setRef={(element) => { triggerRef.current = element; }}
            onClick={() => {}}
          />
        )}
        overrideMobileStyles
        opts={{
          id: 'chat-options-dropdown-menu',
          keepMounted: true,
          transitionDuration: 0,
          elevation: 3,
          getcontentanchorel: null,
          fullwidth: 'true',
          anchorOrigin: { vertical: 'bottom', horizontal: isRTL ? 'right' : 'left' },
          transformOrigin: { vertical: 'top', horizontal: isRTL ? 'right' : 'left' },
        }}
        actions={actions}
      />
      {isClearModalOpen && (
        <ConfirmationModal
          isOpen={isClearModalOpen}
          setIsOpen={(value: boolean) => (value ? openClearModal() : closeClearModalAndRestoreFocus())}
          onRequestClose={closeClearModalAndRestoreFocus}
          onConfirm={() => chatPublicClearHistory()}
          title={intl.formatMessage(intlMessages.clearConfirmationTitle)}
          description={intl.formatMessage(intlMessages.clearConfirmationDescription)}
          confirmButtonLabel={intl.formatMessage(intlMessages.clearConfirmButton)}
          cancelButtonLabel={intl.formatMessage(intlMessages.clearCancelButton)}
          confirmButtonColor="danger"
          priority="high"
          confirmButtonDataTest="confirmClearPublicChatButton"
          intl={intl}
        />
      )}
    </>
  );
};

export default ChatActions;
