import React from 'react';
import { defineMessages, MessageDescriptor, useIntl } from 'react-intl';
import { BBButton } from '@bigbluebutton/bbb-ui-components-react';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import WarningIcon from '@mui/icons-material/Warning';
import ErrorIcon from '@mui/icons-material/Error';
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
  if (verdict === 'bad') return intlMessages.summaryBad;
  if (verdict === 'good') return intlMessages.summaryGood;
  // UDP being blocked has its own way out, so it is told apart when it is all there is.
  return qualityVerdict(result) === 'good' && bandwidthVerdict(result) === 'good'
    ? intlMessages.summaryRestricted
    : intlMessages.summaryLimited;
};

interface CheckProps {
  verdict: Verdict;
  label: string;
  dataTest: string;
  children: React.ReactNode;
}

const Check: React.FC<CheckProps> = ({
  verdict, label, dataTest, children,
}) => {
  const intl = useIntl();
  const { icon: Icon, label: verdictLabel } = VERDICTS[verdict];

  return (
    <Styled.Check data-test={dataTest} data-verdict={verdict}>
      <Styled.VerdictIcon $verdict={verdict}>
        <Icon fontSize="small" titleAccess={intl.formatMessage(verdictLabel)} />
      </Styled.VerdictIcon>
      <div>
        <Styled.CheckLabel>{label}</Styled.CheckLabel>
        {children}
      </div>
    </Styled.Check>
  );
};

const NetworkTestChecks: React.FC<{ result: NetworkTestResult }> = ({ result }) => {
  const intl = useIntl();
  const { path, quality, bandwidthMbps } = result;
  const connection = pathVerdict(result);

  let connectionText: MessageDescriptor = intlMessages.connectionOpen;
  if (connection === 'limited') connectionText = intlMessages.connectionRestricted;
  if (path === 'blocked') connectionText = intlMessages.connectionBlocked;
  if (path === 'unknown') connectionText = intlMessages.connectionUnknown;
  const notMeasured = intl.formatMessage(intlMessages.notMeasured);

  let bandwidthText = notMeasured;
  if (bandwidthMbps !== null) {
    bandwidthText = bandwidthMbps >= BANDWIDTH_MAX_MBPS
      ? intl.formatMessage(intlMessages.bandwidthOver, { mbps: BANDWIDTH_MAX_MBPS })
      : intl.formatMessage(intlMessages.bandwidthValue, {
        mbps: intl.formatNumber(bandwidthMbps, { maximumFractionDigits: 1 }),
      });
  }

  return (
    <Styled.Checks>
      <Check
        verdict={connection}
        label={intl.formatMessage(intlMessages.connectionLabel)}
        dataTest="preFlightNetworkTestConnection"
      >
        {intl.formatMessage(connectionText)}
      </Check>
      {(path === 'udp' || path === 'tcp') && (
        <>
          <Check
            verdict={qualityVerdict(result)}
            label={intl.formatMessage(intlMessages.qualityLabel)}
            dataTest="preFlightNetworkTestQuality"
          >
            {quality ? intl.formatMessage(intlMessages.qualityValue, {
              rtt: Math.round(quality.rttMs),
              jitter: Math.round(quality.jitterMs),
              loss: intl.formatNumber(quality.lossPct, { maximumFractionDigits: 1 }),
            }) : notMeasured}
          </Check>
          <Check
            verdict={bandwidthVerdict(result)}
            label={intl.formatMessage(intlMessages.bandwidthLabel)}
            dataTest="preFlightNetworkTestBandwidth"
          >
            {bandwidthText}
          </Check>
        </>
      )}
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
      {state.status === 'done' && <NetworkTestChecks result={state.result} />}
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
