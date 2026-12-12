import React from 'react';
import { defineMessages } from 'react-intl';
import PropTypes from 'prop-types';
import deviceInfo from '/imports/utils/deviceInfo';
import withShortcutHelper from '/imports/ui/services/shortcuts/withShortcutHelper';
import useShortcutTooltip from '/imports/ui/core/hooks/useShortcutTooltip';
import { SET_RAISE_HAND } from '/imports/ui/core/graphql/mutations/userMutations';
import { useMutation } from '@apollo/client';
import { listItemBgHover } from '/imports/ui/stylesheets/styled-components/palette';
import Styled from './styles';

const RaiseHandButton = (props) => {
  const {
    intl,
    userId,
    raiseHand,
    shortcuts,
  } = props;

  const [setRaiseHand] = useMutation(SET_RAISE_HAND);
  const withShortcut = useShortcutTooltip();

  const intlMessages = defineMessages({
    raiseHandLabel: {
      id: 'app.actionsBar.reactions.raiseHand',
      description: 'raise Hand Label',
    },
    notRaiseHandLabel: {
      id: 'app.actionsBar.reactions.lowHand',
      description: 'not Raise Hand Label',
    },
  });

  const handleRaiseHandButtonClick = () => {
    setRaiseHand({
      variables: {
        userId,
        raiseHand: !raiseHand,
      },
    });
    document.activeElement.blur();
  };

  const label = raiseHand ? intlMessages.notRaiseHandLabel : intlMessages.raiseHandLabel;

  return (
    <Styled.RaiseHandButton
      data-test={raiseHand ? 'lowerHandBtn' : 'raiseHandBtn'}
      avoidAdjacentControls={!deviceInfo.isMobile}
      icon="hand"
      label={intl.formatMessage(label)}
      tooltipLabel={withShortcut(intl.formatMessage(label), shortcuts.raisehand)}
      description="Reactions"
      onKeyPress={() => { }}
      onClick={() => handleRaiseHandButtonClick()}
      color={raiseHand ? 'primary' : 'default'}
      accessKey={shortcuts.raisehand}
      hideLabel
      circle
      size={deviceInfo.isMobile ? 'md' : 'lg'}
      hoverColor={listItemBgHover}
    />
  );
};

const propTypes = {
  intl: PropTypes.shape({
    formatMessage: PropTypes.func.isRequired,
  }).isRequired,
  userId: PropTypes.string.isRequired,
  raiseHand: PropTypes.bool,
  shortcuts: PropTypes.shape({
    raisehand: PropTypes.string,
  }).isRequired,
};

RaiseHandButton.propTypes = propTypes;

export default withShortcutHelper(RaiseHandButton, ['raiseHand']);
