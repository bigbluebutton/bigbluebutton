import React from 'react';
import { defineMessages, useIntl } from 'react-intl';
import CloseIcon from '@mui/icons-material/Close';
import { fileTypeLabel, UploadedFile } from '/imports/ui/services/file-upload';
import Styled from './styles';

export interface StagedFile {
  id: string;
  file?: File;
  result?: UploadedFile;
  previewUrl: string;
}

const messages = defineMessages({
  remove: { id: 'app.chat.attachments.remove' },
  summary: { id: 'app.chat.attachments.stagedSummary' },
  uploading: { id: 'app.chat.attachments.uploading' },
  cancel: { id: 'app.chat.attachments.cancel' },
});

export const formatFileSize = (size: number): string => (
  size >= 1024 * 1024
    ? `${(size / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.ceil(size / 1024))} KB`
);

interface Props {
  files: StagedFile[];
  maxFiles: number;
  uploading: boolean;
  onRemove: (id: string) => void;
  onCancel?: () => void;
}

const StagedFiles: React.FC<Props> = ({
  files, maxFiles, uploading, onRemove, onCancel,
}) => {
  const intl = useIntl();
  const totalSize = files.reduce((total, item) => total + (item.file?.size ?? item.result?.size ?? 0), 0);
  return (
    <Styled.Container className="bbb-chat-form__staged-files">
      <Styled.List className="bbb-chat-form__staged-list">
        {files.map((item) => {
          const name = item.file?.name ?? item.result?.name ?? '';
          const mime = item.file?.type ?? item.result?.mime ?? '';
          const size = item.file?.size ?? item.result?.size ?? 0;
          return (
            <Styled.File className="bbb-chat-form__staged-file" data-test="chatStagedFile" key={item.id}>
              <Styled.Thumbnail className="bbb-chat-form__staged-thumb" src={item.previewUrl} alt="" />
              <Styled.Details>
                <Styled.Name title={name}>{name}</Styled.Name>
                <Styled.Metadata>
                  {fileTypeLabel(name, mime)}
                  {' · '}
                  {formatFileSize(size)}
                </Styled.Metadata>
              </Styled.Details>
              <Styled.Remove
                className="bbb-chat-form__staged-remove"
                data-test="chatStagedFileRemove"
                aria-label={intl.formatMessage(messages.remove, { name })}
                onClick={() => onRemove(item.id)}
                disabled={uploading}
              >
                <CloseIcon fontSize="small" />
              </Styled.Remove>
            </Styled.File>
          );
        })}
      </Styled.List>
      <Styled.Summary className="bbb-chat-form__staged-summary">
        {intl.formatMessage(messages.summary, {
          count: files.length, max: maxFiles, size: formatFileSize(totalSize),
        })}
      </Styled.Summary>
      {uploading ? (
        <Styled.Progress className="bbb-chat-form__staged-progress" role="status">
          {intl.formatMessage(messages.uploading)}
          {onCancel ? (
            <Styled.Cancel
              type="button"
              size="small"
              className="bbb-chat-form__staged-cancel"
              data-test="chatAttachmentsCancel"
              aria-label={intl.formatMessage(messages.cancel)}
              onClick={onCancel}
            >
              {intl.formatMessage(messages.cancel)}
            </Styled.Cancel>
          ) : null}
        </Styled.Progress>
      ) : null}
    </Styled.Container>
  );
};

export default StagedFiles;
