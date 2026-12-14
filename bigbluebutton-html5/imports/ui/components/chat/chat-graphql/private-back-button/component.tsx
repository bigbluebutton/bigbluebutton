import React from 'react';
import { defineMessages, useIntl } from 'react-intl';
import ArrowBackIosNewIcon from '@mui/icons-material/ArrowBackIosNew';
import { Typography } from '@mui/material';
import Styled from './styles';
import { useShortcut } from '/imports/ui/core/hooks/useShortcut';

const intlMessages = defineMessages({
  backButtonLabel: {
    id: 'app.chat.privateBackButton.ariaLabel',
    description: 'Accessible name of the button that leaves a private chat and returns to the chat list',
  },
});

interface BackButtonProps {
  onClick: () => void;
  title: string;
}

const BackButton : React.FC<BackButtonProps> = ({ onClick, title }) => {
  const intl = useIntl();
  const CLOSE_CHAT_AK = useShortcut('closeprivatechat');
  return (
    <Styled.Form>
      {/* eslint-disable-next-line jsx-a11y/no-access-key */}
      <Styled.InputWrapper
        type="button"
        onClick={onClick}
        data-test="privateChatBackButton"
        accessKey={CLOSE_CHAT_AK}
        aria-label={intl.formatMessage(intlMessages.backButtonLabel, { participantName: title })}
      >
        <Styled.ArrowWrapper>
          <ArrowBackIosNewIcon fontSize="small" sx={{ marginRight: '8px', backgroundColor: '#E3F2FD' }} />
        </Styled.ArrowWrapper>
        <Typography component="span" variant="body2" fontWeight="bold" sx={{ paddingLeft: '1rem' }}>
          {title}
        </Typography>
      </Styled.InputWrapper>
    </Styled.Form>
  );
};

export default BackButton;
