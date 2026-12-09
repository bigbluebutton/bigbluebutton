import React from 'react';
import { defineMessages, useIntl } from 'react-intl';
import type { ConnectionStatus } from './sync/client';
import Styled from './styles';

const intlMessages = defineMessages({
  reconnecting: {
    id: 'app.excalidrawWhiteboard.reconnecting',
    description: 'Shown while the whiteboard connection is being restored',
  },
  connectionEnded: {
    id: 'app.excalidrawWhiteboard.connectionEnded',
    description: 'Shown when the whiteboard server closed the connection for good (no reconnect follows)',
  },
});

export interface NoticesProps {
  status: ConnectionStatus;
  showReconnecting: boolean;
}

/** The connection notices of the whiteboard: the connection ended for good, or is being restored. */
const Notices: React.FC<NoticesProps> = ({ status, showReconnecting }) => {
  const intl = useIntl();
  return (
    <>
      {status === 'ended' && (
        <Styled.Notice role="status" data-test="wbConnectionEnded">
          {intl.formatMessage(intlMessages.connectionEnded)}
        </Styled.Notice>
      )}
      {showReconnecting && status !== 'ended' && (
        <Styled.Notice role="status" data-test="wbReconnecting">
          {intl.formatMessage(intlMessages.reconnecting)}
        </Styled.Notice>
      )}
    </>
  );
};

export default Notices;
