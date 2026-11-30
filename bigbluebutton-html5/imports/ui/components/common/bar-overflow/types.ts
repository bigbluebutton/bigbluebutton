import { PluginIconType } from 'bigbluebutton-html-plugin-sdk';
import {
  MenuOptionItemType,
  MenuSeparatorItemType,
  MenuTextItemType,
} from '/imports/ui/components/common/menu/menuTypes';

export type OverflowMenuOptionEntry = MenuOptionItemType & {
  icon?: PluginIconType | string;
  // Never promoted to a direct button when it is the only entry (e.g. leaving the meeting).
  keepInMenu?: boolean;
};

export type OverflowMenuEntry = OverflowMenuOptionEntry
  | MenuSeparatorItemType
  | MenuTextItemType;
