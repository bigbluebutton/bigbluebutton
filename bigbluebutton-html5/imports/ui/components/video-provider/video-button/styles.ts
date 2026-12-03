import styled from 'styled-components';
import ButtonEmoji from '/imports/ui/components/common/button/button-emoji/ButtonEmoji';

const OffsetBottom = styled.div`
  position: relative;
`;

export const VideoDropdown = styled(ButtonEmoji)`
  span {
    i {
      width: 98% !important;
    }
  }
`;

export default {
  OffsetBottom,
  VideoDropdown,
};
