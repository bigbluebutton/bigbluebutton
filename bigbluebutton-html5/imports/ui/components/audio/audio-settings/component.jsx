import React from 'react';
import PropTypes from 'prop-types';
import { defineMessages, injectIntl } from 'react-intl';
import ModalStyles from '/imports/ui/components/common/modal/styles';
import AudioModalFooterContext from '../audio-modal/context';
import AudioTestContainer from '/imports/ui/components/audio/audio-test/container';
import Styled from './styles';
import logger from '/imports/startup/client/logger';
import AudioStreamVolume from '/imports/ui/components/audio/audio-stream-volume/component';
import LocalEchoContainer from '/imports/ui/components/audio/local-echo/container';
import DeviceSelector from '/imports/ui/components/audio/device-selector/component';
import MediaStreamUtils from '/imports/utils/media-stream-utils';
import { hasMediaDevicesEventTarget } from '/imports/ui/services/webrtc-base/utils';
import AudioManager from '/imports/ui/services/audio-manager';
import Session from '/imports/ui/services/storage/in-memory';
import AudioCaptionsSelectContainer from '../audio-graphql/audio-captions/captions/component';
import { destroyWasmProcessor } from '/imports/ui/components/audio/audio-processor/service';

const propTypes = {
  intl: PropTypes.shape({
    formatMessage: PropTypes.func.isRequired,
  }).isRequired,
  animations: PropTypes.bool,
  changeInputDevice: PropTypes.func.isRequired,
  liveChangeInputDevice: PropTypes.func.isRequired,
  changeOutputDevice: PropTypes.func.isRequired,
  updateInputDevices: PropTypes.func.isRequired,
  updateOutputDevices: PropTypes.func.isRequired,
  handleBack: PropTypes.func.isRequired,
  handleConfirmation: PropTypes.func.isRequired,
  handleGUMFailure: PropTypes.func.isRequired,
  isConnecting: PropTypes.bool.isRequired,
  isConnected: PropTypes.bool.isRequired,
  isMuted: PropTypes.bool.isRequired,
  toggleMuteMicrophoneSystem: PropTypes.func.isRequired,
  inputDeviceId: PropTypes.string.isRequired,
  outputDeviceId: PropTypes.string.isRequired,
  produceStreams: PropTypes.bool,
  withEcho: PropTypes.bool,
  notify: PropTypes.func.isRequired,
  unmuteOnExit: PropTypes.bool,
  doGUM: PropTypes.func.isRequired,
  getAudioConstraints: PropTypes.func.isRequired,
  checkMicrophonePermission: PropTypes.func.isRequired,
  supportsTransparentListenOnly: PropTypes.bool.isRequired,
  toggleVoice: PropTypes.func.isRequired,
  permissionStatus: PropTypes.string,
  isTranscriptionEnabled: PropTypes.bool.isRequired,
  transcriptionNotReady: PropTypes.bool,
  transcriptionNeedsDownload: PropTypes.bool,
  downloadTranscriptionLanguage: PropTypes.func,
  skipAudioOptions: PropTypes.func.isRequired,
};

const defaultProps = {
  animations: true,
  produceStreams: false,
  withEcho: false,
  unmuteOnExit: false,
  permissionStatus: null,
  transcriptionNotReady: false,
  transcriptionNeedsDownload: false,
  downloadTranscriptionLanguage: () => Promise.resolve(false),
};

const intlMessages = defineMessages({
  testSpeakerLabel: {
    id: 'app.audio.audioSettings.testSpeakerLabel',
    description: 'Test speaker label',
  },
  captionsSelectorLabel: {
    id: 'app.audio.captions.speech.title',
    description: 'Audio speech recognition title',
  },
  backLabel: {
    id: 'app.audio.backLabel',
    description: 'audio settings back button label',
  },
  micSourceLabel: {
    id: 'app.audio.audioSettings.microphoneSourceLabel',
    description: 'Label for mic source',
  },
  speakerSourceLabel: {
    id: 'app.audio.audioSettings.speakerSourceLabel',
    description: 'Label for speaker source',
  },
  streamVolumeLabel: {
    id: 'app.audio.audioSettings.microphoneStreamLabel',
    description: 'Label for stream volume',
  },
  retryLabel: {
    id: 'app.audio.joinAudio',
    description: 'Confirmation button label',
  },
  deviceChangeFailed: {
    id: 'app.audioNotification.deviceChangeFailed',
    description: 'Device change failed',
  },
  confirmLabel: {
    id: 'app.audio.audioSettings.confirmLabel',
    description: 'Audio settings confirmation button label',
  },
  cancelLabel: {
    id: 'app.audio.audioSettings.cancelLabel',
    description: 'Audio settings cancel button label',
  },
  findingDevicesTitle: {
    id: 'app.audio.audioSettings.findingDevicesTitle',
    description: 'Message for finding audio devices',
  },
  noMicSelectedWarning: {
    id: 'app.audio.audioSettings.noMicSelectedWarning',
    description: 'Warning when no mic is selected',
  },
  baseSubtitle: {
    id: 'app.audio.audioSettings.baseSubtitle',
    description: 'Base subtitle for audio settings',
  },
});

class AudioSettings extends React.Component {
  constructor(props) {
    super(props);

    const {
      inputDeviceId,
      outputDeviceId,
      unmuteOnExit,
      permissionStatus,
    } = props;

    this.handleInputChange = this.handleInputChange.bind(this);
    this.handleOutputChange = this.handleOutputChange.bind(this);
    this.handleConfirmationClick = this.handleConfirmationClick.bind(this);
    this.unmuteOnExit = this.unmuteOnExit.bind(this);
    this.updateDeviceList = this.updateDeviceList.bind(this);

    this.state = {
      inputDeviceId,
      outputDeviceId,
      // If streams need to be produced, device selectors and audio join are
      // blocked until at least one stream is generated
      producingStreams: props.produceStreams,
      stream: null,
      unmuteOnExit,
      audioInputDevices: [],
      audioOutputDevices: [],
      findingDevices: permissionStatus === 'prompt' || permissionStatus === 'denied',
    };

    this._isMounted = false;
    this._confirmedWithStream = false;
  }

  componentDidMount() {
    const {
      inputDeviceId,
      outputDeviceId,
    } = this.state;
    const {
      isConnected,
      isMuted,
      toggleMuteMicrophoneSystem,
      checkMicrophonePermission,
      toggleVoice,
      permissionStatus,
    } = this.props;

    Session.setItem('inEchoTest', true);
    this._isMounted = true;
    // Guarantee initial in/out devices are initialized on all ends
    AudioManager.isEchoTest = true;

    this._registerFooter();
    checkMicrophonePermission({ gumOnPrompt: true, permissionStatus })
      .then(this.updateDeviceList)
      .then(() => {
        if (!this._isMounted) return;

        if (hasMediaDevicesEventTarget()) {
          navigator.mediaDevices.addEventListener(
            'devicechange',
            this.updateDeviceList,
          );
        }
        this.setState({ findingDevices: false });
        this.setInputDevice(inputDeviceId);
        this.setOutputDevice(outputDeviceId);
      });

    // If connected and unmuted, we need to mute the audio and revert it
    // back to the original state on exit.
    if (isConnected && !isMuted) {
      toggleMuteMicrophoneSystem(isMuted, toggleVoice);
      // We only need to revert the mute state if the user is not listen-only
      if (inputDeviceId !== 'listen-only') this.setState({ unmuteOnExit: true });
    }
  }

  componentDidUpdate(prevProps, prevState) {
    const {
      permissionStatus, isConnecting, isConnected, skipAudioOptions, handleBack,
      transcriptionNotReady,
    } = this.props;
    const { producingStreams } = this.state;

    if (prevProps.permissionStatus !== permissionStatus) {
      this.updateDeviceList();
    }

    const footerChanged = prevProps.isConnecting !== isConnecting
      || prevProps.isConnected !== isConnected
      || prevState.producingStreams !== producingStreams
      || prevProps.skipAudioOptions !== skipAudioOptions
      || prevProps.handleBack !== handleBack
      || prevProps.transcriptionNotReady !== transcriptionNotReady;

    if (footerChanged) {
      this._registerFooter();
    }
  }

  componentWillUnmount() {
    const { stream } = this.state;
    const { setFooterContent } = this.context;

    Session.setItem('inEchoTest', false);
    this._isMounted = false;
    setFooterContent(null);

    if (stream) {
      if (!this._confirmedWithStream) {
        // Stream was not passed from handleConfirmation to the join flow (audio-manager).
        // We MUST clean it up here - in the other scenario, audio-manager handles it.
        destroyWasmProcessor(stream);
        MediaStreamUtils.stopMediaStreamTracks(stream);
      }
    }

    AudioManager.isEchoTest = false;

    if (hasMediaDevicesEventTarget()) {
      navigator.mediaDevices.removeEventListener(
        'devicechange', this.updateDeviceList,
      );
    }

    this.unmuteOnExit();
  }

  handleInputChange(deviceId) {
    this.setInputDevice(deviceId);
  }

  handleOutputChange(deviceId) {
    this.setOutputDevice(deviceId);
  }

  handleConfirmationClick({ languagePackReady = false } = {}) {
    const { stream, inputDeviceId: selectedInputDeviceId } = this.state;
    const {
      isConnected,
      produceStreams,
      handleConfirmation,
      liveChangeInputDevice,
      transcriptionNeedsDownload,
      downloadTranscriptionLanguage,
    } = this.props;

    // A transcription language without its on-device language pack: confirming downloads it,
    // and the modal stays open until the download ends. A failure leaves it open to try again.
    if (transcriptionNeedsDownload && !languagePackReady) {
      downloadTranscriptionLanguage().then((installed) => {
        if (installed && this._isMounted) this.handleConfirmationClick({ languagePackReady: true });
      });
      return;
    }

    const confirm = () => {
      // Stream generation disabled or there isn't any stream: just run the provided callback
      if (!produceStreams || !stream) return handleConfirmation();

      // Not connected: pass the original stream to the join flow (audio-manager).
      // No spurioous gUMs or processors etc
      if (!isConnected) {
        // Skip processor/track cleanup on unmount
        this._confirmedWithStream = true;

        return handleConfirmation(stream);
      }

      // Connected: liveChangeInputDevice already handled the device switch
      // with its own processor. Clone for the callback; the preview processor
      // will be cleaned up on unmount.
      const clonedStream = stream.clone();

      return handleConfirmation(clonedStream);
    };

    if (isConnected) {
      // If connected, we need to use the in-call device change method so that all
      // components pick up the change and the peer is properly updated.
      liveChangeInputDevice(selectedInputDeviceId).catch((error) => {
        logger.warn({
          logCode: 'audiosettings_live_change_device_failed',
          extraInfo: {
            errorMessage: error?.message,
            errorStack: error?.stack,
            errorName: error?.name,
          },
        }, `Audio settings live change device failed: ${error.name}`);
      }).finally(() => {
        confirm();
      });
    } else {
      confirm();
    }
  }

  setInputDevice(deviceId) {
    const {
      isConnected,
      handleGUMFailure,
      changeInputDevice,
      produceStreams,
      intl,
      notify,
    } = this.props;
    const {
      inputDeviceId: currentInputDeviceId,
      audioInputDevices,
      audioOutputDevices,
    } = this.state;
    try {
      if (!isConnected) changeInputDevice(deviceId);

      // Only generate input streams if they're going to be used with something
      // In this case, the volume meter or local echo test.
      if (produceStreams) {
        this.setState({
          producingStreams: true,
        });
        this.generateInputStream(deviceId).then((stream) => {
          // Extract the deviceId again from the stream to guarantee consistency
          // between stream DID vs chosen DID. That's necessary in scenarios where,
          // eg, there's no default/pre-set deviceId ('') and the browser's
          // default device has been altered by the user (browser default != system's
          // default).
          let extractedDeviceId = deviceId;

          if (stream) {
            extractedDeviceId = MediaStreamUtils.extractDeviceIdFromStream(stream, 'audio');

            if (extractedDeviceId !== deviceId && !isConnected) {
              changeInputDevice(extractedDeviceId);
            }
          }

          // Component unmounted after gUM resolution -> skip echo rendering
          if (!this._isMounted) return;

          this.setState({
            inputDeviceId: extractedDeviceId,
            stream,
          });

          // Update the device list after the stream has been generated.
          // This is necessary to guarantee the device list is up-to-date, mainly
          // in Firefox as it omit labels if no active stream is present (even if
          // gUM permission is flagged as granted).
          this.updateDeviceList();
        }).catch((error) => {
          const handleFailure = (devices) => {
            const inputDevices = devices?.audioInputDevices.map((device) => device.toJSON());
            const outputDevices = devices?.audioOutputDevices.map((device) => device.toJSON());
            logger.warn({
              logCode: 'audiosettings_gum_failed',
              extraInfo: {
                inputDeviceId: deviceId,
                inputDevices,
                outputDevices,
                errorMessage: error.message,
                errorName: error.name,
              },
            }, `Audio settings gUM failed: ${error.name}`);
            handleGUMFailure(error);
          };

          // Forcibly run enumeration after gUM failure to add I/O data to the
          // error log for better debugging.
          if ((audioInputDevices.length === 0 || audioOutputDevices.length === 0)
            && this._isMounted) {
            this.updateDeviceList().then(handleFailure);
          } else {
            handleFailure({ audioInputDevices, audioOutputDevices });
          }
        }).finally(() => {
          // Component unmounted after gUM resolution -> skip echo rendering
          if (!this._isMounted) return;

          this.setState({
            producingStreams: false,
          });
        });
      } else {
        this.setState({
          inputDeviceId: deviceId,
        });
      }
    } catch (error) {
      logger.debug(
        {
          logCode: 'audiosettings_input_device_change_failure',
          extraInfo: {
            errorName: error.name,
            errorMessage: error.message,
            deviceId: currentInputDeviceId,
            newDeviceId: deviceId,
          },
        },
        `Audio settings: error changing input device - {${error.name}: ${error.message}}`,
      );
      notify(intl.formatMessage(intlMessages.deviceChangeFailed), true);
    }
  }

  setOutputDevice(deviceId) {
    const { outputDeviceId: currentOutputDeviceId } = this.state;
    const {
      changeOutputDevice,
      withEcho,
      intl,
      notify,
    } = this.props;

    // withEcho usage (isLive arg): if local echo is enabled we need the device
    // change to be performed seamlessly (which is what the isLive parameter guarantees)
    changeOutputDevice(deviceId, withEcho)
      .then(() => {
        this.setState({
          outputDeviceId: deviceId,
        });
      })
      .catch((error) => {
        logger.debug({
          logCode: 'audiosettings_output_device_change_failure',
          extraInfo: {
            errorName: error.name,
            errorMessage: error.message,
            deviceId: currentOutputDeviceId,
            newDeviceId: deviceId,
          },
        }, `Audio settings: error changing output device - {${error.name}: ${error.message}}`);
        notify(intl.formatMessage(intlMessages.deviceChangeFailed), true);
      });
  }

  _registerFooter() {
    const { setFooterContent } = this.context;
    const {
      intl, isConnected, isConnecting, skipAudioOptions, handleBack, transcriptionNotReady,
    } = this.props;
    const { producingStreams } = this.state;

    // Both disabled while the on-device language pack of the transcription language is checked or
    // downloaded
    setFooterContent(
      <ModalStyles.FooterActions>
        <ModalStyles.FooterButton
          variant="secondary"
          label={(isConnected || skipAudioOptions())
            ? intl.formatMessage(intlMessages.cancelLabel)
            : intl.formatMessage(intlMessages.backLabel)}
          onClick={handleBack}
          disabled={isConnecting || transcriptionNotReady}
        />
        <ModalStyles.FooterButton
          variant="primary"
          dataTest="joinEchoTestButton"
          label={isConnected
            ? intl.formatMessage(intlMessages.confirmLabel)
            : intl.formatMessage(intlMessages.retryLabel)}
          onClick={() => this.handleConfirmationClick()}
          disabled={isConnecting || producingStreams || transcriptionNotReady}
        />
      </ModalStyles.FooterActions>,
    );
  }

  updateDeviceList() {
    const { updateInputDevices, updateOutputDevices } = this.props;

    return navigator.mediaDevices.enumerateDevices()
      .then((devices) => {
        const audioInputDevices = devices.filter((i) => i.kind === 'audioinput');
        const audioOutputDevices = devices.filter((i) => i.kind === 'audiooutput');

        // Update audio devices in AudioManager
        updateInputDevices(audioInputDevices);
        updateOutputDevices(audioOutputDevices);
        this.setState({
          audioInputDevices,
          audioOutputDevices,
        });

        return {
          audioInputDevices,
          audioOutputDevices,
        };
      })
      .catch((error) => {
        logger.warn({
          logCode: 'audiosettings_enumerate_devices_error',
          extraInfo: {
            errorName: error.name,
            errorMessage: error.message,
          },
        }, `Audio settings: error enumerating devices - {${error.name}: ${error.message}}`);
      });
  }

  unmuteOnExit() {
    const {
      toggleMuteMicrophoneSystem,
      toggleVoice,
    } = this.props;
    const { unmuteOnExit } = this.state;

    // Unmutes microphone if flagged to do so
    if (unmuteOnExit) toggleMuteMicrophoneSystem(true, toggleVoice);
  }

  generateInputStream(inputDeviceId) {
    const { doGUM, getAudioConstraints, isConnected } = this.props;
    const { stream } = this.state;

    if (stream) {
      const currentDeviceId = MediaStreamUtils.extractDeviceIdFromStream(stream, 'audio');

      if (currentDeviceId === inputDeviceId) return Promise.resolve(stream);

      destroyWasmProcessor(stream);
      MediaStreamUtils.stopMediaStreamTracks(stream);
    }

    if (inputDeviceId === 'listen-only') return Promise.resolve(null);

    // When already connected, the bridge _should_ have a working gUM stream.
    // Reuse it cloned instead of calling doGUM again for two reasons: no trailing
    // gUM requests surfaced to end users in finnicky browsers (ahem FF + iframes)
    // and no duplicated processing pipelines (WASM-based).
    if (isConnected) {
      const bridgeStream = AudioManager.inputStream;
      const isBridgeStreamLive = bridgeStream?.active
        && bridgeStream.getAudioTracks().some((t) => t.readyState === 'live');

      if (isBridgeStreamLive) {
        const bridgeDeviceId = MediaStreamUtils.extractDeviceIdFromStream(
          bridgeStream,
          'audio',
        );

        if (bridgeDeviceId === inputDeviceId) {
          const clonedStream = bridgeStream.clone();
          // Guarantee the stream is unmuted for echo test purposes.
          // Only applies to our local clone.
          clonedStream.getAudioTracks().forEach((track) => {
            // eslint-disable-next-line no-param-reassign
            track.enabled = true;
          });

          return Promise.resolve(clonedStream);
        }
      }
    }

    const constraints = {
      audio: getAudioConstraints({ deviceId: inputDeviceId }),
    };

    // Preview stream — don't promote its processor as the primary.
    return doGUM(constraints, { retryOnFailure: true, adoptProcessorAsPrimary: false });
  }

  renderAudioCaptionsSelector() {
    const { intl, isTranscriptionEnabled } = this.props;

    if (!isTranscriptionEnabled) return null;

    return (
      <Styled.FormElement>
        <Styled.LabelSmall htmlFor="audioSettingsCaptionsSelector">
          {intl.formatMessage(intlMessages.captionsSelectorLabel)}
          <AudioCaptionsSelectContainer
            id="audioSettingsCaptionsSelector"
            showTitleLabel={false}
            inAudioModal
          />
        </Styled.LabelSmall>
      </Styled.FormElement>
    );
  }

  renderDeviceSelectors() {
    const {
      inputDeviceId,
      outputDeviceId,
      producingStreams,
      audioInputDevices,
      audioOutputDevices,
      findingDevices,
    } = this.state;
    const {
      intl,
      isConnecting,
      supportsTransparentListenOnly,
      withEcho,
    } = this.props;
    const { stream } = this.state;
    const blocked = producingStreams || isConnecting || findingDevices;

    return (
      <>
        <Styled.FormElement>
          <Styled.LabelSmall htmlFor="inputDeviceSelector">
            {intl.formatMessage(intlMessages.micSourceLabel)}
            <DeviceSelector
              id="inputDeviceSelector"
              deviceId={inputDeviceId}
              devices={audioInputDevices}
              kind="audioinput"
              blocked={blocked}
              onChange={this.handleInputChange}
              intl={intl}
              supportsTransparentListenOnly={supportsTransparentListenOnly}
            />
          </Styled.LabelSmall>
        </Styled.FormElement>
        <Styled.LabelSmallFullWidth htmlFor="audioStreamVolume">
          {intl.formatMessage(intlMessages.streamVolumeLabel)}
          <AudioStreamVolume id="audioStreamVolume" stream={stream} />
        </Styled.LabelSmallFullWidth>
        <Styled.FormElement>
          <Styled.LabelSmall htmlFor="outputDeviceSelector">
            {intl.formatMessage(intlMessages.speakerSourceLabel)}
            <DeviceSelector
              id="outputDeviceSelector"
              deviceId={outputDeviceId}
              devices={audioOutputDevices}
              kind="audiooutput"
              blocked={blocked}
              onChange={this.handleOutputChange}
              intl={intl}
              supportsTransparentListenOnly={supportsTransparentListenOnly}
            />
          </Styled.LabelSmall>
        </Styled.FormElement>
        <Styled.LabelSmall htmlFor="audioTest">
          {intl.formatMessage(intlMessages.testSpeakerLabel)}
          {!withEcho ? (
            <AudioTestContainer id="audioTest" />
          ) : (
            <LocalEchoContainer
              intl={intl}
              outputDeviceId={outputDeviceId}
              stream={stream}
            />
          )}
        </Styled.LabelSmall>
        {this.renderAudioCaptionsSelector()}
      </>
    );
  }

  renderAudioNote() {
    const {
      animations,
      intl,
    } = this.props;
    const { findingDevices, inputDeviceId: selectedInputDeviceId } = this.state;
    let subtitle = intl.formatMessage(intlMessages.baseSubtitle);

    if (findingDevices) {
      subtitle = intl.formatMessage(intlMessages.findingDevicesTitle);
    } else if (selectedInputDeviceId === 'listen-only') {
      subtitle = intl.formatMessage(intlMessages.noMicSelectedWarning);
    }

    return (
      <Styled.AudioNote>
        <span>{subtitle}</span>
        {findingDevices && <Styled.FetchingAnimation animations={animations} />}
      </Styled.AudioNote>
    );
  }

  render() {
    return (
      <Styled.FormWrapper data-test="audioSettingsModal">
        {this.renderAudioNote()}
        <Styled.Form>
          {this.renderDeviceSelectors()}
        </Styled.Form>
      </Styled.FormWrapper>
    );
  }
}

AudioSettings.contextType = AudioModalFooterContext;
AudioSettings.propTypes = propTypes;
AudioSettings.defaultProps = defaultProps;

export default injectIntl(AudioSettings);
