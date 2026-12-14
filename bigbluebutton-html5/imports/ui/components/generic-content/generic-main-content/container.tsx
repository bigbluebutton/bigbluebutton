import React, {
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from 'react';
import * as PluginSdk from 'bigbluebutton-html-plugin-sdk';

import {
  layoutDispatch,
  layoutSelectInput,
} from '/imports/ui/components/layout/context';
import {
  DispatcherFunction,
  Input,
} from '/imports/ui/components/layout/layoutTypes';
import { useMediaBoxCollapse } from '/imports/ui/components/layout/shell/context';
import { PluginsContext } from '/imports/ui/components/components-data/plugin-context/context';
import { GenericContentType } from 'bigbluebutton-html-plugin-sdk/dist/cjs/extensible-areas/generic-content-item/enums';
import GenericMainContent from './component';
import { ACTIONS, PRESENTATION_AREA } from '/imports/ui/components/layout/enums';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import useEjectPresentationAreaContent from '/imports/ui/core/hooks/useEjectPresentationAreaContent';
import { GenericContentMainAreaContainerProps } from '../types';
import { addsNewContent, startContentRestore } from './restored-content';
import { User } from '/imports/ui/Types/user';

const EMPTY_GENERIC_CONTENT_ITEMS: PluginSdk.GenericContentMainArea[] = [];

const projectCurrentUserForGenericMainContent = (u: Partial<User>) => ({
  presenter: u.presenter,
});

interface GenericContentMainAreaActiveProps {
  genericMainContentId: string;
  renderFunctionComponents: PluginSdk.GenericContentMainArea[];
}

// The layout reads live here, so that a camera dock resize or a collapse re-renders only
// the shown content, not the container that tracks the plugins' items.
const GenericContentMainAreaActiveComponent: React.FC<GenericContentMainAreaActiveProps> = ({
  genericMainContentId,
  renderFunctionComponents,
}) => {
  const mediaBoxCollapse = useMediaBoxCollapse();
  const isCameraDockResizingLocally = layoutSelectInput(
    (i: Input) => Boolean(i.cameraDock.isResizing && i.cameraDock.isLocalChange),
  );

  return (
    <GenericMainContent
      genericContentId={genericMainContentId}
      renderFunctionComponents={renderFunctionComponents}
      isResizing={isCameraDockResizingLocally}
      isLocalChange={isCameraDockResizingLocally}
      isMinimized={mediaBoxCollapse === 'zero'}
    />
  );
};

const GenericContentMainAreaActive = memo(GenericContentMainAreaActiveComponent);

const GenericContentMainAreaContainer: React.FC<GenericContentMainAreaContainerProps> = (
  props: GenericContentMainAreaContainerProps,
) => {
  const { genericMainContentId } = props;

  const {
    pluginsExtensibleAreasAggregatedState,
  } = useContext(PluginsContext);
  const layoutContextDispatch: DispatcherFunction = layoutDispatch();
  const { data: currentUser } = useCurrentUser(projectCurrentUserForGenericMainContent);
  const ejectPresentationAreaContent = useEjectPresentationAreaContent();
  const previousMainAreaIds = useRef<string[]>([]);
  const genericContainerContentExtensibleArea = useMemo(() => (
    pluginsExtensibleAreasAggregatedState.genericContentItems
      ? pluginsExtensibleAreasAggregatedState.genericContentItems
        .filter((g) => g.type === GenericContentType.MAIN_AREA) as PluginSdk.GenericContentMainArea[]
      : EMPTY_GENERIC_CONTENT_ITEMS
  ), [pluginsExtensibleAreasAggregatedState.genericContentItems]);

  const mainAreaIds = genericContainerContentExtensibleArea.map((g) => g.id);
  const mainAreaIdsKey = mainAreaIds.join(',');

  // Before the effect below, so it knows from the first items what is restored
  useEffect(startContentRestore, []);

  useEffect(() => {
    const previousIds = previousMainAreaIds.current;
    previousMainAreaIds.current = mainAreaIds;
    const added = mainAreaIds.filter((id) => !previousIds.includes(id));
    const removed = previousIds.filter((id) => !mainAreaIds.includes(id));
    if (added.length === 0 && removed.length === 0) return;

    // Items without a stable id get a new one on every render of the plugin:
    // an item swapped for another takes its place in the pile instead of
    // jumping on top of the content shown over it
    const replaced = Math.min(added.length, removed.length);
    removed.slice(replaced).forEach((id) => {
      layoutContextDispatch({
        type: ACTIONS.SET_PILE_CONTENT_FOR_PRESENTATION_AREA,
        value: {
          content: PRESENTATION_AREA.GENERIC_CONTENT,
          open: false,
          genericContentId: id,
        },
      });
    });
    added.forEach((id, index) => {
      layoutContextDispatch({
        type: ACTIONS.SET_PILE_CONTENT_FOR_PRESENTATION_AREA,
        value: {
          content: PRESENTATION_AREA.GENERIC_CONTENT,
          open: true,
          genericContentId: id,
          replacesGenericContentId: index < replaced ? removed[index] : undefined,
        },
      });
    });

    // Only more items than before is new content, which ejects core content
    // like core features do among themselves
    if (addsNewContent(previousIds.length, mainAreaIds.length) && currentUser?.presenter) {
      ejectPresentationAreaContent('pluginContent');
    }
  }, [mainAreaIdsKey]);

  if (!genericMainContentId || genericContainerContentExtensibleArea.length === 0) return null;

  return (
    <GenericContentMainAreaActive
      genericMainContentId={genericMainContentId}
      renderFunctionComponents={genericContainerContentExtensibleArea}
    />
  );
};

export default memo(GenericContentMainAreaContainer);
