import React from 'react';
import { cssTransition } from 'react-toastify';
import Styled from './styles';
import { getSettingsSingletonInstance } from '/imports/ui/services/settings';
import { DURATIONS } from '/imports/ui/services/motion';

// styles.js animates these classes; the neighbours slide up as a leaving toast collapses.
const motionTransition = cssTransition({
  enter: 'bbb-toast-enter',
  exit: 'bbb-toast-exit',
  collapseDuration: DURATIONS.toastCollapse,
});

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
        <Styled.ToastifyGlobalStyle />
        <Styled.ToastifyContainer
          closeButton={(<Styled.CloseIcon data-test="closeToastBtn" iconName="close" animations={animations} />)}
          autoClose={5000}
          transition={motionTransition}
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
