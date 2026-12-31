/* eslint-disable @typescript-eslint/ban-ts-comment */
import React, {
  ChangeEvent,
  RefObject,
  useEffect,
  useRef,
  useMemo,
  useCallback,
} from 'react';
import { useLazyQuery, useMutation, useReactiveVar } from '@apollo/client';
import TextareaAutosize from 'react-autosize-textarea';
import { ChatFormCommandsEnum } from 'bigbluebutton-html-plugin-sdk/dist/cjs/ui-commands/chat/form/enums';
import { FillChatFormCommandArguments } from 'bigbluebutton-html-plugin-sdk/dist/cjs/ui-commands/chat/form/types';
import { UI_DATA_LISTENER_SUBSCRIBED } from 'bigbluebutton-html-plugin-sdk/dist/cjs/ui-data/hooks/consts';
import { ChatFormUiDataPayloads } from 'bigbluebutton-html-plugin-sdk/dist/cjs/ui-data/domain/chat/form/types';
import * as PluginSdk from 'bigbluebutton-html-plugin-sdk';
import { layoutSelect } from '/imports/ui/components/layout/context';
import { defineMessages, useIntl } from 'react-intl';
import KEYS from '/imports/utils/keys';
import {
  useIsChatImageAttachmentsEnabled, useIsEditChatMessageEnabled, useIsEmojiPickerEnabled,
} from '/imports/ui/services/features';
import { checkText } from 'smile2emoji';
import AddReactionIcon from '@mui/icons-material/AddReaction';
import SendIcon from '@mui/icons-material/Send';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import Tooltip from '@mui/material/Tooltip';

import Styled from './styles';
import deviceInfo from '/imports/utils/deviceInfo';
import { getAllShortCodes } from '/imports/utils/emoji-utils';
import usePreviousValue from '/imports/ui/hooks/usePreviousValue';
import useChat from '/imports/ui/core/hooks/useChat';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import { Chat } from '/imports/ui/Types/chat';
import { Layout } from '../../../layout/layoutTypes';
import useMeeting from '/imports/ui/core/hooks/useMeeting';
import meetingClientSettingsInitialValues from '/imports/ui/core/initial-values/meetingClientSettings';

import ChatOfflineIndicator from './chat-offline-indicator/component';
import ChatMentionPicker, { MENTION_PICKER_ID } from '../chat-mention-picker/component';
import {
  isMentionLeftBoundary,
  pickedMentionsFromHtml,
  remapDismissedIndexes,
  syncPickedMentions,
  PickedMention,
} from '../service';
import { MentionUser } from '../chat-mention-picker/queries';
import { ChatEvents } from '/imports/ui/core/enums/chat';
import { CHAT_SEND_MESSAGE, CHAT_SET_TYPING } from './mutations';
import Storage from '/imports/ui/services/storage/session';
import { indexOf, without } from '/imports/utils/array-utils';
import { GraphqlDataHookSubscriptionResponse } from '/imports/ui/Types/hook';
import { throttle } from '/imports/utils/throttle';
import logger from '/imports/startup/client/logger';
import { CHAT_EDIT_MESSAGE_MUTATION } from '../chat-message-list/page/chat-message/mutations';
import ChatTypingIndicatorContainer from '../chat-typing-indicator/component';
import { btnPrimaryBg } from '/imports/ui/stylesheets/styled-components/palette';

import {
  LastSentMessageData,
  LastSentMessageResponse,
  USER_LAST_SENT_PRIVATE_CHAT_MESSAGE_QUERY,
  USER_LAST_SENT_PUBLIC_CHAT_MESSAGE_QUERY,
} from './queries';
import Auth from '/imports/ui/services/auth';
import connectionStatus from '/imports/ui/core/graphql/singletons/connectionStatus';
import {
  FILE_TYPES, FileUploadError, lastExtension, uploadErrorMessage, uploadFile,
} from '/imports/ui/services/file-upload';
import StagedFiles, { StagedFile } from './staged-files/component';
import {
  maxAttachmentsPerMessage, stagedFilesByChat, uploadAbortByChat, uploadsInFlightByChat,
} from './staged-uploads';
import { enabledAttachmentGroups, FileUploadGroup } from './attachment-groups';
import { CHAT_FILES_DROPPED } from '../file-drop/component';

const CLOSED_CHAT_LIST_KEY = 'closedChatList';
const START_TYPING_THROTTLE_INTERVAL = 1000;
const MENTIONS_FALLBACK = meetingClientSettingsInitialValues.public.chat.mentions;
type UploadStateListener = (error: string | null, syncDraft?: boolean, submittedText?: string) => void;
const uploadStateListenersByChat = new Map<string, Set<UploadStateListener>>();

export const isChatUploadInFlight = (chatId: string) => uploadsInFlightByChat.has(chatId);

const notifyUploadState = (chatId: string, error: string | null = null, submittedText?: string) => {
  uploadStateListenersByChat.get(chatId)?.forEach((listener) => listener(error, false, submittedText));
};

interface ChatMessageFormProps {
  minMessageLength: number,
  maxMessageLength: number,
  // Lint disable here because this variable can be undefined
  // eslint-disable-next-line react/no-unused-prop-types
  idChatOpen: string,
  isRTL: boolean,
  chatId: string,
  isPublicChat: boolean,
  connected: boolean,
  disabled: boolean,
  locked: boolean,
  partnerIsLoggedOut: boolean,
  title: string,
  getUserLastSentMessage: () => Promise<LastSentMessageData | null>,
}

const messages = defineMessages({
  submitLabel: {
    id: 'app.chat.submitLabel',
    description: 'Chat submit button label',
  },
  inputLabel: {
    id: 'app.chat.inputLabel',
    description: 'Chat message input label',
  },
  emojiButtonLabel: {
    id: 'app.chat.emojiButtonLabel',
    description: 'Chat message emoji picker button label',
  },
  attachButtonLabel: { id: 'app.chat.attachments.attach' },
  inputPlaceholder: {
    id: 'app.chat.inputPlaceholder',
    description: 'Chat message input placeholder',
  },
  errorMaxMessageLength: {
    id: 'app.chat.errorMaxMessageLength',
  },
  errorOnSendMessage: {
    id: 'app.chat.errorOnSendMessage',
  },
  attachmentsSendFailed: { id: 'app.chat.attachments.sendFailed' },
  cancelUploadLabel: { id: 'app.chat.attachments.cancel' },
  filesRefused_editing: { id: 'app.chat.attachments.refused.editing' },
  filesRefused_uploading: { id: 'app.chat.attachments.refused.uploading' },
  filesRefused_unavailable: { id: 'app.chat.attachments.refused.unavailable' },
  errorServerDisconnected: {
    id: 'app.chat.disconnected',
  },
  errorChatLocked: {
    id: 'app.chat.locked',
  },
  singularTyping: {
    id: 'app.chat.singularTyping',
    description: 'used to indicate when 1 user is typing',
  },
  pluralTyping: {
    id: 'app.chat.pluralTyping',
    description: 'used to indicate when multiple user are typing',
  },
  severalPeople: {
    id: 'app.chat.severalPeople',
    description: 'displayed when 4 or more users are typing',
  },
  titlePublic: {
    id: 'app.chat.titlePublic',
    description: 'Public chat title',
  },
  titlePrivateToUser: {
    id: 'app.chat.titlePrivateToUser',
    description: 'Private chat title displayed on a conversation with another user',
  },
});

type EditingMessage = { chatId: string; messageId: string, message: string, messageAsHtml?: string };

type MentionCandidate = { atIndex: number; search: string };

const ChatMessageForm: React.FC<ChatMessageFormProps> = ({
  title,
  disabled,
  partnerIsLoggedOut,
  minMessageLength,
  maxMessageLength,
  chatId,
  isPublicChat,
  connected,
  locked,
  isRTL,
  getUserLastSentMessage,
}) => {
  const intl = useIntl();
  const [hasErrors, setHasErrors] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [message, setMessage] = React.useState('');
  const [stagedFiles, setStagedFiles] = React.useState<StagedFile[]>(() => stagedFilesByChat.get(chatId) ?? []);
  const [uploadingFiles, setUploadingFiles] = React.useState(() => uploadsInFlightByChat.has(chatId));
  const [showEmojiPicker, setShowEmojiPicker] = React.useState(false);
  const [mentionCandidate, setMentionCandidate] = React.useState<MentionCandidate | null>(null);
  const [activeMentionOptionId, setActiveMentionOptionId] = React.useState<string | null>(null);
  const pickedMentionsRef = useRef<PickedMention[]>([]);
  const dismissedMentionIndexesRef = useRef<Set<number>>(new Set());
  const resetMentionState = () => {
    pickedMentionsRef.current = [];
    dismissedMentionIndexesRef.current = new Set();
    setMentionCandidate(null);
  };
  const emojiPickerRef = useRef<HTMLDivElement>(null);
  const emojiPickerButtonRef = useRef<HTMLButtonElement>(null);
  const emojiPickerPreviousFocusRef = useRef<HTMLElement | null>(null);
  const [isTextAreaFocused, setIsTextAreaFocused] = React.useState(false);
  const [repliedMessageId, setRepliedMessageId] = React.useState<string | null>(null);
  const repliedMessageIdRef = useRef<string | null>(null);
  repliedMessageIdRef.current = repliedMessageId;
  const [emojisToExclude, setEmojisToExclude] = React.useState<string[]>([]);
  const editingMessage = React.useRef<EditingMessage | null>(null);
  const textAreaRef: RefObject<TextareaAutosize> = useRef<TextareaAutosize>(null);
  const inputWrapperRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { isMobile } = deviceInfo;
  const prevChatId = usePreviousValue(chatId);
  const messageRef = useRef<string>('');
  const errorRef = useRef<string | null>(null);
  const uploadingRefusalRef = useRef<string>('');
  const messageBeforeEditingRef = useRef<string | null>(null);
  const currentChatIdRef = useRef(chatId);
  currentChatIdRef.current = chatId;
  messageRef.current = message;
  errorRef.current = error;
  uploadingRefusalRef.current = intl.formatMessage(messages.filesRefused_uploading);
  const updateUnsentMessages = (chatId: string, message: string) => {
    const unsentMessages = Storage.getItem('unsentMessages') as Record<string, string> || {};
    unsentMessages[chatId] = message;
    Storage.setItem('unsentMessages', unsentMessages);
  };

  useEffect(() => {
    const listener: UploadStateListener = (uploadError, syncDraft = false, submittedText) => {
      const uploadInFlight = uploadsInFlightByChat.has(chatId);
      setUploadingFiles(uploadInFlight);
      setStagedFiles(stagedFilesByChat.get(chatId) ?? []);
      if (syncDraft) {
        const unsentMessages = Storage.getItem('unsentMessages') as Record<string, string> || {};
        setMessage(unsentMessages[chatId] || '');
      }
      if (submittedText !== undefined && messageRef.current === submittedText) {
        setMessage('');
        resetMentionState();
        setError(null);
        setHasErrors(false);
        setShowEmojiPicker(false);
        window.dispatchEvent(new CustomEvent(ChatEvents.SENT_MESSAGE));
      }
      if (!uploadInFlight && uploadError && currentChatIdRef.current === chatId) {
        setError(uploadError);
        setHasErrors(true);
      } else if (
        !uploadInFlight
        && !uploadError
        && currentChatIdRef.current === chatId
        && errorRef.current === uploadingRefusalRef.current
      ) {
        // The upload the refusal talks about is over, so the refusal is stale.
        setError(null);
        setHasErrors(false);
      }
    };
    const listeners = uploadStateListenersByChat.get(chatId) ?? new Set();
    listeners.add(listener);
    uploadStateListenersByChat.set(chatId, listeners);
    listener(null, true);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) uploadStateListenersByChat.delete(chatId);
    };
  }, [chatId]);

  const [chatSetTyping] = useMutation(CHAT_SET_TYPING);

  const [chatSendMessage, {
    loading: chatSendMessageLoading, error: chatSendMessageError,
  }] = useMutation(CHAT_SEND_MESSAGE);
  const [
    chatEditMessage,
    { loading: chatEditMessageLoading },
  ] = useMutation(CHAT_EDIT_MESSAGE_MUTATION);

  const CHAT_CONFIG = window.meetingClientSettings.public.chat;
  const PUBLIC_CHAT_ID = CHAT_CONFIG.public_id;
  const PUBLIC_GROUP_CHAT_ID = CHAT_CONFIG.public_group_id;
  const AUTO_CONVERT_EMOJI = window.meetingClientSettings.public.chat.autoConvertEmoji;
  const ENABLE_EMOJI_PICKER = useIsEmojiPickerEnabled();
  const ENABLE_TYPING_INDICATOR = CHAT_CONFIG.typingIndicator.enabled;
  const MENTION_MAX_WORDS = CHAT_CONFIG.mentions?.maxWords ?? MENTIONS_FALLBACK.maxWords;
  const DISABLE_EMOJIS = CHAT_CONFIG.disableEmojis;
  const imageAttachmentsEnabled = useIsChatImageAttachmentsEnabled();
  const groups = enabledAttachmentGroups(imageAttachmentsEnabled)
    .filter(({ enabled }) => enabled).map(({ group }) => group);
  const attachmentsEnabled = groups.length > 0;
  const maxAttachments = maxAttachmentsPerMessage();

  const replaceStagedFiles = (files: StagedFile[], targetChatId = chatId) => {
    stagedFilesByChat.set(targetChatId, files);
    if (targetChatId === currentChatIdRef.current) setStagedFiles(files);
  };

  const discardStagedFiles = (files: StagedFile[], targetChatId = chatId) => {
    files.forEach(({ previewUrl }) => {
      if (previewUrl.startsWith('blob:')) URL.revokeObjectURL(previewUrl);
    });
    replaceStagedFiles([], targetChatId);
  };

  const refuseFiles = (reason: 'editing' | 'uploading' | 'unavailable') => {
    setError(intl.formatMessage(messages[`filesRefused_${reason}`]));
    setHasErrors(true);
    return false;
  };

  const focusTextArea = (targetChatId = chatId) => {
    if (!isMobile && currentChatIdRef.current === targetChatId) textAreaRef.current?.textarea.focus();
  };

  const stageFiles = (fileList: FileList | File[]) => {
    if (!attachmentsEnabled) return false;
    if (disabled || partnerIsLoggedOut) return refuseFiles('unavailable');
    if (editingMessage.current) return refuseFiles('editing');
    if (uploadingFiles) return refuseFiles('uploading');
    const current = stagedFilesByChat.get(chatId) ?? [];
    const available = Math.max(0, maxAttachments - current.length);
    const accepted: StagedFile[] = [];
    let nextError: string | null = null;
    Array.from(fileList).forEach((file, index) => {
      if (accepted.length >= available) {
        nextError ??= uploadErrorMessage(
          intl, new FileUploadError('too-many-files', { max: maxAttachments }), file.name,
        );
        return;
      }
      const extension = lastExtension(file.name);
      const type = (FILE_TYPES as readonly {
        group: FileUploadGroup; mime: string; extensions: readonly string[];
      }[]).find(({ group, mime, extensions }) => groups.includes(group)
        && extensions.includes(extension) && (group !== 'image' || file.type === '' || file.type === mime));
      const tooLarge = file.size > window.meetingClientSettings.public.fileUpload.maxFileSizeKb * 1024;
      if (!type || tooLarge) {
        nextError ??= uploadErrorMessage(
          intl, new FileUploadError(tooLarge ? 'too-large' : 'unsupported-type'), file.name,
        );
        return;
      }
      accepted.push({
        id: `${Date.now()}-${index}-${file.name}`,
        file,
        previewUrl: URL.createObjectURL(file),
      });
    });
    if (accepted.length > 0) {
      replaceStagedFiles([...current, ...accepted]);
      setError(null);
      setHasErrors(false);
    }
    if (nextError) {
      setError(nextError);
      setHasErrors(true);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
    return accepted.length > 0;
  };

  const handleUserTyping = (hasError?: boolean) => {
    if (hasError || !ENABLE_TYPING_INDICATOR) return;

    chatSetTyping({
      variables: {
        chatId: chatId === PUBLIC_CHAT_ID ? PUBLIC_GROUP_CHAT_ID : chatId,
      },
    });
  };

  const throttleHandleUserTyping = useMemo(() => throttle(
    handleUserTyping, START_TYPING_THROTTLE_INTERVAL, {
      leading: true,
      trailing: false,
    },
  ), [chatId]);

  useEffect(() => {
    setMessageHint();
    if (!isMobile) {
      if (textAreaRef?.current) textAreaRef.current.textarea.focus();
    }

    return () => {
      const unsentMessage = messageRef.current;
      updateUnsentMessages(chatId, unsentMessage);
    };
  }, []);

  useEffect(() => {
    const handleDroppedFiles = (event: Event) => {
      if (event instanceof CustomEvent && event.detail?.files) stageFiles(event.detail.files);
    };
    window.addEventListener(CHAT_FILES_DROPPED, handleDroppedFiles);
    return () => window.removeEventListener(CHAT_FILES_DROPPED, handleDroppedFiles);
  }, [chatId, attachmentsEnabled, disabled, partnerIsLoggedOut, stagedFiles, uploadingFiles]);

  useEffect(() => {
    // load all shortcodes and aliases for emojis to exclude
    let emojisToExclude = [
      ...DISABLE_EMOJIS,
    ];

    emojisToExclude.forEach(async (shortcode) => {
      const shortcodes = await getAllShortCodes(shortcode);

      emojisToExclude = Array.from(new Set([...emojisToExclude, ...shortcodes]));
      setEmojisToExclude(emojisToExclude);
    });
  }, []);

  useEffect(() => {
    const loadExcludedEmojis = async () => {
      let allExcluded = [...DISABLE_EMOJIS];

      // eslint-disable-next-line no-restricted-syntax
      for (const shortcode of DISABLE_EMOJIS) {
        // eslint-disable-next-line no-await-in-loop
        const shortcodes = await getAllShortCodes(shortcode);
        allExcluded = [...allExcluded, ...shortcodes];
      }

      const newEmojisToExclude = Array.from(new Set(allExcluded));

      setEmojisToExclude(newEmojisToExclude);
    };

    if (DISABLE_EMOJIS?.length > 0) {
      loadExcludedEmojis();
    }
  }, [DISABLE_EMOJIS]);

  useEffect(() => {
    const unsentMessages = Storage.getItem('unsentMessages') as Record<string, string> || {};

    if (prevChatId) {
      const previousDraft = messageBeforeEditingRef.current ?? messageRef.current;
      if (editingMessage.current) {
        window.dispatchEvent(new CustomEvent(ChatEvents.CHAT_CANCEL_EDIT_REQUEST));
      }
      if (repliedMessageId) {
        window.dispatchEvent(new CustomEvent(ChatEvents.CHAT_CANCEL_REPLY_INTENTION));
      }
      updateUnsentMessages(prevChatId, previousDraft);
    }

    const unsentMessage = unsentMessages[chatId] || '';
    setMessage(unsentMessage);
    setStagedFiles(stagedFilesByChat.get(chatId) ?? []);
    resetMentionState();

    if (!isMobile) {
      if (textAreaRef?.current) textAreaRef.current.textarea.focus();
    }
    setError(null);
    setHasErrors(false);
  }, [chatId]);

  useEffect(() => {
    setMessageHint();
  }, [connected, locked, partnerIsLoggedOut]);

  useEffect(() => {
    const shouldRestoreFocus = textAreaRef.current
      && !chatSendMessageLoading
      && isTextAreaFocused
      && document.activeElement !== textAreaRef.current.textarea;

    if (shouldRestoreFocus) {
      textAreaRef.current.textarea.focus();
    }
  }, [chatSendMessageLoading, textAreaRef.current]);

  const setMessageHint = () => {
    let chatDisabledHint = null;

    if (disabled && !partnerIsLoggedOut) {
      if (connected) {
        if (locked) {
          chatDisabledHint = messages.errorChatLocked;
        }
      } else {
        chatDisabledHint = messages.errorServerDisconnected;
      }
    }

    setHasErrors(disabled);
    setError(chatDisabledHint ? intl.formatMessage(chatDisabledHint) : null);
  };

  const handleEmojiSelect = (emojiObject: { native: string }): void => {
    const txtArea = textAreaRef?.current?.textarea;
    if (!txtArea) return;
    const cursor = txtArea.selectionStart;

    setMessage(
      message.slice(0, cursor)
      + emojiObject.native
      + message.slice(cursor),
    );

    const newCursor = cursor + emojiObject.native.length;
    setTimeout(() => txtArea.setSelectionRange(newCursor, newCursor), 10);
  };

  const customCheckText = (input: string): string => {
    const placeholderMap: Record<string, string> = {};

    // Escaped emoticons: a leading backslash prevents the conversion of an
    // emoticon. Consume the backslash and keep the literal text, e.g. "\D:"
    // is sent as "D:" instead of being turned into an emoji. See issue #23344.
    let escapeIndex = 0;
    // eslint-disable-next-line no-param-reassign
    input = input.split(' ').map((word) => {
      if (!word.startsWith('\\')) return word;
      const unescaped = word.slice(1);
      // Only treat the backslash as an escape when it precedes something
      // smile2emoji would actually convert; otherwise leave the text as-is.
      if (checkText(unescaped) === unescaped) return word;
      const placeholder = `__ESCAPED_EMOJI_${escapeIndex}__`;
      escapeIndex += 1;
      placeholderMap[placeholder] = unescaped;
      return placeholder;
    }).join(' ');

    emojisToExclude.forEach((shortcode, index) => {
      const placeholder = `__EXCLUDE_${index}__`;
      const target = `:${shortcode}:`;
      placeholderMap[placeholder] = target;
      // eslint-disable-next-line no-param-reassign
      input = input.split(target).join(placeholder);
    });

    let result = checkText(input);

    Object.entries(placeholderMap).forEach(([placeholder, original]) => {
      result = result.split(placeholder).join(original);
    });

    return result;
  };

  const getMentionCandidateAtCursor = (text: string, cursorPos: number): MentionCandidate | null => {
    // A private chat has a single addressee, so there is nobody to disambiguate with a mention.
    if (!isPublicChat) return null;
    // Both popovers sit in the same box above the textarea, so only one of them opens at a time.
    if (showEmojiPicker) return null;
    const textBeforeCursor = text.slice(0, cursorPos);
    const atIndex = textBeforeCursor.lastIndexOf('@');
    if (atIndex === -1) return null;
    if (dismissedMentionIndexesRef.current.has(atIndex)) return null;
    if (pickedMentionsRef.current.some((mention) => mention.atIndex === atIndex)) return null;
    if (!isMentionLeftBoundary(textBeforeCursor[atIndex - 1])) return null;
    const search = textBeforeCursor.slice(atIndex + 1);
    if (/^\s/.test(search)) return null;
    if (/[\r\n]/.test(search)) return null;
    const words = search.split(/\s+/).filter((word) => word !== '');
    if (words.length > MENTION_MAX_WORDS) return null;
    return { atIndex, search };
  };

  const handleMessageChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    let newMessage = null;
    let newError = null;
    if (AUTO_CONVERT_EMOJI) {
      newMessage = customCheckText(e.target.value);
    } else {
      newMessage = e.target.value;
    }

    if (newMessage.length > maxMessageLength) {
      newError = intl.formatMessage(
        messages.errorMaxMessageLength,
        { maxMessageLength },
      );
      newMessage = newMessage.substring(0, maxMessageLength);
    }
    setMessage(newMessage);
    if (!editingMessage.current) updateUnsentMessages(chatId, newMessage);
    setError(newError);
    throttleHandleUserTyping(newError != null);

    const cursorPos = e.target.selectionStart ?? newMessage.length;

    // Both are derived from the text, so editing a mention away re-arms the picker on its own.
    pickedMentionsRef.current = syncPickedMentions(newMessage, pickedMentionsRef.current);
    dismissedMentionIndexesRef.current = remapDismissedIndexes(
      message,
      newMessage,
      dismissedMentionIndexesRef.current,
    );

    setMentionCandidate(getMentionCandidateAtCursor(newMessage, cursorPos));
  };

  const handleMentionSelect = (user: MentionUser) => {
    const txtArea = textAreaRef?.current?.textarea;
    const cursorPos = txtArea?.selectionStart ?? message.length;
    // The caret can have moved since the candidate was computed, so it is recomputed here:
    // replacing from a stale '@' would eat unrelated text.
    const candidate = getMentionCandidateAtCursor(message, cursorPos);
    if (!candidate) {
      setMentionCandidate(null);
      return;
    }

    const { atIndex } = candidate;
    const { name } = user;
    const newMessage = `${message.slice(0, atIndex)}@${name} ${message.slice(cursorPos)}`;

    pickedMentionsRef.current = [
      ...syncPickedMentions(newMessage, pickedMentionsRef.current)
        .filter((mention) => mention.atIndex !== atIndex),
      { userId: user.userId, name, atIndex },
    ];

    setMessage(newMessage);
    setMentionCandidate(null);
    setTimeout(() => {
      if (txtArea) {
        const newPos = atIndex + name.length + 2;
        txtArea.focus();
        txtArea.setSelectionRange(newPos, newPos);
      }
    }, 0);
  };

  const handleMentionClose = () => {
    if (mentionCandidate) dismissedMentionIndexesRef.current.add(mentionCandidate.atIndex);
    setMentionCandidate(null);
  };

  const handleMentionDismiss = () => setMentionCandidate(null);

  useEffect(() => {
    window.dispatchEvent(new CustomEvent(PluginSdk.ChatFormUiDataNames.CURRENT_CHAT_INPUT_TEXT, {
      detail: {
        text: message,
      },
    }));
  }, [message]);

  useEffect(() => {
    if (editingMessage.current) {
      textAreaRef.current?.dispatchEvent?.('autosize:update');
    }
  }, [message]);

  useEffect(() => {
    const wrapper = inputWrapperRef.current;
    if (!wrapper) return undefined;
    let lastWidth = wrapper.clientWidth;
    // autosize re-measures on input and on window resize only; dragging the
    // panel edge changes the textarea's width with neither.
    const observer = new ResizeObserver(() => {
      if (wrapper.clientWidth === lastWidth) return;
      lastWidth = wrapper.clientWidth;
      textAreaRef.current?.dispatchEvent('autosize:update');
    });
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const handleReplyIntention = (e: Event) => {
      if (e instanceof CustomEvent) {
        setRepliedMessageId(e.detail.messageId);
        textAreaRef.current?.textarea.focus();
      }
    };

    const handleEditingMessage = (e: Event) => {
      if (e instanceof CustomEvent) {
        if (textAreaRef.current) {
          if (messageBeforeEditingRef.current === null) {
            messageBeforeEditingRef.current = messageRef.current;
          }
          editingMessage.current = e.detail;
          setMessage(e.detail.message);
          resetMentionState();
          pickedMentionsRef.current = pickedMentionsFromHtml(e.detail.message, e.detail.messageAsHtml ?? '');
          textAreaRef.current?.textarea.focus();
        }
      }
    };

    const handleCancelEditingMessage = (e: Event) => {
      if (e instanceof CustomEvent) {
        if (editingMessage.current) {
          if (messageBeforeEditingRef.current !== null) {
            setMessage(messageBeforeEditingRef.current);
            messageBeforeEditingRef.current = null;
          }
          resetMentionState();
          editingMessage.current = null;
        }
      }
    };

    const handleCancelReplyIntention = (e: Event) => {
      if (e instanceof CustomEvent) {
        setRepliedMessageId(null);
      }
    };

    window.addEventListener(ChatEvents.CHAT_REPLY_INTENTION, handleReplyIntention);
    window.addEventListener(ChatEvents.CHAT_EDIT_REQUEST, handleEditingMessage);
    window.addEventListener(ChatEvents.CHAT_CANCEL_EDIT_REQUEST, handleCancelEditingMessage);
    window.addEventListener(ChatEvents.CHAT_CANCEL_REPLY_INTENTION, handleCancelReplyIntention);

    return () => {
      window.removeEventListener(ChatEvents.CHAT_REPLY_INTENTION, handleReplyIntention);
      window.removeEventListener(ChatEvents.CHAT_EDIT_REQUEST, handleEditingMessage);
      window.removeEventListener(ChatEvents.CHAT_CANCEL_EDIT_REQUEST, handleCancelEditingMessage);
      window.removeEventListener(ChatEvents.CHAT_CANCEL_REPLY_INTENTION, handleCancelReplyIntention);
    };
  }, []);

  const renderForm = () => {
    const formRef = useRef<HTMLFormElement | null>(null);
    const CHAT_EDIT_ENABLED = useIsEditChatMessageEnabled();
    const hasSelectedTextInChat = useRef(false);

    const handleSubmit = async (
      e: React.FormEvent<HTMLFormElement> | React.KeyboardEvent<HTMLInputElement> | Event,
    ) => {
      e.preventDefault();

      const msg = message;
      const submitChatId = chatId;
      const submitFiles = stagedFilesByChat.get(submitChatId) ?? [];
      const isEditing = Boolean(editingMessage.current);
      const submitReplyId = repliedMessageId;
      const submitEditingMessage = editingMessage.current;

      if (((isEditing || submitFiles.length === 0) && msg.length < minMessageLength)
        || chatSendMessageLoading || chatEditMessageLoading || uploadsInFlightByChat.has(submitChatId)) return;

      if (disabled
        || msg.length > maxMessageLength) {
        setHasErrors(true);
        return;
      }

      const sendCancelEvents = () => {
        if (currentChatIdRef.current !== submitChatId) return;
        if (submitReplyId && repliedMessageIdRef.current === submitReplyId) {
          window.dispatchEvent(
            new CustomEvent(ChatEvents.CHAT_CANCEL_REPLY_INTENTION),
          );
        }
        if (submitEditingMessage
          && editingMessage.current?.messageId === submitEditingMessage.messageId) {
          window.dispatchEvent(
            new CustomEvent(ChatEvents.CHAT_CANCEL_EDIT_REQUEST),
          );
        }
      };

      // The ids the sender picked, in message order: the server resolves the mentions against
      // the participant list and ignores anything it can't confirm.
      const pickedMentions = [...pickedMentionsRef.current]
        .sort((a, b) => a.atIndex - b.atIndex)
        .map(({ userId, name }) => ({ userId, name }));
      const mentionMetadata = pickedMentions.length > 0 ? { mentions: pickedMentions } : null;

      if (isEditing && editingMessage.current) {
        try {
          await chatEditMessage({
            variables: {
              chatId: editingMessage.current.chatId,
              messageId: editingMessage.current.messageId,
              chatMessageInMarkdownFormat: msg,
              metadata: mentionMetadata,
            },
          });
          sendCancelEvents();
        } catch (e) {
          const editError = e instanceof Error ? e : new Error(String(e));
          logger.error({
            logCode: 'chat_edit_message_error',
            extraInfo: {
              errorName: editError.name,
              errorMessage: editError.message,
            },
          }, `Editing the message failed: ${editError.message}`);
          return;
        }
      } else if (!chatSendMessageLoading) {
        if (submitFiles.length === 0) {
          setMessage('');
          updateUnsentMessages(submitChatId, '');
          resetMentionState();
          setError(null);
          setHasErrors(false);
          setShowEmojiPicker(false);
          window.dispatchEvent(new CustomEvent(ChatEvents.SENT_MESSAGE));
          try {
            await chatSendMessage({
              variables: {
                chatMessageInMarkdownFormat: msg,
                chatId: submitChatId === PUBLIC_CHAT_ID ? PUBLIC_GROUP_CHAT_ID : submitChatId,
                replyToMessageId: repliedMessageId,
                metadata: mentionMetadata,
              },
            });
            sendCancelEvents();
          } catch (sendError) {
            const error = sendError instanceof Error ? sendError : new Error(String(sendError));
            logger.error({
              logCode: 'chat_send_message_error',
              extraInfo: { errorMessage: error.message },
            }, `Sending the message failed: ${error.message}`);
            const unsentMessages = Storage.getItem('unsentMessages') as Record<string, string> || {};
            if ((unsentMessages[submitChatId] || '') === '') {
              updateUnsentMessages(submitChatId, msg);
              if (currentChatIdRef.current === submitChatId && messageRef.current === '') setMessage(msg);
            }
            return;
          }
        } else {
          const mutationChatId = submitChatId === PUBLIC_CHAT_ID ? PUBLIC_GROUP_CHAT_ID : submitChatId;
          const uploadController = new AbortController();
          uploadAbortByChat.set(submitChatId, uploadController);
          const uploaded = [...submitFiles];
          try {
            uploadsInFlightByChat.add(submitChatId);
            updateUnsentMessages(submitChatId, msg);
            notifyUploadState(submitChatId);
            const uploadResults = await Promise.allSettled(uploaded.map(async (item, index) => {
              if (!item.result && item.file) {
                uploaded[index] = {
                  ...item,
                  result: await uploadFile(item.file, {
                    surface: 'chat', chatId: mutationChatId, groups, signal: uploadController.signal,
                  }),
                };
                replaceStagedFiles([...uploaded], submitChatId);
              }
            }));
            const failedUpload = uploadResults.find((result) => result.status === 'rejected');
            if (failedUpload?.status === 'rejected') throw failedUpload.reason;
            replaceStagedFiles(uploaded, submitChatId);
          } catch (uploadError) {
            const failedName = (stagedFilesByChat.get(submitChatId) ?? submitFiles)
              .find(({ result }) => !result)?.file?.name ?? submitFiles[0]?.file?.name ?? '';
            const fileError = uploadError instanceof FileUploadError
              ? uploadError : new FileUploadError('upload-failed');
            uploadAbortByChat.delete(submitChatId);
            uploadsInFlightByChat.delete(submitChatId);
            // Cancelling is the participant's own decision, so it is not reported as an error.
            notifyUploadState(
              submitChatId,
              fileError.reason === 'cancelled' ? null : uploadErrorMessage(intl, fileError, failedName),
            );
            focusTextArea(submitChatId);
            return;
          }
          uploadAbortByChat.delete(submitChatId);
          // The files are uploaded and stay staged, with their results, if the message is refused.
          try {
            await chatSendMessage({
              variables: {
                chatMessageInMarkdownFormat: msg,
                chatId: mutationChatId,
                replyToMessageId: repliedMessageId,
                metadata: {
                  ...(mentionMetadata ?? {}),
                  attachments: uploaded.map(({ result }) => result),
                },
              },
            });
            discardStagedFiles(uploaded, submitChatId);
            sendCancelEvents();
          } catch (sendError) {
            const error = sendError instanceof Error ? sendError : new Error(String(sendError));
            logger.error({
              logCode: 'chat_send_message_error',
              extraInfo: { errorMessage: error.message },
            }, `Sending the message failed: ${error.message}`);
            uploadsInFlightByChat.delete(submitChatId);
            notifyUploadState(submitChatId, intl.formatMessage(messages.attachmentsSendFailed));
            focusTextArea(submitChatId);
            return;
          }
        }
      }

      // Saving an edit restores the draft that was present before editing. Staged files are
      // independent from edits as well, so the regular post-send cleanup must not touch either.
      if (isEditing) return;

      const currentClosedChats = Storage.getItem(CLOSED_CHAT_LIST_KEY) as string[];

      // Remove the chat that user send messages from the session.
      if (indexOf(currentClosedChats, submitChatId) > -1) {
        Storage.setItem(CLOSED_CHAT_LIST_KEY, without(currentClosedChats, submitChatId));
      }

      if (submitFiles.length > 0) {
        const unsentMessages = Storage.getItem('unsentMessages') as Record<string, string> || {};
        if ((unsentMessages[submitChatId] || '') === msg) updateUnsentMessages(submitChatId, '');
        uploadsInFlightByChat.delete(submitChatId);
        notifyUploadState(submitChatId, null, msg);
        focusTextArea(submitChatId);
      }
    };

    const handleMessageKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      // TODO Prevent send message pressing enter on mobile and/or virtual keyboard
      if (e.key === KEYS.ENTER && !e.shiftKey) {
        e.preventDefault();

        const event = new Event('submit', {
          bubbles: true,
          cancelable: true,
        });
        handleSubmit(event);
      }
      if (e.key === KEYS.ARROW_UP && !editingMessage.current && messageRef.current === '' && CHAT_EDIT_ENABLED) {
        e.preventDefault();
        getUserLastSentMessage().then((msg) => {
          if (msg) {
            window.dispatchEvent(
              new CustomEvent(ChatEvents.CHAT_EDIT_REQUEST, {
                detail: {
                  messageId: msg.messageId,
                  chatId: msg.chatId,
                  message: msg.message,
                  messageAsHtml: msg.messageAsHtml,
                },
              }),
            );
            window.dispatchEvent(
              new CustomEvent(ChatEvents.CHAT_CANCEL_REPLY_INTENTION),
            );
          }
        });
      }
    };
    const handleFillChatFormThroughPlugin = ((
      event: CustomEvent<FillChatFormCommandArguments>,
    ) => setMessage(event.detail.text)) as EventListener;
    useEffect(() => {
      // Define functions to first inform ui data hooks that subscribe to these events
      const updateUiDataHookChatFormChangedForPlugin = () => {
        window.dispatchEvent(new CustomEvent(PluginSdk.ChatFormUiDataNames.CHAT_INPUT_IS_FOCUSED, {
          detail: {
            value: isTextAreaFocused,
          } as ChatFormUiDataPayloads[PluginSdk.ChatFormUiDataNames.CHAT_INPUT_IS_FOCUSED],
        }));
      };
      const updateUiDataHookChatInputTextPlugin = () => {
        window.dispatchEvent(new CustomEvent(PluginSdk.ChatFormUiDataNames.CURRENT_CHAT_INPUT_TEXT, {
          detail: {
            text: message,
          } as ChatFormUiDataPayloads[PluginSdk.ChatFormUiDataNames.CURRENT_CHAT_INPUT_TEXT],
        }));
      };

      // When component mount, add event listener to send first information
      // about these ui data hooks to plugin
      window.addEventListener(
        `${UI_DATA_LISTENER_SUBSCRIBED}-${PluginSdk.ChatFormUiDataNames.CHAT_INPUT_IS_FOCUSED}`,
        updateUiDataHookChatFormChangedForPlugin,
      );
      window.addEventListener(
        `${UI_DATA_LISTENER_SUBSCRIBED}-${PluginSdk.ChatFormUiDataNames.CURRENT_CHAT_INPUT_TEXT}`,
        updateUiDataHookChatInputTextPlugin,
      );
      window.addEventListener(ChatFormCommandsEnum.FILL, handleFillChatFormThroughPlugin);

      // Before component unmount, remove event listeners for plugin ui data hooks
      return () => {
        window.removeEventListener(
          `${UI_DATA_LISTENER_SUBSCRIBED}-${PluginSdk.ChatFormUiDataNames.CHAT_INPUT_IS_FOCUSED}`,
          updateUiDataHookChatFormChangedForPlugin,
        );
        window.removeEventListener(
          `${UI_DATA_LISTENER_SUBSCRIBED}-${PluginSdk.ChatFormUiDataNames.CURRENT_CHAT_INPUT_TEXT}`,
          updateUiDataHookChatInputTextPlugin,
        );
        window.removeEventListener(ChatFormCommandsEnum.FILL, handleFillChatFormThroughPlugin);
      };
    }, []);

    useEffect(() => {
      const handleClick = (event: MouseEvent) => {
        const chatList = document.getElementById('chat-list');
        if (chatList?.contains(event.target as Node)) {
          const selection = window.getSelection()?.toString();
          if (selection?.length === 0 && !hasSelectedTextInChat.current) {
            textAreaRef.current?.textarea.focus();
          }
        }
      };

      /**
       * Workaround for Firefox. `Selection.toString()` always returns empty string.
       */
      const handleSelectionChange = () => {
        const selection = window.getSelection();
        const chatList = document.getElementById('chat-list');
        hasSelectedTextInChat.current = (
          (selection?.focusOffset ?? 0) > 0
          && Boolean(chatList?.contains(selection?.anchorNode as Node))
        );
      };

      document.addEventListener('click', handleClick);
      document.addEventListener('selectionchange', handleSelectionChange);

      return () => {
        document.removeEventListener('click', handleClick);
        document.removeEventListener('selectionchange', handleSelectionChange);
      };
    }, []);

    useEffect(() => {
      if (chatSendMessageError && error == null) {
        logger.debug('Error on sending chat message: ', chatSendMessageError?.message);
        setError(intl.formatMessage(messages.errorOnSendMessage));
      }
    }, [chatSendMessageError]);

    useEffect(() => {
      const handleClickOutside = (event: MouseEvent) => {
        const button = emojiPickerButtonRef.current;
        if (
          (emojiPickerRef.current && !emojiPickerRef.current.contains(event.target as Node))
          && (button && !button.contains(event.target as Node))
        ) {
          setShowEmojiPicker(false);
        }
      };

      document.addEventListener('mousedown', handleClickOutside);
      return () => {
        document.removeEventListener('mousedown', handleClickOutside);
      };
    }, []);

    useEffect(() => {
      if (!showEmojiPicker) {
        const el = emojiPickerPreviousFocusRef.current;
        if (el && document.body.contains(el)) {
          el.focus();
        }
        emojiPickerPreviousFocusRef.current = null;
      }
    }, [showEmojiPicker]);

    return (
      <Styled.Form
        className="bbb-chat-form"
        ref={formRef}
        onSubmit={handleSubmit}
        isRTL={isRTL}
      >
        {mentionCandidate !== null ? (
          <ChatMentionPicker
            searchText={mentionCandidate.search}
            inputElement={textAreaRef.current?.textarea ?? null}
            onSelect={handleMentionSelect}
            onClose={handleMentionClose}
            onDismiss={handleMentionDismiss}
            onActiveOptionChange={setActiveMentionOptionId}
          />
        ) : null}
        {showEmojiPicker ? (
          <Styled.EmojiPickerWrapper ref={emojiPickerRef}>
            <Styled.EmojiPicker
              onEmojiSelect={(emojiObject: { native: string }) => handleEmojiSelect(emojiObject)}
              showPreview={false}
              showSkinTones={false}
            />
          </Styled.EmojiPickerWrapper>
        ) : null}
        {stagedFiles.length > 0 ? (
          <StagedFiles
            files={stagedFiles}
            maxFiles={maxAttachments}
            uploading={uploadingFiles}
            onCancel={() => uploadAbortByChat.get(chatId)?.abort()}
            onRemove={(id) => {
              const item = stagedFiles.find((candidate) => candidate.id === id);
              if (item?.previewUrl.startsWith('blob:')) URL.revokeObjectURL(item.previewUrl);
              replaceStagedFiles(stagedFiles.filter((candidate) => candidate.id !== id));
            }}
          />
        ) : null}
        <Styled.Wrapper>
          <Styled.InputWrapper
            className="bbb-chat-form__input"
            ref={inputWrapperRef}
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                textAreaRef.current?.textarea.focus();
              }
            }}
          >
            <Styled.Input
              id="message-input"
              className="bbb-chat-form__textarea"
              ref={textAreaRef}
              placeholder={intl.formatMessage(messages.inputPlaceholder, { chatName: title })}
              aria-label={intl.formatMessage(messages.inputLabel, { chatName: title })}
              aria-describedby={repliedMessageId ? 'chat-reply-intention-desc' : undefined}
              aria-invalid={hasErrors ? 'true' : 'false'}
              role="combobox"
              aria-autocomplete="list"
              aria-haspopup="listbox"
              aria-expanded={mentionCandidate !== null}
              aria-controls={mentionCandidate !== null ? MENTION_PICKER_ID : undefined}
              aria-activedescendant={mentionCandidate !== null ? activeMentionOptionId ?? undefined : undefined}
              autoCorrect="off"
              autoComplete="off"
              spellCheck="true"
              disabled={disabled || partnerIsLoggedOut}
              value={message}
              onFocus={() => {
                window.dispatchEvent(new CustomEvent(PluginSdk.ChatFormUiDataNames.CHAT_INPUT_IS_FOCUSED, {
                  detail: {
                    value: true,
                  },
                }));
                setIsTextAreaFocused(true);
              }}
              onBlur={() => {
                window.dispatchEvent(new CustomEvent(PluginSdk.ChatFormUiDataNames.CHAT_INPUT_IS_FOCUSED, {
                  detail: {
                    value: false,
                  },
                }));
              }}
              maxRows={5}
              onChange={handleMessageChange}
              onKeyDown={handleMessageKeyDown}
              onPaste={(e) => {
                e.stopPropagation();
                const { clipboardData } = e;
                if (!attachmentsEnabled || !clipboardData.files.length || clipboardData.getData('text/plain')) return;
                if (stageFiles(clipboardData.files)) e.preventDefault();
              }}
              onCut={(e) => { e.stopPropagation(); }}
              onCopy={(e) => { e.stopPropagation(); }}
              async
            />
            {ENABLE_EMOJI_PICKER ? (
              <Tooltip title={<span style={{ fontSize: '0.9rem' }}>{intl.formatMessage(messages.emojiButtonLabel)}</span>} arrow>
                <Styled.EmojiButton
                  aria-label={intl.formatMessage(messages.emojiButtonLabel)}
                  sx={{
                    alignSelf: 'center',
                    height: '100%',
                    minWidth: 'auto',
                    color: 'action.active',
                  }}
                  onClick={() => {
                    if (!showEmojiPicker) {
                      emojiPickerPreviousFocusRef.current = document.activeElement as HTMLElement;
                      // It would render underneath the emoji picker, with the textarea still
                      // announcing it as an open listbox.
                      setMentionCandidate(null);
                    }
                    setShowEmojiPicker(!showEmojiPicker);
                  }}
                  type="button"
                  data-test="emojiPickerButton"
                  disabled={disabled || partnerIsLoggedOut || chatSendMessageLoading}
                  ref={emojiPickerButtonRef}
                >
                  <AddReactionIcon />
                </Styled.EmojiButton>
              </Tooltip>
            ) : null}
            {attachmentsEnabled && !editingMessage.current && !disabled && !partnerIsLoggedOut ? (
              <>
                <Styled.AttachInput
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept={(FILE_TYPES as readonly { group: FileUploadGroup; mime: string }[])
                    .filter(({ group }) => groups.includes(group)).map(({ mime }) => mime).join(',')}
                  onChange={(event) => event.target.files && stageFiles(event.target.files)}
                />
                <Tooltip title={intl.formatMessage(messages.attachButtonLabel)} arrow>
                  <Styled.AttachButton
                    type="button"
                    className="bbb-chat-form__attach"
                    data-test="chatAttachButton"
                    aria-label={intl.formatMessage(messages.attachButtonLabel)}
                    disabled={disabled || partnerIsLoggedOut || chatSendMessageLoading || uploadingFiles}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <AttachFileIcon />
                  </Styled.AttachButton>
                </Tooltip>
              </>
            ) : null}
            <div style={{ zIndex: 10 }}>
              <Tooltip title={<span style={{ fontSize: '0.9rem' }}>{intl.formatMessage(messages.submitLabel)}</span>} arrow>
                <Styled.SendButton
                  sx={{
                    alignSelf: 'center',
                    fontSize: '0.9rem',
                    height: '100%',
                    borderRadius: '0.75rem',
                    minWidth: 'auto',
                    padding: '8px',
                    backgroundColor: btnPrimaryBg,
                  }}
                  variant="contained"
                  disabled={disabled || partnerIsLoggedOut || chatSendMessageLoading || uploadingFiles}
                  type="submit"
                  className="bbb-chat-form__send"
                  data-test="sendMessageButton"
                  aria-label={intl.formatMessage(messages.submitLabel)}
                >
                  <SendIcon />
                </Styled.SendButton>
              </Tooltip>
            </div>
          </Styled.InputWrapper>
        </Styled.Wrapper>
        {
          error && (
            <Styled.ChatMessageError data-test="errorTypingIndicator">
              {error}
            </Styled.ChatMessageError>
          )
        }

        <ChatTypingIndicatorContainer />
      </Styled.Form>
    );
  };

  return renderForm();
};

const ChatMessageFormContainer: React.FC = () => {
  const intl = useIntl();
  const idChatOpen: string = layoutSelect((i: Layout) => i.idChatOpen);
  const isRTL = layoutSelect((i: Layout) => i.isRTL);
  const isConnected = useReactiveVar(connectionStatus.getConnectedStatusVar());
  const { data: chat } = useChat((c: Partial<Chat>) => ({
    participant: c?.participant,
    chatId: c?.chatId,
    public: c?.public,
  }), { chatId: idChatOpen }) as GraphqlDataHookSubscriptionResponse<Partial<Chat>>;

  const { data: currentUser } = useCurrentUser((c) => ({
    isModerator: c?.isModerator,
    userLockSettings: c?.userLockSettings,
    locked: c?.locked,
  }));

  const title = chat?.participant?.name
    ? intl.formatMessage(messages.titlePrivateToUser, { participantName: chat.participant.name })
    : intl.formatMessage(messages.titlePublic);

  const { data: meeting } = useMeeting((m) => ({
    lockSettings: m?.lockSettings,
  }));

  const isModerator = currentUser?.isModerator;
  const isPublicChat = chat?.public;
  const isLocked = currentUser?.locked || currentUser?.userLockSettings?.disablePublicChat;
  const disablePublicChat = meeting?.lockSettings?.disablePublicChat
    || currentUser?.userLockSettings?.disablePublicChat;
  const disablePrivateChat = meeting?.lockSettings?.disablePrivateChat;

  let locked = false;

  if (!isModerator) {
    if (isPublicChat) {
      locked = (isLocked && disablePublicChat) || false;
    } else {
      locked = (isLocked && disablePrivateChat && !chat?.participant?.isModerator) || false;
    }
  }

  const userLastSentMessageQuery = chat?.public
    ? USER_LAST_SENT_PUBLIC_CHAT_MESSAGE_QUERY
    : USER_LAST_SENT_PRIVATE_CHAT_MESSAGE_QUERY;

  const [loadUserLastSentMessage] = useLazyQuery<LastSentMessageResponse>(
    userLastSentMessageQuery,
    {
      variables: chat?.public ? {
        userId: Auth.userID,
      } : {
        userId: Auth.userID,
        requestedChatId: idChatOpen,
      },
      fetchPolicy: 'no-cache',
    },
  );

  const getUserLastSentMessage = useCallback(
    async () => {
      const { data } = await loadUserLastSentMessage();
      if (data) {
        if ('chat_message_public' in data) {
          return data.chat_message_public[0] ?? null;
        }
        return data.chat_message_private[0] ?? null;
      }
      return null;
    },
    [loadUserLastSentMessage],
  );

  if (chat?.participant && !chat.participant.currentlyInMeeting) {
    return <ChatOfflineIndicator participantName={chat.participant.name} />;
  }

  const CHAT_CONFIG = window.meetingClientSettings.public.chat;

  const disabled = locked && !isModerator && disablePrivateChat && !isPublicChat && !chat?.participant?.isModerator;

  return (
    <ChatMessageForm
      {...{
        minMessageLength: CHAT_CONFIG.min_message_length,
        maxMessageLength: CHAT_CONFIG.max_message_length,
        idChatOpen,
        chatId: idChatOpen,
        isPublicChat: isPublicChat ?? false,
        connected: true, // TODO: monitoring network status
        disabled: ((isPublicChat ? locked : disabled) || !isConnected) ?? false,
        title,
        isRTL,
        // if participant is not defined, it means that the chat is public
        partnerIsLoggedOut: chat?.participant ? !chat?.participant?.currentlyInMeeting : false,
        locked: locked ?? false,
        getUserLastSentMessage,
      }}
    />
  );
};

// Takes no props: the memo keeps re-renders of the chat panel from reaching it.
export default React.memo(ChatMessageFormContainer);
