import React from 'react';
import PropTypes from 'prop-types';
import { defineMessages, injectIntl } from 'react-intl';
import Styled from './styles';
import Session from '/imports/ui/services/storage/in-memory';
import { listItemBgHover } from '/imports/ui/stylesheets/styled-components/palette';
import deviceInfo from '/imports/utils/deviceInfo';

const propTypes = {
  intl: PropTypes.shape({
    formatMessage: PropTypes.func.isRequired,
  }).isRequired,
  setPresentationIsOpen: PropTypes.func.isRequired,
  appliesToEveryone: PropTypes.bool,
};

const defaultProps = {
  appliesToEveryone: false,
};

const intlMessages = defineMessages({
  minimizePresentationLabel: {
    id: 'app.actionsBar.actionsDropdown.minimizePresentationLabel',
    description: '',
  },
  minimizePresentationDesc: {
    id: 'app.actionsBar.actionsDropdown.minimizePresentationDesc',
    description: '',
  },
  restorePresentationLabel: {
    id: 'app.actionsBar.actionsDropdown.restorePresentationLabel',
    description: 'Restore Presentation option label',
  },
  restorePresentationDesc: {
    id: 'app.actionsBar.actionsDropdown.restorePresentationDesc',
    description: 'button to restore presentation after it has been closed',
  },
  minimizePresentationForEveryoneLabel: {
    id: 'app.actionsBar.actionsDropdown.minimizePresentationForEveryoneLabel',
    description: 'Minimize presentation label when the presenter minimizes it for all participants',
  },
  minimizePresentationForEveryoneDesc: {
    id: 'app.actionsBar.actionsDropdown.minimizePresentationForEveryoneDesc',
    description: '',
  },
  restorePresentationForEveryoneLabel: {
    id: 'app.actionsBar.actionsDropdown.restorePresentationForEveryoneLabel',
    description: 'Restore presentation label when the presenter restores it for all participants',
  },
  restorePresentationForEveryoneDesc: {
    id: 'app.actionsBar.actionsDropdown.restorePresentationForEveryoneDesc',
    description: '',
  },
});

const PresentationOptionsContainer = ({
  intl,
  presentationIsOpen,
  setPresentationIsOpen,
  layoutContextDispatch,
  hasPresentation,
  hasExternalVideo,
  hasScreenshare,
  hasPinnedSharedNotes,
  hasGenericContent,
  hasCameraAsContent,
  isDarkThemeEnabled,
  appliesToEveryone,
}) => {
  let buttonType = 'presentation';
  if (hasExternalVideo) {
    // hack until we have an external-video icon
    buttonType = 'external-video';
  } else if (hasScreenshare) {
    buttonType = 'desktop';
  } else if (hasCameraAsContent) {
    buttonType = 'video';
  }

  const isThereCurrentPresentation = hasExternalVideo || hasScreenshare
    || hasPresentation || hasPinnedSharedNotes
    || hasGenericContent || hasCameraAsContent;
  const onlyPresentation = hasPresentation
    && !hasExternalVideo && !hasScreenshare
    && !hasPinnedSharedNotes && !hasGenericContent
    && !hasCameraAsContent;
  const messageKey = `${!presentationIsOpen ? 'restore' : 'minimize'}Presentation${appliesToEveryone ? 'ForEveryone' : ''}`;
  const label = intl.formatMessage(intlMessages[`${messageKey}Label`]);
  const description = intl.formatMessage(intlMessages[`${messageKey}Desc`]);
  return (
    <Styled.PresentationButton
      icon={`${buttonType}${!presentationIsOpen ? '_off' : ''}`}
      label={label}
      aria-label={label}
      aria-describedby={description}
      description={description}
      hideLabel
      circle
      size={deviceInfo.isMobile ? 'md' : 'lg'}
      onClick={() => {
        setPresentationIsOpen(layoutContextDispatch, !presentationIsOpen);
        if (onlyPresentation) {
          Session.setItem('presentationLastState', !presentationIsOpen);
        }
      }}
      id="restore-presentation"
      disabled={!isThereCurrentPresentation}
      data-test={!presentationIsOpen ? 'restorePresentation' : 'minimizePresentation'}
      avoidAdjacentControls={!deviceInfo.isMobile}
      $isDarkThemeEnabled={isDarkThemeEnabled}
      hoverColor={listItemBgHover}
    />
  );
};

PresentationOptionsContainer.propTypes = propTypes;
PresentationOptionsContainer.defaultProps = defaultProps;
export default injectIntl(PresentationOptionsContainer);
