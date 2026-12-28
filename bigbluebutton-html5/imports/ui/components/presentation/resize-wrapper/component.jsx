import React, { Component } from 'react';

const injectWbResizeEvent = (WrappedComponent) => class Resize extends Component {
  componentDidMount() {
    // Defer past commit/paint so mounting panels do not force synchronous style recalc.
    this.mountTimer = setTimeout(() => {
      this.mountTimer = null;
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('resize'));
    }, 0);
  }

  componentWillUnmount() {
    if (this.mountTimer) {
      clearTimeout(this.mountTimer);
      this.mountTimer = null;
    }
    setTimeout(() => {
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('resize'));
    }, 0);
  }

  render() {
    return (
      <WrappedComponent {...this.props} />
    );
  }
};

export default injectWbResizeEvent;
