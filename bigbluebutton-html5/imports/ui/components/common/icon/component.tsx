import React, { memo } from 'react';
import cx from 'classnames';
import { omit } from 'radash';
import Styled from './styles';

interface IconProps extends React.HTMLAttributes<HTMLElement> {
  iconName?: string | null;
  prependIconName?: string;
  rotate?: boolean;
  className?: string;
  color?: string;
  // received from wrappers and not meant for the element
  closeToast?: unknown;
  animations?: unknown;
  loading?: unknown;
}

const Icon: React.FC<IconProps> = ({
  className = '',
  prependIconName = 'icon-bbb-',
  iconName,
  rotate = false,
  color = undefined,
  ...props
}) => (
  <Styled.Icon
    aria-hidden="true"
    color={color}
    className={cx(className, iconName ? [prependIconName, iconName].join('') : '')}
    // ToastContainer from react-toastify passes a useless closeToast prop here
    // eslint-disable-next-line react/jsx-props-no-spreading
    {...omit(props, ['closeToast', 'animations', 'loading'])}
    $rotate={rotate}
  />
);

export default memo(Icon);
