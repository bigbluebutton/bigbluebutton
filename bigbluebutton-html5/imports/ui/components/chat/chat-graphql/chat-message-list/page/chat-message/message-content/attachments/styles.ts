import styled from 'styled-components';
import {
  colorBlueAux,
  colorBorderSurface,
  colorGrayLightest,
  colorHeading,
  colorNeutral2,
  colorPrimary,
  colorWhiteSurface,
} from '/imports/ui/stylesheets/styled-components/palette';
import { $3xlPadding } from '/imports/ui/stylesheets/styled-components/general';

const attachmentGap = '0.375rem';

export const MessageWithAttachments = styled.div`
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: ${attachmentGap};
  min-width: 0;
`;

export const Attachments = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${attachmentGap};
  margin-inline: calc(-1 * ${$3xlPadding});
  padding: 0.5rem;
`;

export const Gallery = styled.div`
  display: grid;
  gap: ${attachmentGap};
  grid-template-columns: repeat(
    auto-fill,
    minmax(max(88px, calc((100% - 2 * ${attachmentGap}) / 3)), 1fr)
  );
`;

export const ImageButton = styled.button<{ $card: boolean }>`
  appearance: none;
  aspect-ratio: ${({ $card }) => ($card ? '16 / 9' : '1')};
  background-color: ${colorGrayLightest};
  border: 1px solid ${colorBorderSurface};
  border-radius: 0.375rem;
  cursor: zoom-in;
  display: block;
  min-width: 0;
  overflow: hidden;
  padding: 0;
  position: relative;
  width: 100%;

  &:focus-visible {
    outline: 2px solid ${colorPrimary};
    outline-offset: 1px;
  }
`;

export const Image = styled.img<{ $card: boolean }>`
  display: block;
  height: 100%;
  inset: 0;
  object-fit: ${({ $card }) => ($card ? 'contain' : 'cover')};
  position: absolute;
  width: 100%;
`;

export const FileList = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${attachmentGap};
`;

export const File = styled.div`
  align-items: center;
  background-color: ${colorWhiteSurface};
  border: 1px solid ${colorBorderSurface};
  border-radius: 0.375rem;
  display: flex;
  gap: 0.5rem;
  min-width: 0;
  padding: 0.5rem;
  padding-inline-end: 3.75rem;
  position: relative;
`;

export const FileIcon = styled.span`
  align-items: center;
  background-color: ${colorBlueAux};
  border-radius: 0.375rem;
  color: ${colorPrimary};
  display: flex;
  flex: 0 0 2.25rem;
  font-size: 1.25rem;
  height: 2.25rem;
  justify-content: center;
`;

export const FileDetails = styled.span`
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
`;

export const FileName = styled.span`
  color: ${colorHeading};
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

export const FileMeta = styled.span`
  color: ${colorNeutral2};
  font-size: 0.75rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

export const FileDownload = styled.button`
  align-items: center;
  appearance: none;
  background: transparent;
  border: 0;
  border-radius: 0.25rem;
  cursor: pointer;
  display: flex;
  inset-inline-end: 0.5rem;
  justify-content: center;
  padding: 0.375rem;
  position: absolute;
  z-index: 1;

  &:focus-visible {
    outline: 2px solid ${colorPrimary};
    outline-offset: 1px;
  }
`;

export default {
  MessageWithAttachments,
  Attachments,
  Gallery,
  ImageButton,
  Image,
  FileList,
  File,
  FileIcon,
  FileDetails,
  FileName,
  FileMeta,
  FileDownload,
};
