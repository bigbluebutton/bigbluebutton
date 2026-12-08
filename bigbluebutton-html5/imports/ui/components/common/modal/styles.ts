import styled, { css } from 'styled-components';
import { BBButton } from '@bigbluebutton/bbb-ui-components-react';
import { confirmationButtonMinWidth, mdPaddingX } from '/imports/ui/stylesheets/styled-components/general';

// The footer button every modal shares, so a dialog's buttons have the same
// width whichever modal they sit in. A filled button (primary, the lib's
// default variant) gets the Design System floor; any other variant (an outlined
// Cancel, a subtle action) keeps the width of its label. BBButton has no width
// prop, hence styled().
const FooterButton = styled(BBButton)`
  ${({ variant = 'primary' }) => variant === 'primary' && css`
    min-width: ${confirmationButtonMinWidth};
  `}
`;

// The row of actions at the end of a modal: the buttons keep their own width
// and stay at the end of the row; when they do not fit (a long label on a
// phone), the row wraps instead of clipping them or stretching them across the
// dialog. Same gap as the BBBModal footer, whose own row does not wrap.
const FooterActions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: ${mdPaddingX};
`;

export default {
  FooterButton,
  FooterActions,
};
