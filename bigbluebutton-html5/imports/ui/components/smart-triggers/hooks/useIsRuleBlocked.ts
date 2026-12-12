import { useReactiveVar } from '@apollo/client';
import smartTriggersState from '../store';
import { getRuleState } from '../service';
import { RuleId } from '../types';

const useIsRuleBlocked = (ruleId: RuleId): boolean => {
  const state = useReactiveVar(smartTriggersState);
  return !!getRuleState(state, ruleId).blocked;
};

export default useIsRuleBlocked;
