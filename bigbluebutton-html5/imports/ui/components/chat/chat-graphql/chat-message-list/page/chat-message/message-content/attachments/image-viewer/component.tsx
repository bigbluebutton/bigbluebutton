import React, { useEffect } from 'react';
import GenericModal from '/imports/ui/components/common/modal/generic/component';
import type { UploadedFile } from '/imports/ui/services/file-upload';
import { IMAGE_EXTENSIONS, useSignedFileUrl } from '/imports/ui/services/file-upload';
import Styled from './styles';

interface ImageViewerProps {
  attachment: UploadedFile;
  onClose: () => void;
}

const ImageViewer: React.FC<ImageViewerProps> = ({ attachment, onClose }) => {
  const { name, url } = attachment;
  const src = useSignedFileUrl(url, IMAGE_EXTENSIONS);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [onClose]);

  return (
    <GenericModal
      isOpen
      onRequestClose={onClose}
      onAfterOpen={() => document.querySelector<HTMLElement>('[data-test="chatImageViewerModal"]')?.focus()}
      title={name}
      contentLabel={name}
      shouldCloseOnEsc
      shouldCloseOnOverlayClick
      allowScroll={false}
      noFooter
      documentTitle
      dataTest="chatImageViewerModal"
      contentStyle={{
        inset: 0,
        height: '100vh',
        maxHeight: '100vh',
        maxWidth: '100vw',
        width: '100vw',
      }}
      overlayStyle={{ padding: 0 }}
    >
      <Styled.Viewer className="bbb-chat-image-viewer" data-test="chatImageViewer">
        {src && <Styled.Image src={src} alt={name} />}
      </Styled.Viewer>
    </GenericModal>
  );
};

export default ImageViewer;
