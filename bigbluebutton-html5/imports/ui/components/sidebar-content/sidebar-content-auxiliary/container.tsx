import React from 'react';
import SidebarContentAuxiliary from './component';
import { layoutSelectInput, layoutSelectOutput, layoutDispatch } from '/imports/ui/components/layout/context';
import { Input, Output } from '/imports/ui/components/layout/layoutTypes';

const SidebarContentAuxiliaryContainer = () => {
  const isOpen = layoutSelectInput((i: Input) => i.sidebarContentAuxiliary.isOpen);
  const sidebarContentPanel = layoutSelectInput(
    (i: Input) => i.sidebarContentAuxiliary.sidebarContentPanel,
  );
  const sidebarContentAuxiliaryOutput = layoutSelectOutput(
    (i: Output) => (i.sidebarContentAuxiliary.display === false ? null : i.sidebarContentAuxiliary),
  );
  const layoutContextDispatch = layoutDispatch();

  if (!isOpen || !sidebarContentAuxiliaryOutput) return null;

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
  } = sidebarContentAuxiliaryOutput;

  return (
    <SidebarContentAuxiliary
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
      isSharedNotesPinned={false}
    />
  );
};

export default React.memo(SidebarContentAuxiliaryContainer);
