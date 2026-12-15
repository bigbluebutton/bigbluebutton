import React from 'react';

export interface TriggerProps {
  label?: string;
  'aria-label'?: string;
  hideLabel?: boolean;
  icon?: string;
  'data-test'?: string;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
  disabled?: boolean;
  accessKey?: string;
  tooltip?: string;
  className?: string;
  setRef?: (element: HTMLButtonElement | null) => void;
}

declare const Trigger: React.ComponentType<TriggerProps>;
export default Trigger;
