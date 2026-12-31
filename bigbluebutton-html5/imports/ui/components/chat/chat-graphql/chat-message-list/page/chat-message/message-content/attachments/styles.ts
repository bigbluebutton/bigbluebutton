import styled from 'styled-components';
import {
  colorBorderSurface,
  colorGrayLightest,
  colorPrimary,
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

// Takes the place of an image while its address is signed, and stays as its name if that fails.
export const ImagePlaceholder = styled.div<{ $card: boolean }>`
  align-items: center;
  aspect-ratio: ${({ $card }) => ($card ? '16 / 9' : '1')};
  background-color: ${colorGrayLightest};
  border: 1px solid ${colorBorderSurface};
  border-radius: 0.375rem;
  box-sizing: border-box;
  display: flex;
  font-size: 0.75rem;
  justify-content: center;
  min-width: 0;
  overflow: hidden;
  overflow-wrap: anywhere;
  padding: 0.25rem;
  text-align: center;
  width: 100%;
`;

export default {
  MessageWithAttachments,
  Attachments,
  Gallery,
  ImageButton,
  Image,
  ImagePlaceholder,
};
