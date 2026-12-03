import React from 'react';
import SidebarContent from './component';
import { layoutSelectInput, layoutSelectOutput, layoutDispatch } from '../layout/context';
import { Input, Output } from '/imports/ui/components/layout/layoutTypes';
import { SidebarContentContanerProps } from './types';

const SidebarContentContainer = ({ isSharedNotesPinned }: SidebarContentContanerProps) => {
  const sidebarContentPanel = layoutSelectInput(
    (i: Input) => i.sidebarContent.sidebarContentPanel,
  );
  const sidebarContentOutput = layoutSelectOutput(
    (i: Output) => (i.sidebarContent.display === false ? null : i.sidebarContent),
  );
  const layoutContextDispatch = layoutDispatch();

  if (!sidebarContentOutput) return null;

  const {
    top,
    left,
    right,
    zIndex,
    minWidth,
    width,
    maxWidth,
    minHeight,
    height,
    maxHeight,
    isResizable,
    resizableEdge,
  } = sidebarContentOutput;

  return (
    <SidebarContent
      top={top}
      left={left}
      right={right}
      zIndex={zIndex}
      minWidth={minWidth}
      width={width}
      maxWidth={maxWidth}
      minHeight={minHeight}
      height={height}
      maxHeight={maxHeight}
      isResizable={isResizable}
      resizableEdge={resizableEdge}
      contextDispatch={layoutContextDispatch}
      sidebarContentPanel={sidebarContentPanel}
      isSharedNotesPinned={isSharedNotesPinned}
    />
  );
};

export default React.memo(SidebarContentContainer);
