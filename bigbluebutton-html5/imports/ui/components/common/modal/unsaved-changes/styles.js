import styled from 'styled-components';
import ModalStyles from '/imports/ui/components/common/modal/styles';
import {
  titlesFontWeight,
  textFontWeight,
} from '/imports/ui/stylesheets/styled-components/typography';

const Text = styled.div`
  font-weight: ${titlesFontWeight};
  margin-bottom: 0.25rem;
`;

const IgnoreText = styled.div`
  font-weight: ${textFontWeight};
`;

const Footer = styled(ModalStyles.FooterActions)`
  width: 100%;
`;

// A label wider than the whole line wraps instead of overflowing.
const FooterButton = styled(ModalStyles.FooterButton)`
  white-space: normal;
`;

export default {
  Text,
  IgnoreText,
  Footer,
  FooterButton,
};
