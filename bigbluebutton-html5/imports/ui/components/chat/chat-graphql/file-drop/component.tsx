import React, { useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { FILE_TYPES } from '/imports/ui/services/file-upload';
import { maxAttachmentsPerMessage } from '../chat-message-form/staged-uploads';
import Styled from './styles';

export const CHAT_FILES_DROPPED = 'bbb-chat-files-dropped';

const messages = defineMessages({
  title: { id: 'app.chat.attachments.dropTitle' },
  types: { id: 'app.chat.attachments.dropTypes' },
  limits: { id: 'app.chat.attachments.dropLimits' },
});

interface Props { enabledGroups: string[] }

const ChatFileDrop: React.FC<React.PropsWithChildren<Props>> = ({ enabledGroups, children }) => {
  const intl = useIntl();
  const [dragDepth, setDragDepth] = useState(0);
  const enabled = enabledGroups.length > 0;
  const hasFiles = (event: React.DragEvent) => Array.from(event.dataTransfer.types).includes('Files');
  const labels = (FILE_TYPES as readonly { group: string; label?: string }[])
    .filter(({ group }) => enabledGroups.includes(group))
    .map(({ label }) => label)
    .filter(Boolean)
    .join(', ');
  const maxSizeMb = window.meetingClientSettings.public.fileUpload.maxFileSizeKb / 1024;
  const maxFiles = maxAttachmentsPerMessage();

  return (
    <div
      style={{ display: 'contents' }}
      onDragEnter={(event) => {
        if (!enabled || !hasFiles(event)) return;
        event.preventDefault();
        setDragDepth((depth) => depth + 1);
      }}
      onDragOver={(event) => {
        if (enabled && hasFiles(event)) event.preventDefault();
      }}
      onDragLeave={(event) => {
        if (!enabled || !hasFiles(event)) return;
        event.preventDefault();
        setDragDepth((depth) => Math.max(0, depth - 1));
      }}
      onDrop={(event) => {
        if (!enabled || !hasFiles(event)) return;
        event.preventDefault();
        setDragDepth(0);
        window.dispatchEvent(new CustomEvent(CHAT_FILES_DROPPED, { detail: { files: event.dataTransfer.files } }));
      }}
    >
      {children}
      {dragDepth > 0 ? (
        <Styled.Overlay className="bbb-chat-file-drop" data-test="chatFileDrop">
          <Styled.Box className="bbb-chat-file-drop__box">
            <Styled.Title className="bbb-chat-file-drop__title">{intl.formatMessage(messages.title)}</Styled.Title>
            <Styled.Hint className="bbb-chat-file-drop__hint">
              {intl.formatMessage(messages.types, { types: labels })}
              <br />
              {intl.formatMessage(messages.limits, { maxSize: maxSizeMb, maxFiles })}
            </Styled.Hint>
          </Styled.Box>
        </Styled.Overlay>
      ) : null}
    </div>
  );
};

export default ChatFileDrop;
