import React from 'react';
import SidebarContent from './component';
import { layoutSelectInput, layoutDispatch } from '../layout/context';
import { Input } from '/imports/ui/components/layout/layoutTypes';
import { SidebarContentContanerProps } from './types';

const SidebarContentContainer = ({ isSharedNotesPinned }: SidebarContentContanerProps) => {
  const isOpen = layoutSelectInput((i: Input) => i.sidebarContent.isOpen);
  const sidebarContentPanel = layoutSelectInput(
    (i: Input) => i.sidebarContent.sidebarContentPanel,
  );
  const layoutContextDispatch = layoutDispatch();

  if (!isOpen) return null;

  return (
    <SidebarContent
      contextDispatch={layoutContextDispatch}
      sidebarContentPanel={sidebarContentPanel}
      isSharedNotesPinned={isSharedNotesPinned}
    />
  );
};

export default React.memo(SidebarContentContainer);
