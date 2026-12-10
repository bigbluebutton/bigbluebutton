import styled from 'styled-components';
import Button from '@mui/material/Button';
import {
  colorBorderSurface,
  colorBlueAux,
  colorGrayDark,
  colorGrayLight,
  colorPrimary,
  colorWhiteSurface,
} from '/imports/ui/stylesheets/styled-components/palette';
import { borderRadius } from '/imports/ui/stylesheets/styled-components/general';

const Container = styled.div`
  padding: .5rem;
  margin-bottom: .375rem;
  border: 1px solid ${colorBorderSurface};
  border-radius: ${borderRadius};
  background: ${colorWhiteSurface};
`;

const List = styled.div`
  display: grid;
  gap: .375rem;
  max-height: calc(4 * 3rem + 3 * .375rem);
  overflow-y: auto;
`;

const File = styled.div`
  display: grid;
  grid-template-columns: 3rem minmax(0, 1fr) auto;
  gap: .5rem;
  align-items: center;
`;

const Thumbnail = styled.img`
  width: 3rem;
  height: 3rem;
  object-fit: cover;
  border: 1px solid ${colorBorderSurface};
  border-radius: ${borderRadius};
`;

const FileIcon = styled.span`
  align-items: center;
  align-self: stretch;
  background-color: ${colorBlueAux};
  border-radius: ${borderRadius};
  color: ${colorPrimary};
  display: flex;
  font-size: 1.25rem;
  justify-content: center;
`;

const Details = styled.div`
  min-width: 0;
`;

const Name = styled.div`
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

const Metadata = styled.div`
  color: ${colorGrayLight};
  font-size: .75rem;
`;

const Remove = styled(Button)`
  min-width: 2rem !important;
  color: ${colorGrayDark} !important;
`;

const Summary = styled.div`
  margin-top: .375rem;
  color: ${colorGrayLight};
  font-size: .75rem;
`;

const Progress = styled.div`
  margin-top: .375rem;
  color: ${colorGrayLight};
  font-size: .75rem;
`;

export default {
  Container, List, File, Thumbnail, FileIcon, Details, Name, Metadata, Remove, Summary, Progress,
};
