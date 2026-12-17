import styled from 'styled-components';
import { colorGrayDark, colorLink } from '/imports/ui/stylesheets/styled-components/palette';
import { fontSizeSmall, textFontWeight } from '/imports/ui/stylesheets/styled-components/typography';

const TranscriptionToggleContainer = styled.div<{ addPadding: boolean }>`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  align-self: stretch;
  ${({ addPadding }) => addPadding && 'padding: 2rem 6rem;'};
`;

const CaptionsTerms = styled.div`
  padding-left: 2.7rem;
  color: ${colorGrayDark};
  font-size: ${fontSizeSmall};
  font-weight: ${textFontWeight};
`;

const CaptionsTermsLink = styled.a`
  color: ${colorLink};
`;

export default {
  TranscriptionToggleContainer,
  CaptionsTerms,
  CaptionsTermsLink,
};
