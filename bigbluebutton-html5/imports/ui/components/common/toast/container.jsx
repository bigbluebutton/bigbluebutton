import React from 'react';
import Styled from './styles';
import { getSettingsSingletonInstance } from '/imports/ui/services/settings';
import { layoutSelectOutput } from '/imports/ui/components/layout/context';
import { CAMERADOCK_POSITION } from '/imports/ui/components/layout/enums';

// Space kept between the camera dock and the toasts below it
const CAMERA_DOCK_GAP = 8;

// Toasts sit at the top center; when the camera dock is at the top, they go
// below it so they don't cover the camera tiles' controls (WCAG 2.4.11).
const ToastPlacement = () => {
  const cameraDock = layoutSelectOutput((i) => i.cameraDock);
  const belowCameraDock = cameraDock.display
    && cameraDock.position === CAMERADOCK_POSITION.CONTENT_TOP;
  const top = belowCameraDock
    ? `${Math.round(cameraDock.top + cameraDock.height + CAMERA_DOCK_GAP)}px`
    : null;

  return <Styled.ToastifyGlobalStyle $top={top} />;
};

class ToastContainer extends React.Component {
  // we never want this component to update since will break Toastify
  shouldComponentUpdate() {
    return false;
  }

  render() {
    const Settings = getSettingsSingletonInstance();
    const { animations } = Settings.application;

    return (
      <>
        <ToastPlacement />
        <Styled.ToastifyContainer
          closeButton={(<Styled.CloseIcon data-test="closeToastBtn" iconName="close" animations={animations} />)}
          position="top-center"
          autoClose={5000}
          toastClassName="toastClass"
          bodyClassName="toastBodyClass"
          progressClassName="toastProgressClass"
          newestOnTop={false}
          hideProgressBar={false}
          closeOnClick
          pauseOnHover
          icon={false}
          theme="colored"
        />
      </>
    );
  }
}

export default ToastContainer;
