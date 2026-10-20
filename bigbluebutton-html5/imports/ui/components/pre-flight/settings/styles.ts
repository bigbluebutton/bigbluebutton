import styled from 'styled-components';
import { BBButton } from '@bigbluebutton/bbb-ui-components-react';
import { jumboPaddingY } from '/imports/ui/stylesheets/styled-components/general';
import PreFlightStyled from '../styles';

const Footer = styled.div`
  ${PreFlightStyled.cardFooter}
  gap: ${jumboPaddingY};
`;

// An equal share of the row: the whole of it while it is the only button.
const SettingsButton = styled(BBButton)`
  flex: 1;
`;

export default {
  Footer,
  SettingsButton,
};
