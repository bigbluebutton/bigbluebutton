import React, { Component } from 'react';
import PropTypes from 'prop-types';
import hark from 'hark';
import Icon from '/imports/ui/components/common/icon/component';
import Styled from './styles';
import { defineMessages, injectIntl } from 'react-intl';
import { notify } from '/imports/ui/services/notification';
import TooltipContainer from '/imports/ui/components/common/tooltip/container';
import { isMobile } from '/imports/utils/deviceInfo';
import { ESCAPE } from '/imports/utils/keys';

// Space kept between the alert and the presentation toolbar it is raised above
const PRESENTATION_TOOLBAR_GAP = 8;

const propTypes = {
  inputStream: PropTypes.objectOf(PropTypes.any).isRequired,
  isPresenter: PropTypes.bool.isRequired,
  isViewer: PropTypes.bool.isRequired,
  muted: PropTypes.bool.isRequired,
  // Gives the focus back to the control that raised the alert
  onCloseFocus: PropTypes.func,
};

const defaultProps = {
  onCloseFocus: null,
};

const intlMessages = defineMessages({
  disableMessage: {
    id: 'app.muteWarning.disableMessage',
    description: 'Message used when mute alerts has been disabled',
  },
  tooltip: {
    id: 'app.muteWarning.tooltip',
    description: 'Tooltip message',
  },
  warningLabel: {
    id: 'app.muteWarning.label',
    description: 'Warning when someone speaks while muted',
  },
  unmuteAudio: {
    id: 'app.actionsBar.unmuteLabel',
    description: 'Unmute audio button label',
  },
  closeLabel: {
    id: 'app.muteWarning.closeLabel',
    description: 'Label of the button that closes the muted alert',
  },
});

class MutedAlert extends Component {
  constructor(props) {
    super(props);

    this.state = {
      visible: false,
      raise: 0,
    };

    this.warningRef = React.createRef();

    this.inputStream = null;
    this.speechEvents = null;
    this.timer = null;

    this.cloneMediaStream = this.cloneMediaStream.bind(this);
    this.resetTimer = this.resetTimer.bind(this);
    this.closeAlert = this.closeAlert.bind(this);
    this.handleKeyDown = this.handleKeyDown.bind(this);
  }

  componentDidMount() {
    const MUTE_ALERT_CONFIG = window.meetingClientSettings.public.app.mutedAlert;

    this._isMounted = true;

    if (!this.hasValidInputStream()) return;

    this.cloneMediaStream();
    if (this.inputStream) {
      const { interval, threshold, duration } = MUTE_ALERT_CONFIG;
      this.speechEvents = hark(this.inputStream, { interval, threshold });
      this.speechEvents.on('speaking', () => {
        this.resetTimer();
        if (this._isMounted) this.setState({ visible: true });
      });
      this.speechEvents.on('stopped_speaking', () => {
        if (this._isMounted) {
          this.timer = setTimeout(() => this.hideAlert(), duration);
        }
      });
    }
  }

  componentDidUpdate(prevProps, prevState) {
    this.cloneMediaStream();

    const { muted } = this.props;
    const { visible } = this.state;
    const shown = visible && muted;
    const wasShown = prevState.visible && prevProps.muted;
    if (shown && !wasShown) {
      document.addEventListener('keydown', this.handleKeyDown);
      this.raiseAbovePresentationToolbar();
    } else if (!shown && wasShown) {
      document.removeEventListener('keydown', this.handleKeyDown);
    }
  }

  componentWillUnmount() {
    this._isMounted = false;
    document.removeEventListener('keydown', this.handleKeyDown);
    if (this.speechEvents) this.speechEvents.stop();
    if (this.inputStream) {
      this.inputStream.getTracks().forEach((t) => t.stop());
    }
    this.resetTimer();
  }

  handleKeyDown(e) {
    if (e.key !== ESCAPE) return;
    // Focus elsewhere (e.g. typing in the chat) stays where it is
    const warning = this.warningRef.current;
    if (warning?.contains(document.activeElement)) {
      this.closeAlert(true);
    } else {
      this.hideAlert();
    }
  }

  cloneMediaStream() {
    if (this.inputStream) return;
    const { inputStream } = this.props;

    if (inputStream) {
      this.inputStream = inputStream.clone();
      this.enableInputStreamAudioTracks(this.inputStream);
    }
  }

  /* eslint-disable no-param-reassign */
  enableInputStreamAudioTracks() {
    if (!this.inputStream) return;
    this.inputStream.getAudioTracks().forEach((t) => { t.enabled = true; });
  }
  /* eslint-enable no-param-reassign */

  resetTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  hasValidInputStream() {
    const { inputStream } = this.props;

    if (inputStream
      && (typeof inputStream.getAudioTracks === 'function')
      && (inputStream.getAudioTracks().length > 0)
    ) return true;

    return false;
  }

  // The alert sits above the mute button, which can put it over the slide
  // navigation of the presentation toolbar. When it does, it is moved up so
  // it only covers slide content. Runs before the browser paints the alert.
  raiseAbovePresentationToolbar() {
    const { raise } = this.state;
    const warning = this.warningRef.current;
    const toolbar = document.getElementById('presentationToolbarWrapper');
    if (!warning || !toolbar) {
      if (raise) this.setState({ raise: 0 });
      return;
    }

    const warningRect = warning.getBoundingClientRect();
    const toolbarRect = toolbar.getBoundingClientRect();
    // Position the alert would have without any raise
    const bottom = warningRect.bottom + raise;
    const overlaps = toolbarRect.width > 0
      && warningRect.left < toolbarRect.right
      && warningRect.right > toolbarRect.left
      && bottom > toolbarRect.top
      && warningRect.top + raise < toolbarRect.bottom;
    const nextRaise = overlaps
      ? Math.ceil(bottom - toolbarRect.top + PRESENTATION_TOOLBAR_GAP)
      : 0;
    if (nextRaise !== raise) this.setState({ raise: nextRaise });
  }

  // Hides the alert once the user stops talking. A focused close button would
  // vanish with it: the focus goes to the control that raised the alert first.
  hideAlert() {
    const { onCloseFocus } = this.props;
    const warning = this.warningRef.current;
    if (warning && onCloseFocus && warning.contains(document.activeElement)) onCloseFocus();
    this.setState({ visible: false });
  }

  // When the focus is on the alert (its close button), closing it moves the
  // focus to the control that raised the alert, once the alert is gone
  closeAlert(restoreFocus = false) {
    const { intl, onCloseFocus } = this.props;

    this.setState({ visible: false }, () => {
      if (restoreFocus && onCloseFocus) onCloseFocus();
    });
    if (this.speechEvents) this.speechEvents.stop();

    notify(intl.formatMessage(intlMessages.disableMessage), 'info', 'mute');
  }

  render() {
    const {
      muted, intl,
    } = this.props;
    const { visible, raise } = this.state;
    const closeLabel = intl.formatMessage(intlMessages.closeLabel);

    return visible && muted ? (
      <TooltipContainer
        title={intl.formatMessage(intlMessages.tooltip)}
        position="top"
      >
        <Styled.MuteWarning
          ref={this.warningRef}
          onClick={(e) => {
            // Keep the click from reaching the audio options menu trigger
            e.stopPropagation();
            this.closeAlert();
          }}
          $mobile={isMobile}
          $raise={raise}
        >
          <span>
            {intl.formatMessage(intlMessages.warningLabel, { unmuteIcon: <><span className="sr-only">{intl.formatMessage(intlMessages.unmuteAudio)}</span><Icon iconName="mute" aria-hidden="true" /></> })}
          </span>
          <Styled.CloseButton
            type="button"
            aria-label={closeLabel}
            data-test="closeMutedAlert"
            onClick={(e) => {
              // Keep the click from reaching the alert and the audio options menu trigger
              e.stopPropagation();
              this.closeAlert(true);
            }}
            // Keep Enter from reaching the audio options menu trigger, which
            // opens on keypress; the click it triggers closes the alert
            onKeyPress={(e) => e.stopPropagation()}
          >
            <Icon iconName="close" aria-hidden="true" />
          </Styled.CloseButton>
        </Styled.MuteWarning>
      </TooltipContainer>
    ) : null;
  }
}

MutedAlert.propTypes = propTypes;
MutedAlert.defaultProps = defaultProps;

export default injectIntl(MutedAlert);
