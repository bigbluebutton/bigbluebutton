import React from 'react';
import SidebarContentAuxiliary from './component';
import { layoutSelectInput, layoutDispatch } from '/imports/ui/components/layout/context';
import { Input } from '/imports/ui/components/layout/layoutTypes';

const SidebarContentAuxiliaryContainer = () => {
  const isOpen = layoutSelectInput((i: Input) => i.sidebarContentAuxiliary.isOpen);
  const sidebarContentPanel = layoutSelectInput(
    (i: Input) => i.sidebarContentAuxiliary.sidebarContentPanel,
  );
  const layoutContextDispatch = layoutDispatch();

  if (!isOpen) return null;

  return (
    <SidebarContentAuxiliary
      contextDispatch={layoutContextDispatch}
      sidebarContentPanel={sidebarContentPanel}
      isSharedNotesPinned={false}
    />
  );
};

export default React.memo(SidebarContentAuxiliaryContainer);
