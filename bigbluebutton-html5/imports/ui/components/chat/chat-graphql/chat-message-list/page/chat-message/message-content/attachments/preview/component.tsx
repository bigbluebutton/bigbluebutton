import React from 'react';
import { useIntl } from 'react-intl';
import { IMAGE_EXTENSIONS, useSignedFileUrl } from '/imports/ui/services/file-upload';
import attachmentRenderer from '../views';
import { attachmentLabel, parseAttachments } from '../service';
import Styled from './styles';

interface AttachmentPreviewProps {
  messageMetadata?: string | null;
}

const AttachmentPreview: React.FC<AttachmentPreviewProps> = ({ messageMetadata }) => {
  const intl = useIntl();
  const attachments = parseAttachments(messageMetadata);
  const first = attachments[0];
  const src = useSignedFileUrl(
    first && attachmentRenderer(first, 'preview') === 'image' ? first.url : '',
    IMAGE_EXTENSIONS,
  );

  if (!first) return null;

  return (
    <Styled.Preview
      className="bbb-chat-attachment__quote"
      data-test="chatAttachmentPreview"
    >
      {src ? (
        <Styled.Image className="bbb-chat-attachment__preview" src={src} alt={first.name} />
      ) : attachmentLabel(intl, first)}
      {attachments.length > 1 && (
        <Styled.More className="bbb-chat-attachment__more">
          {`+${attachments.length - 1}`}
        </Styled.More>
      )}
    </Styled.Preview>
  );
};

export default AttachmentPreview;
