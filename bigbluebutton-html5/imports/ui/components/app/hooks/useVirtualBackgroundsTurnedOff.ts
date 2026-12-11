import { useEffect, useRef } from 'react';
import { useIsVirtualBackgroundsEnabled } from '/imports/ui/services/features';
import VideoPreviewService from '/imports/ui/components/video-preview/service';
import { EFFECT_TYPES, removeSessionVirtualBackgroundInfo } from '/imports/ui/services/virtual-background/service';

// A moderator can turn virtual backgrounds off during the session (meeting.roomConfig).
// The user's own cameras then drop theirs. Both camera bridges follow the stream's
// swap back to the original camera, and the stored choice is not reapplied.
const useVirtualBackgroundsTurnedOff = () => {
  const isVirtualBackgroundsEnabled = useIsVirtualBackgroundsEnabled();
  const wasEnabled = useRef(isVirtualBackgroundsEnabled);

  useEffect(() => {
    if (wasEnabled.current && !isVirtualBackgroundsEnabled) {
      VideoPreviewService.getStoredStreams().forEach(([deviceId, stream]) => {
        if (stream.virtualBgType !== EFFECT_TYPES.NONE_TYPE) stream.stopVirtualBackground();
        removeSessionVirtualBackgroundInfo(deviceId);
      });
      const webcamDeviceId = VideoPreviewService.webcamDeviceId();
      if (webcamDeviceId) removeSessionVirtualBackgroundInfo(webcamDeviceId);
    }
    wasEnabled.current = isVirtualBackgroundsEnabled;
  }, [isVirtualBackgroundsEnabled]);
};

export default useVirtualBackgroundsTurnedOff;
