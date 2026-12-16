import logger from '/imports/startup/client/logger';
import { App, SmartTriggers } from '/imports/ui/Types/meetingClientSettings';
import smartTriggersState from './store';
import {
  CooldownPolicy,
  Hint,
  RuleId,
  RuleState,
  SmartTriggersState,
  TalkingWhileMutedConditions,
} from './types';

const EMPTY_RULE_STATE: RuleState = {
  active: null, cooldown: null, suppressedUntil: 0, blocked: null,
};

// settings.yml no longer has mutedAlert and audioCaptions.microphoneAlert: when
// present, they are overrides written before smart triggers, so they win.
const getTalkingWhileMutedSettings = (
  { smartTriggers: { talkingWhileMuted }, mutedAlert }: App,
): SmartTriggers['talkingWhileMuted'] => {
  if (!mutedAlert) return talkingWhileMuted;

  return {
    enabled: mutedAlert.enabled ?? talkingWhileMuted.enabled,
    speechThresholdDb: mutedAlert.threshold ?? talkingWhileMuted.speechThresholdDb,
    hideAfterMs: mutedAlert.duration ?? talkingWhileMuted.hideAfterMs,
  };
};

const getSpeechNotTranscribedSettings = (
  { smartTriggers: { speechNotTranscribed }, audioCaptions }: App,
): SmartTriggers['speechNotTranscribed'] => {
  const microphoneAlert = audioCaptions?.microphoneAlert;
  if (!microphoneAlert) return speechNotTranscribed;

  const { speakingThreshold } = microphoneAlert;
  return {
    enabled: microphoneAlert.enabled ?? speechNotTranscribed.enabled,
    speechThresholdDb: microphoneAlert.threshold ?? speechNotTranscribed.speechThresholdDb,
    afterSpeakingSeconds: speakingThreshold != null
      ? speakingThreshold / 1000
      : speechNotTranscribed.afterSpeakingSeconds,
    hideAfterMs: microphoneAlert.duration ?? speechNotTranscribed.hideAfterMs,
    helpLink: microphoneAlert.helpLink ?? speechNotTranscribed.helpLink,
  };
};

export const getSmartTriggersSettings = (): SmartTriggers => {
  const { app } = window.meetingClientSettings.public;
  if (!app.smartTriggers) return app.smartTriggers;

  return {
    ...app.smartTriggers,
    talkingWhileMuted: getTalkingWhileMutedSettings(app),
    speechNotTranscribed: getSpeechNotTranscribedSettings(app),
  };
};

export const warnAboutDeprecatedSettings = () => {
  const { mutedAlert, audioCaptions } = window.meetingClientSettings.public.app;
  const warn = (deprecated: string, replacement: string) => logger.warn({
    logCode: 'smart_triggers_deprecated_setting',
    extraInfo: { deprecated, replacement },
  }, `Client setting ${deprecated} is deprecated, use ${replacement} instead`);

  if (mutedAlert) {
    warn('public.app.mutedAlert', 'public.app.smartTriggers.talkingWhileMuted');
  }
  if (audioCaptions?.microphoneAlert) {
    warn('public.app.audioCaptions.microphoneAlert', 'public.app.smartTriggers.speechNotTranscribed');
  }
};

export const isRuleEnabled = (ruleId: RuleId): boolean => {
  const settings = getSmartTriggersSettings();
  return !!settings?.enabled && !!settings[ruleId]?.enabled;
};

// Shared by the rule and the mute button the alert is anchored to, so the
// microphone is only sampled while the alert has somewhere to show.
export const talkingWhileMutedApplies = ({
  isConnected,
  isListenOnly,
  isMuted,
  isMicLocked,
  hasInputStream,
}: TalkingWhileMutedConditions): boolean => (
  isConnected && !isListenOnly && isMuted && !isMicLocked && hasInputStream
);

export const getRuleState = (
  state: SmartTriggersState,
  ruleId: RuleId,
): RuleState => state.rules[ruleId] ?? EMPTY_RULE_STATE;

export const canShow = (state: SmartTriggersState, ruleId: RuleId, now: number): boolean => {
  const rule = getRuleState(state, ruleId);
  return !rule.blocked && now >= rule.suppressedUntil;
};

const setRuleState = (ruleId: RuleId, patch: Partial<RuleState>) => {
  const state = smartTriggersState();
  smartTriggersState({
    rules: {
      ...state.rules,
      [ruleId]: { ...getRuleState(state, ruleId), ...patch },
    },
  });
};

export const showHint = (hint: Hint, cooldown: CooldownPolicy, now = Date.now()): boolean => {
  const state = smartTriggersState();
  if (!canShow(state, hint.ruleId, now)) return false;

  const rule = getRuleState(state, hint.ruleId);
  const isNewHint = !rule.active;
  const startsTimeCooldown = isNewHint && cooldown.kind === 'time';

  setRuleState(hint.ruleId, {
    active: hint,
    cooldown,
    suppressedUntil: startsTimeCooldown ? now + cooldown.ms : rule.suppressedUntil,
  });
  return true;
};

export const clearHint = (ruleId: RuleId): Hint | null => {
  const { active } = getRuleState(smartTriggersState(), ruleId);
  if (active) setRuleState(ruleId, { active: null });
  return active;
};

export const dismissHint = (ruleId: RuleId, now = Date.now()): Hint | null => {
  const { active, cooldown } = getRuleState(smartTriggersState(), ruleId);
  if (!active || !cooldown) return null;

  if (cooldown.kind === 'time') {
    setRuleState(ruleId, { active: null, suppressedUntil: now + cooldown.ms });
  } else {
    setRuleState(ruleId, { active: null, blocked: cooldown.kind });
  }
  return active;
};

export const resetRule = (ruleId: RuleId) => {
  if (getRuleState(smartTriggersState(), ruleId).blocked === 'untilReset') {
    setRuleState(ruleId, { blocked: null });
  }
};
