import styled from 'styled-components';
import Styled from '/imports/ui/components/settings/submenus/styles';
import { settingsItemGap } from '/imports/ui/stylesheets/styled-components/general';

const ToggleCol = styled(Styled.Col)`
  justify-content: flex-end;
  align-items: center;
  gap: ${settingsItemGap};
`;

const ToggleStatus = styled(Styled.Label)`
  cursor: ${({ $disabled }) => ($disabled ? 'not-allowed' : 'pointer')};
`;

const ColHeading = styled(ToggleCol)`
  font-size: 0.9rem;
  font-weight: bold;
`;

export default {
  ToggleCol,
  ToggleStatus,
  ColHeading,
};
