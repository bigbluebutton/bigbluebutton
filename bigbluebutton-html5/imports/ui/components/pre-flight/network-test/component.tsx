import React from 'react';
import { defineMessages, MessageDescriptor, useIntl } from 'react-intl';
import { BBButton } from '@bigbluebutton/bbb-ui-components-react';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import WarningIcon from '@mui/icons-material/Warning';
import ErrorIcon from '@mui/icons-material/Error';
import PendingIcon from '@mui/icons-material/RadioButtonUnchecked';
import SkippedIcon from '@mui/icons-material/RemoveCircleOutline';
import CircularProgress from '@mui/material/CircularProgress';
import Styled from './styles';
import { usePreFlight } from '../context';
import { BANDWIDTH_MAX_MBPS } from './relay-loop';
import { NetworkTestStep } from './useNetworkTest';
import {
  bandwidthVerdict,
  NetworkTestResult,
  overallVerdict,
  pathVerdict,
  qualityVerdict,
  Verdict,
} from './verdict';

const intlMessages = defineMessages({
  runLabel: {
    id: 'app.preFlight.networkTest.runLabel',
    description: 'Label of the button that tests the network before joining',
  },
  runAgainLabel: {
    id: 'app.preFlight.networkTest.runAgainLabel',
    description: 'Label of the network test button once a test has finished',
  },
  runningLabel: {
    id: 'app.preFlight.networkTest.runningLabel',
    description: 'Label of the network test button while the test runs',
  },
  description: {
    id: 'app.preFlight.networkTest.description',
    description: 'What the network test does, beside its button',
  },
  stepDownloads: {
    id: 'app.preFlight.networkTest.step.downloads',
    description: 'Progress of the network test: waiting for the files the page still downloads',
  },
  stepConnection: {
    id: 'app.preFlight.networkTest.step.connection',
    description: 'Progress of the network test: reaching the server',
  },
  stepQuality: {
    id: 'app.preFlight.networkTest.step.quality',
    description: 'Progress of the network test: measuring delay and loss',
  },
  stepBandwidth: {
    id: 'app.preFlight.networkTest.step.bandwidth',
    description: 'Progress of the network test: measuring bandwidth',
  },
  unavailable: {
    id: 'app.preFlight.networkTest.unavailable',
    description: 'Shown when the server has no TURN server to test against',
  },
  failed: {
    id: 'app.preFlight.networkTest.failed',
    description: 'Shown when the network test itself could not run',
  },
  summaryGood: {
    id: 'app.preFlight.networkTest.summary.good',
    description: 'Outcome of the network test: nothing to report',
  },
  summaryRestricted: {
    id: 'app.preFlight.networkTest.summary.restricted',
    description: 'Outcome of the network test: UDP is blocked, the rest is fine',
  },
  summaryLimited: {
    id: 'app.preFlight.networkTest.summary.limited',
    description: 'Outcome of the network test: the connection is on the weak side',
  },
  summaryBad: {
    id: 'app.preFlight.networkTest.summary.bad',
    description: 'Outcome of the network test: the connection is too weak',
  },
  summaryBandwidthLimited: {
    id: 'app.preFlight.networkTest.summary.bandwidthLimited',
    description: 'Outcome of the network test: stable, with bandwidth for audio and a webcam but not for everything',
  },
  summaryBandwidthBad: {
    id: 'app.preFlight.networkTest.summary.bandwidthBad',
    description: 'Outcome of the network test: stable, with bandwidth for little more than audio',
  },
  summaryBlocked: {
    id: 'app.preFlight.networkTest.summary.blocked',
    description: 'Outcome of the network test: audio and video cannot reach the server',
  },
  connectionLabel: {
    id: 'app.preFlight.networkTest.connection.label',
    description: 'Name of the firewall check in the network test results',
  },
  connectionOpen: {
    id: 'app.preFlight.networkTest.connection.open',
    description: 'Firewall check: nothing is in the way',
  },
  connectionRestricted: {
    id: 'app.preFlight.networkTest.connection.restricted',
    description: 'Firewall check: UDP is blocked, a secure web connection is used instead',
  },
  connectionUnknown: {
    id: 'app.preFlight.networkTest.connection.unknown',
    description: 'Firewall check: the connection is too slow to tell whether one is in the way',
  },
  connectionBlocked: {
    id: 'app.preFlight.networkTest.connection.blocked',
    description: 'Firewall check: audio and video are blocked',
  },
  qualityLabel: {
    id: 'app.preFlight.networkTest.quality.label',
    description: 'Name of the stability check in the network test results',
  },
  qualityValue: {
    id: 'app.preFlight.networkTest.quality.value',
    description: 'Stability check: round trip, its variation and the packets lost',
  },
  bandwidthLabel: {
    id: 'app.preFlight.networkTest.bandwidth.label',
    description: 'Name of the bandwidth check in the network test results',
  },
  bandwidthValue: {
    id: 'app.preFlight.networkTest.bandwidth.value',
    description: 'Bandwidth check: the measured rate',
  },
  bandwidthOver: {
    id: 'app.preFlight.networkTest.bandwidth.over',
    description: 'Bandwidth check: the rate is above what the test tells apart',
  },
  notMeasured: {
    id: 'app.preFlight.networkTest.notMeasured',
    description: 'A check of the network test that got no measurement',
  },
  checking: {
    id: 'app.preFlight.networkTest.checking',
    description: 'The check of the network test that is underway',
  },
  waiting: {
    id: 'app.preFlight.networkTest.waiting',
    description: 'A check of the network test whose turn is yet to come',
  },
  skipped: {
    id: 'app.preFlight.networkTest.skipped',
    description: 'A check left out because the server could not be reached',
  },
  verdictGood: {
    id: 'app.preFlight.networkTest.verdict.good',
    description: 'Read out for the icon of a passed check',
  },
  verdictLimited: {
    id: 'app.preFlight.networkTest.verdict.limited',
    description: 'Read out for the icon of a check with a warning',
  },
  verdictBad: {
    id: 'app.preFlight.networkTest.verdict.bad',
    description: 'Read out for the icon of a failed check',
  },
});

const STEPS: Record<NetworkTestStep, MessageDescriptor> = {
  downloads: intlMessages.stepDownloads,
  connection: intlMessages.stepConnection,
  quality: intlMessages.stepQuality,
  bandwidth: intlMessages.stepBandwidth,
};

const VERDICTS: Record<Verdict, { icon: React.ElementType; label: MessageDescriptor }> = {
  good: { icon: CheckCircleIcon, label: intlMessages.verdictGood },
  limited: { icon: WarningIcon, label: intlMessages.verdictLimited },
  bad: { icon: ErrorIcon, label: intlMessages.verdictBad },
};

const getSummary = (result: NetworkTestResult): MessageDescriptor => {
  if (result.path === 'blocked') return intlMessages.summaryBlocked;
  const verdict = overallVerdict(result);
  if (verdict === 'good') return intlMessages.summaryGood;
  // On a stable connection, a low bandwidth only rules out some of the media:
  // tell the user what still works.
  if (qualityVerdict(result) === 'good' && result.bandwidthMbps !== null) {
    const bandwidth = bandwidthVerdict(result);
    if (bandwidth === 'bad') return intlMessages.summaryBandwidthBad;
    if (bandwidth === 'limited') return intlMessages.summaryBandwidthLimited;
    // UDP being blocked is all there is.
    return intlMessages.summaryRestricted;
  }
  return verdict === 'bad' ? intlMessages.summaryBad : intlMessages.summaryLimited;
};

type Progress = 'waiting' | 'checking' | 'skipped';

interface CheckProps {
  // The verdict once there is one, and how far the check is until then.
  state: Verdict | Progress;
  label: string;
  dataTest: string;
  children: React.ReactNode;
}

const Check: React.FC<CheckProps> = ({
  state, label, dataTest, children,
}) => {
  const intl = useIntl();
  let icon: React.ReactNode;
  // The text beside these three already says what they stand for.
  if (state === 'checking') icon = <CircularProgress size="1.25rem" aria-hidden />;
  else if (state === 'waiting') icon = <PendingIcon fontSize="small" />;
  else if (state === 'skipped') icon = <SkippedIcon fontSize="small" />;
  else {
    const { icon: Icon, label: verdictLabel } = VERDICTS[state];
    icon = <Icon fontSize="small" titleAccess={intl.formatMessage(verdictLabel)} />;
  }

  return (
    <Styled.Check data-test={dataTest} data-state={state}>
      <Styled.StateIcon $state={state}>{icon}</Styled.StateIcon>
      <div>
        <Styled.CheckLabel>{label}</Styled.CheckLabel>
        {children}
      </div>
    </Styled.Check>
  );
};

const STEP_ORDER: NetworkTestStep[] = ['downloads', 'connection', 'quality', 'bandwidth'];

const PROGRESS_TEXT: Record<Progress, MessageDescriptor> = {
  waiting: intlMessages.waiting,
  checking: intlMessages.checking,
  skipped: intlMessages.skipped,
};

interface NetworkTestChecksProps {
  // Null once the test has finished.
  step: NetworkTestStep | null;
  result: NetworkTestResult | null;
}

/**
 * Every check from the start, each filled in as it finishes: the user sees what
 * is tested, and what is left.
 */
const NetworkTestChecks: React.FC<NetworkTestChecksProps> = ({ step, result }) => {
  const intl = useIntl();

  const getProgress = (check: NetworkTestStep): Progress | null => {
    if (step) {
      const distance = STEP_ORDER.indexOf(check) - STEP_ORDER.indexOf(step);
      if (distance > 0) return 'waiting';
      if (distance === 0) return 'checking';
      return null;
    }
    const reached = result?.path === 'udp' || result?.path === 'tcp';
    return check !== 'connection' && !reached ? 'skipped' : null;
  };

  const getConnectionText = ({ path }: NetworkTestResult): string => {
    if (path === 'blocked') return intl.formatMessage(intlMessages.connectionBlocked);
    if (path === 'unknown') return intl.formatMessage(intlMessages.connectionUnknown);
    return intl.formatMessage(result && pathVerdict(result) === 'limited'
      ? intlMessages.connectionRestricted
      : intlMessages.connectionOpen);
  };

  const getQualityText = ({ quality }: NetworkTestResult): string => (quality
    ? intl.formatMessage(intlMessages.qualityValue, {
      rtt: Math.round(quality.rttMs),
      jitter: Math.round(quality.jitterMs),
      loss: intl.formatNumber(quality.lossPct, { maximumFractionDigits: 1 }),
    })
    : intl.formatMessage(intlMessages.notMeasured));

  const getBandwidthText = ({ bandwidthMbps }: NetworkTestResult): string => {
    if (bandwidthMbps === null) return intl.formatMessage(intlMessages.notMeasured);
    return bandwidthMbps >= BANDWIDTH_MAX_MBPS
      ? intl.formatMessage(intlMessages.bandwidthOver, { mbps: BANDWIDTH_MAX_MBPS })
      : intl.formatMessage(intlMessages.bandwidthValue, {
        mbps: intl.formatNumber(bandwidthMbps, { maximumFractionDigits: 1 }),
      });
  };

  const renderCheck = (
    check: NetworkTestStep,
    label: MessageDescriptor,
    dataTest: string,
    getVerdict: (value: NetworkTestResult) => Verdict,
    getText: (value: NetworkTestResult) => string,
  ) => {
    const progress = getProgress(check) ?? (result ? null : 'waiting');
    return (
      <Check
        state={progress ?? getVerdict(result as NetworkTestResult)}
        label={intl.formatMessage(label)}
        dataTest={dataTest}
      >
        {progress
          ? intl.formatMessage(PROGRESS_TEXT[progress])
          : getText(result as NetworkTestResult)}
      </Check>
    );
  };

  return (
    <Styled.Checks>
      {renderCheck('connection', intlMessages.connectionLabel, 'preFlightNetworkTestConnection', pathVerdict, getConnectionText)}
      {renderCheck('quality', intlMessages.qualityLabel, 'preFlightNetworkTestQuality', qualityVerdict, getQualityText)}
      {renderCheck('bandwidth', intlMessages.bandwidthLabel, 'preFlightNetworkTestBandwidth', bandwidthVerdict, getBandwidthText)}
    </Styled.Checks>
  );
};

/**
 * Tests the network against the server before the join. It informs and never
 * holds the join: a user on a poor network may still want in.
 */
const NetworkTest: React.FC = () => {
  const intl = useIntl();
  const { networkTest: { state, run } } = usePreFlight();
  const isRunning = state.status === 'running';

  let label: MessageDescriptor = intlMessages.runAgainLabel;
  if (state.status === 'idle') label = intlMessages.runLabel;
  if (isRunning) label = intlMessages.runningLabel;

  let message: MessageDescriptor = intlMessages.description;
  if (state.status === 'running') message = STEPS[state.step];
  if (state.status === 'unavailable') message = intlMessages.unavailable;
  if (state.status === 'failed') message = intlMessages.failed;
  if (state.status === 'done') message = getSummary(state.result);

  return (
    <Styled.NetworkTest data-test="preFlightNetworkTest" data-status={state.status}>
      <Styled.Message aria-live="polite" $strong={state.status === 'done'} data-test="preFlightNetworkTestMessage">
        {intl.formatMessage(message)}
      </Styled.Message>
      {(state.status === 'running' || state.status === 'done') && (
        <NetworkTestChecks
          step={state.status === 'running' ? state.step : null}
          result={state.result}
        />
      )}
      <BBButton
        variant="secondary"
        disabled={isRunning}
        label={intl.formatMessage(label)}
        onClick={run}
        dataTest="preFlightNetworkTestButton"
      />
    </Styled.NetworkTest>
  );
};

export default NetworkTest;
