import { FormControlLabel, Switch } from '@mui/material';
import { styled as materialStyled } from '@mui/material/styles';
import styled from 'styled-components';
import { colorGrayDark, colorLink, colorPrimary } from '/imports/ui/stylesheets/styled-components/palette';
import { fontSizeBase, fontSizeSmall, textFontWeight } from '/imports/ui/stylesheets/styled-components/typography';

const TranscriptionToggleContainer = styled.div<{ addPadding: boolean }>`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  align-self: stretch;
  ${({ addPadding }) => addPadding && 'padding: 2rem 6rem;'};
`;

const SwitchTitle = styled(FormControlLabel)`
  flex-shrink: 0;
  .MuiFormControlLabel-label {
    color: ${colorGrayDark};
    font-size: ${fontSizeBase}
    font-weight: ${textFontWeight};
  }
`;

// The knob fills the track height minus the 2px inset on every side, so it is
// centred on the track both off and on.
const MaterialSwitch = materialStyled(Switch)(({ theme }) => ({
  width: 24,
  height: 14,
  padding: 0,
  display: 'flex',
  '&:active': {
    '& .MuiSwitch-thumb': {
      // width: 10,
    },
    '& .MuiSwitch-switchBase.Mui-checked': {
      transform: 'translateX(8px)',
    },
  },
  '& .MuiSwitch-switchBase': {
    padding: 2,
    '&.Mui-checked': {
      transform: 'translateX(10px)',
      color: '#fff',
      '& + .MuiSwitch-track': {
        opacity: 1,
        backgroundColor: colorPrimary,
        ...theme.applyStyles('dark', {
          backgroundColor: colorPrimary,
        }),
      },
    },
  },
  '& .MuiSwitch-thumb': {
    boxShadow: '0 2px 4px 0 rgb(0 35 11 / 20%)',
    width: 10,
    height: 10,
    borderRadius: 6,
    transition: theme.transitions.create(['width'], {
      duration: 200,
    }),
  },
  '& .MuiSwitch-track': {
    borderRadius: 16 / 2,
    opacity: 1,
    backgroundColor: 'rgba(0,0,0,.25)',
    boxSizing: 'border-box',
    ...theme.applyStyles('dark', {
      backgroundColor: 'rgba(255,255,255,.35)',
    }),
  },
}));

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
  SwitchTitle,
  MaterialSwitch,
  CaptionsTerms,
  CaptionsTermsLink,
};
