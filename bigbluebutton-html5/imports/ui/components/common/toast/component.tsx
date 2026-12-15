import React from 'react';
import { PluginIconType } from 'bigbluebutton-html-plugin-sdk';
import Icon from '/imports/ui/components/common/icon/component';
import { PluginButtonIcon } from '/imports/ui/components/plugins/plugin-icon/styles';
import Styled from './styles';

export type ToastType = 'default' | 'info' | 'success' | 'warning' | 'error';

// An icon name, a plugin icon, or false for no icon. Empty values fall back to the icon of the type.
export type ToastIcon = PluginIconType | false | null;

interface ToastProps {
  icon?: ToastIcon;
  type: ToastType;
  message: React.ReactNode;
  content?: React.ReactNode;
  small?: boolean;
  showSeparator?: boolean;
}

const defaultIcons: Record<ToastType, string> = {
  info: 'help',
  success: 'checkmark',
  warning: 'warning',
  error: 'close',
  default: 'about',
};

const renderIcon = (icon: ToastIcon | undefined, type: ToastType) => {
  if (icon && typeof icon === 'object' && 'svgContent' in icon) {
    return (
      <Styled.ToastCustomIcon>
        <PluginButtonIcon>{icon.svgContent as React.ReactNode}</PluginButtonIcon>
      </Styled.ToastCustomIcon>
    );
  }

  let iconName = icon;
  if (icon && typeof icon === 'object' && 'iconName' in icon) iconName = icon.iconName;

  return <Icon iconName={iconName || defaultIcons[type]} />;
};

const Toast: React.FC<ToastProps> = ({
  icon = null,
  type,
  message,
  content,
  small,
  showSeparator = true,
}) => (
  <Styled.ToastContainer
    small={small}
    data-test="toastContainer"
  >
    <Styled.Toast type={type}>
      {icon !== false && (
        <Styled.ToastIcon className="toastIcon" small={small}>
          {renderIcon(icon, type)}
        </Styled.ToastIcon>
      )}
      <Styled.ToastMessage data-test="toastSmallMsg">
        <span>{message}</span>
      </Styled.ToastMessage>
    </Styled.Toast>
    {content
      ? (
        <Styled.BackgroundColorInherit>
          {showSeparator && <Styled.Separator visible={showSeparator} />}
          <Styled.BackgroundColorInherit>
            {content}
          </Styled.BackgroundColorInherit>
        </Styled.BackgroundColorInherit>
      ) : null}
  </Styled.ToastContainer>
);

export default Toast;
