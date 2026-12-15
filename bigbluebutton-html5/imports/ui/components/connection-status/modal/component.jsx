import React, { PureComponent } from 'react';
import { FormattedTime, defineMessages, injectIntl } from 'react-intl';
import PropTypes from 'prop-types';
import { BBBScrollArea } from '@bigbluebutton/bbb-ui-components-react';
import { colorWhite } from '/imports/ui/stylesheets/styled-components/palette';
import TooltipContainer from '/imports/ui/components/common/tooltip/container';
import Icon from '/imports/ui/components/connection-status/icon/component';
import VisuallyHidden from '/imports/ui/components/common/visually-hidden/styles';
import Styled from './styles';
import ConnectionStatusHelper from '../status-helper/component';
import Auth from '/imports/ui/services/auth';
import connectionStatus from '../../../core/graphql/singletons/connectionStatus';

const MIN_TIMEOUT = 3000;

const intlMessages = defineMessages({
  ariaTitle: {
    id: 'app.connection-status.ariaTitle',
    description: 'Connection status aria title',
  },
  title: {
    id: 'app.connection-status.title',
    description: 'Connection status title',
  },
  description: {
    id: 'app.connection-status.description',
    description: 'Connection status description',
  },
  empty: {
    id: 'app.connection-status.empty',
    description: 'Connection status empty',
  },
  audioLabel: {
    id: 'app.settings.audioTab.label',
    description: 'Audio label',
  },
  videoLabel: {
    id: 'app.settings.videoTab.label',
    description: 'Video label',
  },
  copy: {
    id: 'app.connection-status.copy',
    description: 'Copy network data',
  },
  copied: {
    id: 'app.connection-status.copied',
    description: 'Copied network data',
  },
  offline: {
    id: 'app.connection-status.offline',
    description: 'Offline user',
  },
  dataSaving: {
    id: 'app.settings.dataSavingTab.description',
    description: 'Description of data saving',
  },
  webcam: {
    id: 'app.settings.dataSavingTab.webcam',
    description: 'Webcam data saving switch',
  },
  screenshare: {
    id: 'app.settings.dataSavingTab.screenShare',
    description: 'Screenshare data saving switch',
  },
  on: {
    id: 'app.switch.onLabel',
    description: 'label for toggle switch on state',
  },
  off: {
    id: 'app.switch.offLabel',
    description: 'label for toggle switch off state',
  },
  no: {
    id: 'app.connection-status.no',
    description: 'No to is using turn',
  },
  yes: {
    id: 'app.connection-status.yes',
    description: 'Yes to is using turn',
  },
  usingTurn: {
    id: 'app.connection-status.usingTurn',
    description: 'User is using turn server',
  },
  jitter: {
    id: 'app.connection-status.jitter',
    description: 'Jitter buffer in ms',
  },
  lostPackets: {
    id: 'app.connection-status.lostPackets',
    description: 'Number of lost packets',
  },
  audioUploadRate: {
    id: 'app.connection-status.audioUploadRate',
    description: 'Label for audio current upload rate',
  },
  audioDownloadRate: {
    id: 'app.connection-status.audioDownloadRate',
    description: 'Label for audio current download rate',
  },
  videoUploadRate: {
    id: 'app.connection-status.videoUploadRate',
    description: 'Label for video current upload rate',
  },
  videoDownloadRate: {
    id: 'app.connection-status.videoDownloadRate',
    description: 'Label for video current download rate',
  },
  connectionStats: {
    id: 'app.connection-status.connectionStats',
    description: 'Label for Connection Stats tab',
  },
  myLogs: {
    id: 'app.connection-status.myLogs',
    description: 'Label for My Logs tab',
  },
  sessionLogs: {
    id: 'app.connection-status.sessionLogs',
    description: 'Label for Session Logs tab',
  },
  next: {
    id: 'app.connection-status.next',
    description: 'Label for the next page of the connection stats tab',
  },
  prev: {
    id: 'app.connection-status.prev',
    description: 'Label for the previous page of the connection stats tab',
  },
  clientNotResponding: {
    id: 'app.connection-status.clientNotRespondingWarning',
    description: 'Text for Client not responding warning',
  },
  noEvent: {
    id: 'app.connection-status.connectionStatusNoEvent',
    description: 'Text for inform on status without event ot time of occurrence',
  },
  lastTimeActive: {
    id: 'app.connection-status.lastTimeActive',
    description: 'Last time the client confirmed its connection was alive (sent a connection-alive message)',
  },
  levelLabel: {
    id: 'app.connection-status.levelLabel',
    description: 'Connection level label',
  },
  levelNormal: {
    id: 'app.connection-status.level.normal',
    description: 'Normal connection level',
  },
  levelWarning: {
    id: 'app.connection-status.level.warning',
    description: 'Warning connection level',
  },
  levelDanger: {
    id: 'app.connection-status.level.danger',
    description: 'Danger connection level',
  },
  levelCritical: {
    id: 'app.connection-status.level.critical',
    description: 'Critical connection level',
  },
});

const levelMessages = {
  normal: intlMessages.levelNormal,
  warning: intlMessages.levelWarning,
  danger: intlMessages.levelDanger,
  critical: intlMessages.levelCritical,
};

const propTypes = {
  setModalIsOpen: PropTypes.func.isRequired,
  intl: PropTypes.shape({
    formatMessage: PropTypes.func.isRequired,
  }).isRequired,
  networkData: PropTypes.shape({
    ready: PropTypes.bool,
    audio: PropTypes.shape({
      audioCurrentUploadRate: PropTypes.number,
      audioCurrentDownloadRate: PropTypes.number,
      jitter: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
      packetsLost: PropTypes.number,
      transportStats: PropTypes.shape({
        isUsingTurn: PropTypes.bool,
      }),
    }),
    video: PropTypes.shape({
      videoCurrentUploadRate: PropTypes.number,
      videoCurrentDownloadRate: PropTypes.number,
    }),
  }),
  isModalOpen: PropTypes.bool.isRequired,
};

const isConnectionStatusEmpty = (connectionStatusParam) => {
  // Check if it's defined
  if (!connectionStatusParam) return true;

  // Check if it's an array
  if (!Array.isArray(connectionStatusParam)) return true;

  // Check if is empty
  if (connectionStatusParam.length === 0) return true;

  return false;
};

class ConnectionStatusComponent extends PureComponent {
  constructor(props) {
    super(props);

    const { intl } = this.props;

    this.state = {
      selectedTab: 0,
      copyButtonText: intl.formatMessage(intlMessages.copy),
    };
    this.setButtonMessage = this.setButtonMessage.bind(this);
    this.audioUploadLabel = intl.formatMessage(intlMessages.audioUploadRate);
    this.audioDownloadLabel = intl.formatMessage(intlMessages.audioDownloadRate);
    this.videoUploadLabel = intl.formatMessage(intlMessages.videoUploadRate);
    this.videoDownloadLabel = intl.formatMessage(intlMessages.videoDownloadRate);
    this.handleSelectTab = this.handleSelectTab.bind(this);
  }

  componentWillUnmount() {
    clearTimeout(this.copyNetworkDataTimeout);
  }

  handleSelectTab(tab) {
    this.setState({
      selectedTab: tab,
    });
  }

  setButtonMessage(msg) {
    this.setState({
      copyButtonText: msg,
    });
  }

  /**
   * Copy network data to clipboard
   * @return {Promise}   A Promise that is resolved after data is copied.
   *
   *
   */
  async copyNetworkData() {
    const { intl, networkData } = this.props;

    if (!networkData?.ready) return;

    this.setButtonMessage(intl.formatMessage(intlMessages.copied));

    const data = JSON.stringify(networkData, null, 2);

    await navigator.clipboard.writeText(data);

    this.copyNetworkDataTimeout = setTimeout(() => {
      this.setButtonMessage(intl.formatMessage(intlMessages.copy));
    }, MIN_TIMEOUT);
  }

  renderEmpty() {
    const { intl } = this.props;

    return (
      <Styled.Item last data-test="connectionStatusItemEmpty">
        <Styled.Left>
          <Styled.FullName>
            <Styled.Text>
              {intl.formatMessage(intlMessages.empty)}
            </Styled.Text>
          </Styled.FullName>
        </Styled.Left>
      </Styled.Item>
    );
  }

  renderConnections() {
    const {
      connectionData,
      intl,
    } = this.props;

    const { selectedTab } = this.state;

    if (isConnectionStatusEmpty(connectionData) && selectedTab !== 1) return this.renderEmpty();

    let connections = connectionData;
    if (selectedTab === 1) {
      connections = connections.filter((curr) => curr.user.userId === Auth.userID);
      if (isConnectionStatusEmpty(connections)) {
        connections = connectionStatus.getUserNetworkHistory();
      }
      if (isConnectionStatusEmpty(connections)) return this.renderEmpty();
    }

    return connections.map((conn, index) => {
      const dateTime = new Date(conn.lastUnstableStatusAt);
      const lastActiveConnection = conn.connectionAliveAt
        ? new Date(conn.connectionAliveAt) : new Date();
      const levelMessage = levelMessages[conn.lastUnstableStatus];
      return (
        <Styled.Item
          key={`${conn.user.name}-${conn.user.userId}`}
          last={(index + 1) === connections.length}
          data-test="connectionStatusItemUser"
        >
          <Styled.Left>
            <Styled.AvatarWrapper>
              <Styled.Avatar
                you={conn.user.userId === Auth.userID}
                avatar={conn.user?.avatar || ''}
                moderator={conn.user.isModerator}
                color={conn.user.color}
              >
                {(conn.user.name?.toLowerCase()?.slice(0, 2)) || ''}
              </Styled.Avatar>
            </Styled.AvatarWrapper>
            <Styled.Name>
              <Styled.Text
                offline={!conn.user.currentlyInMeeting}
                data-test={!conn.user.currentlyInMeeting ? 'offlineUser' : null}
              >
                {conn.user.name}
                {!conn.user.currentlyInMeeting ? ` (${intl.formatMessage(intlMessages.offline)})` : null}
              </Styled.Text>
            </Styled.Name>
            {
              !conn.clientNotResponding ? (
                <Styled.Status>
                  <Styled.Icon>
                    <Icon level={conn.lastUnstableStatus} />
                  </Styled.Icon>
                  {levelMessage ? (
                    <VisuallyHidden.VisuallyHidden data-test="connectionStatusLevel">
                      {intl.formatMessage(intlMessages.levelLabel, {
                        level: intl.formatMessage(levelMessage),
                      })}
                    </VisuallyHidden.VisuallyHidden>
                  ) : null}
                </Styled.Status>
              ) : null
            }
            {conn.clientNotResponding && conn.user.currentlyInMeeting
              ? (
                <Styled.ClientNotRespondingText>
                  {intl.formatMessage(intlMessages.clientNotResponding)}
                </Styled.ClientNotRespondingText>
              ) : null}
          </Styled.Left>
          <Styled.Right>
            <Styled.Time>
              {
                !conn.clientNotResponding
                  ? (
                    <time dateTime={dateTime}>
                      <FormattedTime value={dateTime} />
                    </time>
                  )
                  : (
                    <TooltipContainer
                      placement="top"
                      title={intl.formatMessage(intlMessages.lastTimeActive)}
                    >
                      <Styled.TimeActive dateTime={lastActiveConnection}>
                        <FormattedTime value={lastActiveConnection} />
                      </Styled.TimeActive>
                    </TooltipContainer>
                  )
              }
            </Styled.Time>
          </Styled.Right>
        </Styled.Item>
      );
    });
  }

  /**
   * Render network data , containing information about current upload and
   * download rates
   * @return {Object} The component to be renderized.
   */
  renderNetworkData() {
    const { enableNetworkStats } = window.meetingClientSettings.public.app;

    if (!enableNetworkStats) {
      return null;
    }

    const {
      audioUploadLabel,
      audioDownloadLabel,
      videoUploadLabel,
      videoDownloadLabel,
    } = this;

    const {
      intl,
      setModalIsOpen,
      connectionData,
      setAdjustYourSettingsModalIsOpen,
    } = this.props;

    const { networkData } = this.props;

    const {
      audioCurrentUploadRate,
      audioCurrentDownloadRate,
      jitter,
      packetsLost,
      transportStats,
    } = networkData.audio;

    const {
      videoCurrentUploadRate,
      videoCurrentDownloadRate,
    } = networkData.video;

    let isUsingTurn = '--';

    if (transportStats) {
      switch (transportStats.isUsingTurn) {
        case true:
          isUsingTurn = intl.formatMessage(intlMessages.yes);
          break;
        case false:
          isUsingTurn = intl.formatMessage(intlMessages.no);
          break;
        default:
          break;
      }
    }

    return (
      <Styled.NetworkDataContainer
        id="scroll-box"
        data-test="networkDataContainer"
        tabIndex={0}
      >
        <Styled.HelperWrapper>
          <Styled.Helper>
            <ConnectionStatusHelper
              connectionData={connectionData}
              closeModal={() => setModalIsOpen(false)}
              setAdjustYourSettingsModalIsOpen={setAdjustYourSettingsModalIsOpen}
            />
          </Styled.Helper>
        </Styled.HelperWrapper>
        <Styled.NetworkDataContent>
          <Styled.DataColumn>
            <Styled.NetworkData>
              <div>{`${audioUploadLabel}`}</div>
              <div>{`${audioCurrentUploadRate}k ↑`}</div>
            </Styled.NetworkData>
            <Styled.NetworkData>
              <div>{`${videoUploadLabel}`}</div>
              <div data-test="videoUploadRateData">{`${videoCurrentUploadRate}k ↑`}</div>
            </Styled.NetworkData>
            <Styled.NetworkData>
              <div>{`${intl.formatMessage(intlMessages.jitter)}`}</div>
              <div>{`${jitter} ms`}</div>
            </Styled.NetworkData>
            <Styled.NetworkData>
              <div>{`${intl.formatMessage(intlMessages.usingTurn)}`}</div>
              <div>{`${isUsingTurn}`}</div>
            </Styled.NetworkData>
          </Styled.DataColumn>

          <Styled.DataColumn>
            <Styled.NetworkData>
              <div>{`${audioDownloadLabel}`}</div>
              <div>{`${audioCurrentDownloadRate}k ↓`}</div>
            </Styled.NetworkData>
            <Styled.NetworkData>
              <div>{`${videoDownloadLabel}`}</div>
              <div>{`${videoCurrentDownloadRate}k ↓`}</div>
            </Styled.NetworkData>
            <Styled.NetworkData>
              <div>{`${intl.formatMessage(intlMessages.lostPackets)}`}</div>
              <div>{`${packetsLost}`}</div>
            </Styled.NetworkData>
            <Styled.NetworkData invisible>
              <div>Content Hidden</div>
              <div>0</div>
            </Styled.NetworkData>
          </Styled.DataColumn>
        </Styled.NetworkDataContent>
      </Styled.NetworkDataContainer>
    );
  }

  /**
   * Renders the clipboard's copy button, for network stats.
   * @return {Object} - The component to be renderized
   */
  renderCopyDataButton() {
    const { networkData } = this.props;
    const { enableCopyNetworkStatsButton } = window.meetingClientSettings.public.app;

    if (!enableCopyNetworkStatsButton) {
      return null;
    }

    const { copyButtonText } = this.state;
    return (
      <Styled.CopyContainer aria-live="polite">
        <Styled.Copy
          disabled={!networkData?.ready}
          role="button"
          data-test="copyStats"
          // eslint-disable-next-line react/jsx-no-bind
          onClick={this.copyNetworkData.bind(this)}
          // eslint-disable-next-line react/jsx-no-bind
          onKeyPress={this.copyNetworkData.bind(this)}
          tabIndex={0}
        >
          {copyButtonText}
        </Styled.Copy>
      </Styled.CopyContainer>
    );
  }

  render() {
    const {
      setModalIsOpen,
      intl,
      isModalOpen,
      amIModerator,
    } = this.props;

    const { selectedTab } = this.state;

    if (!isModalOpen) return null;

    return (
      <Styled.ConnectionStatusModal
        priority="low"
        onRequestClose={() => setModalIsOpen(false)}
        title={intl.formatMessage(intlMessages.title)}
        isOpen={isModalOpen}
        contentLabel={intl.formatMessage(intlMessages.ariaTitle)}
        dataTest="connectionStatusModal"
        allowScroll={false}
        shouldCloseOnOverlayClick
        noFooter={false}
        showDividers
        footerContent={this.renderCopyDataButton()}
      >
        <Styled.Container>
          <Styled.ConnectionTabs
            onSelect={this.handleSelectTab}
            selectedIndex={selectedTab}
          >
            <Styled.ConnectionTabList>
              <Styled.ConnectionTabSelector selectedClassName="is-selected">
                <span id="connection-status-tab">{intl.formatMessage(intlMessages.title)}</span>
              </Styled.ConnectionTabSelector>
              <Styled.ConnectionTabSelector selectedClassName="is-selected">
                <span id="my-logs-tab">{intl.formatMessage(intlMessages.myLogs)}</span>
              </Styled.ConnectionTabSelector>
              {amIModerator
                && (
                  <Styled.ConnectionTabSelector selectedClassName="is-selected">
                    <span id="session-logs-tab">{intl.formatMessage(intlMessages.sessionLogs)}</span>
                  </Styled.ConnectionTabSelector>
                )}
            </Styled.ConnectionTabList>
            <Styled.ConnectionTabPanel selectedClassName="is-selected">
              <div>
                {this.renderNetworkData()}
              </div>
            </Styled.ConnectionTabPanel>
            <Styled.ConnectionTabPanel selectedClassName="is-selected">
              <BBBScrollArea fadeColor={colorWhite}>
                <ul>{this.renderConnections()}</ul>
              </BBBScrollArea>
            </Styled.ConnectionTabPanel>
            {amIModerator
              && (
                <Styled.ConnectionTabPanel selectedClassName="is-selected">
                  <BBBScrollArea fadeColor={colorWhite}>
                    <ul>{this.renderConnections()}</ul>
                  </BBBScrollArea>
                </Styled.ConnectionTabPanel>
              )}
          </Styled.ConnectionTabs>
        </Styled.Container>
      </Styled.ConnectionStatusModal>
    );
  }
}

ConnectionStatusComponent.propTypes = propTypes;

export default injectIntl(ConnectionStatusComponent);
