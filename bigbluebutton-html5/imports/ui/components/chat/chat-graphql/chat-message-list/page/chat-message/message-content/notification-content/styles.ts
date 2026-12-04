import styled from 'styled-components';
import BaseIcon from '/imports/ui/components/common/icon/component';
import { colorGray } from '/imports/ui/stylesheets/styled-components/palette';
import { $3xlPadding, smPadding } from '/imports/ui/stylesheets/styled-components/general';

export const Root = styled.div`
  color: ${colorGray};
  padding: 0 ${$3xlPadding};
  width: 100%;
  display: flex;
  justify-content: center;
  align-items: center;
  text-align: center;
`;

// The icon flows inline with the text, so it wraps with it. Sitting on the text
// baseline (instead of centred on the line) keeps its bottom edge from hanging below
// the letters.
export const Icon = styled(BaseIcon)`
  flex-shrink: 0;
  vertical-align: 0.07em;

  [dir='ltr'] & {
    margin-right: ${smPadding};
  }

  [dir='rtl'] & {
    margin-left: ${smPadding};
  }
`;

export const Typography = styled.p`
  margin: 0;
  white-space: pre-wrap;
  word-break: normal;
  overflow-wrap: normal;
  text-align: center;
`;

export default {
  Root,
  Icon,
  Typography,
};
