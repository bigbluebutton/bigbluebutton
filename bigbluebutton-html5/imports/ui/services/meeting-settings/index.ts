import { makeVar } from '@apollo/client';
import { getSubscriptionHash, SubscriptionEventDetail } from '/imports/ui/core/singletons/subscriptionStore';
import { makePatchedQuery } from '/imports/ui/core/hooks/createUseSubscription';
import MEETING_SUBSCRIPTION from '/imports/ui/core/graphql/queries/meetingSubscription';
import MeetingStaticDataStore from '/imports/ui/core/singletons/meetingStaticData';

const voiceConf = makeVar<string | undefined>(undefined);
const patchedSub = makePatchedQuery(MEETING_SUBSCRIPTION);
const subHash = getSubscriptionHash(patchedSub, {});

window.addEventListener('graphqlSubscription', (e) => {
  const { subscriptionHash, response } = (e as CustomEvent<SubscriptionEventDetail>).detail;
  if (!response) return;
  if (subscriptionHash === subHash) {
    const data = MeetingStaticDataStore.getMeetingData();
    if (data) {
      voiceConf(data.voiceSettings.voiceConf);
    }
  }
});

export function getVoiceConf() {
  return voiceConf();
}

export default {
  getVoiceConf,
};
