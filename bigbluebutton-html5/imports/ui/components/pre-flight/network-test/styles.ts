import styled from 'styled-components';
import {
  colorBorder,
  colorDanger,
  colorSuccess,
  colorText,
  colorWarning,
} from '/imports/ui/stylesheets/styled-components/palette';
import {
  lgPaddingX,
  mdPaddingX,
  smPadding,
} from '/imports/ui/stylesheets/styled-components/general';
import {
  fontSizeBase,
  textFontWeight,
  titlesFontWeight,
} from '/imports/ui/stylesheets/styled-components/typography';
import { Verdict } from './verdict';

const STATE_COLORS: Record<Verdict | 'waiting' | 'checking' | 'skipped', string> = {
  good: colorSuccess,
  limited: colorWarning,
  bad: colorDanger,
  waiting: colorText,
  checking: colorText,
  skipped: colorText,
};

const NetworkTest = styled.section`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: ${mdPaddingX};
  box-sizing: border-box;
  width: 34rem;
  max-width: 100%;
  margin-top: ${mdPaddingX};
  padding-top: ${lgPaddingX};
  border-top: 1px solid ${colorBorder};
  color: ${colorText};
  font-size: ${fontSizeBase};
  text-align: center;
`;

const Message = styled.p<{ $strong: boolean }>`
  margin: 0;
  max-width: 32rem;
  font-weight: ${({ $strong }) => ($strong ? titlesFontWeight : textFontWeight)};
  line-height: 1.375rem;
`;

const Checks = styled.ul`
  display: flex;
  flex-direction: column;
  gap: ${smPadding};
  margin: 0;
  padding: 0;
  list-style: none;
  text-align: start;
`;

const Check = styled.li`
  display: flex;
  align-items: flex-start;
  gap: ${smPadding};
  line-height: 1.375rem;
`;

const StateIcon = styled.span<{ $state: keyof typeof STATE_COLORS }>`
  display: flex;
  flex: 0 0 auto;
  color: ${({ $state }) => STATE_COLORS[$state]};
`;

const CheckLabel = styled.span`
  margin-inline-end: 0.5ch;
  font-weight: ${titlesFontWeight};
`;

export default {
  NetworkTest,
  Message,
  Checks,
  Check,
  StateIcon,
  CheckLabel,
};
