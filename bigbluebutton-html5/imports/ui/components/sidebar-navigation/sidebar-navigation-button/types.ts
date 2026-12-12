import { ReactNode } from 'react';
import { PANELS } from '/imports/ui/components/layout/enums';
import { PluginIconType } from 'bigbluebutton-html-plugin-sdk';

export interface SidebarNavigationButtonProps {
  // one of PANELS, or the key of a plugin panel (GENERIC_CONTENT_SIDEKICK + id).
  // Same as string for the compiler; written this way to keep the autocomplete.
  panel?: typeof PANELS[keyof typeof PANELS] | (string & NonNullable<unknown>);
  isOpened?: boolean;
  iconName: PluginIconType;
  label: string;
  hasNotification?: boolean;
  hasPrivateNotification?: boolean;
  isDisabled?: boolean;
  isLocked?: boolean;
  accessKey?: string;
  dataTest?: string;
  id?: string;
  onClick?: () => void;
  onKeyDown?: (e: React.KeyboardEvent) => void;
  onToggle?: (isOpening: boolean) => void;
  children?: ReactNode;
  ariaDescribedBy?: string;
}

export interface ListItemProps {
  $active?: boolean;
  $hasNotification?: boolean;
  $hasPrivateNotification?: boolean;
  $disabled?: boolean;
  $locked?: boolean;
}
