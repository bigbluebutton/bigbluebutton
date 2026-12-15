import React, { Component } from 'react';
import PropTypes from 'prop-types';
import cx from 'classnames';
import { ESCAPE } from '/imports/utils/keys';
import { getSettingsSingletonInstance } from '/imports/ui/services/settings';
import Tippy, { roundArrow } from 'tippy.js';
import 'tippy.js/dist/svg-arrow.css';
import 'tippy.js/animations/shift-away.css';
import './bbbtip.css';
import BaseButton from '/imports/ui/components/common/button/base/component';
import ButtonEmoji from '/imports/ui/components/common/button/button-emoji/ButtonEmoji';
import { uniqueId } from '/imports/utils/string-utils';

const ANIMATION_DURATION = 350;
const ANIMATION_DELAY = [150, 50];
const DEFAULT_ANIMATION = 'shift-away';
const ANIMATION_NONE = 'none';
const TIP_OFFSET = [0, 10];

// Every tooltip updates on its parent's renders; the animation setting only
// changes when the user edits it, so the document-wide re-sync runs once per change.
let syncedAnimations;

const propTypes = {
  title: PropTypes.string,
  position: PropTypes.oneOf(['right', 'left', 'bottom', 'top']),
  children: PropTypes.element.isRequired,
  className: PropTypes.string,
  trigger: PropTypes.string,
};

const defaultProps = {
  position: 'bottom',
  className: null,
  title: '',
  trigger: 'mouseenter focus',
};

class Tooltip extends Component {
  static buttonComponentHasButtonEmoji(_component) {
    return (
      _component
      && (_component.type === BaseButton)
      && (_component.props)
      && (_component.props.children)
      && (typeof _component.props.children.find === 'function')
      && (!!_component.props.children.find((_child) => (
        _child && _child.type === ButtonEmoji
      )))
    );
  }

  constructor(props) {
    super(props);

    this.tippySelectorId = uniqueId('tippy-');
    this.onShow = this.onShow.bind(this);
    this.onHide = this.onHide.bind(this);
    this.handleEscapeHide = this.handleEscapeHide.bind(this);
  }

  componentDidMount() {
    this.unmounted = false;
    // Defer Tippy setup past commit so mounting panels avoid sync DOM queries/layout reads.
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = null;
      this.initTooltip();
    });
  }

  componentDidUpdate(prevProps) {
    const Settings = getSettingsSingletonInstance();
    const { animations } = Settings.application;
    const { title } = this.props;

    const elem = document.getElementById(this.tippySelectorId);
    const ownTippy = elem && elem._tippy;
    if (ownTippy && title !== prevProps.title) {
      ownTippy.setProps({ content: title, appendTo: document.body });
    } else if (ownTippy && ownTippy.state.isShown && ownTippy.popperInstance) {
      // The parent may have moved the element (e.g. a reordered list) without
      // changing the title; a shown tooltip has to follow it.
      ownTippy.popperInstance.update();
    }

    if (animations === syncedAnimations) return;
    syncedAnimations = animations;

    const elements = document.querySelectorAll('[id^="tippy-"]');

    Array.from(elements).filter((e) => {
      const instance = e._tippy;

      if (!instance) return false;

      const animation = animations ? DEFAULT_ANIMATION : ANIMATION_NONE;

      if (animation === instance.props.animation) return false;

      return true;
    }).forEach((e) => {
      const instance = e._tippy;
      const newProps = {
        animation: animations
          ? DEFAULT_ANIMATION : ANIMATION_NONE,
        duration: animations ? ANIMATION_DURATION : 0,
      };
      if (!e.getAttribute("delay")) {
        newProps["delay"] = animations ? ANIMATION_DELAY : [ANIMATION_DELAY[0], 0];
      }
      instance.setProps(newProps);
    });
  }

  componentWillUnmount() {
    this.unmounted = true;
    if (this.rafId) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    setTimeout(() => {
      const tooltip = this.tooltip?.[0];
      if (tooltip) tooltip.hide();
    }, 150);
  }

  initTooltip() {
    if (this.unmounted || this.tooltip) return;

    const {
      position,
      title,
      delay,
      placement,
      trigger,
    } = this.props;

    const Settings = getSettingsSingletonInstance();
    const { animations } = Settings.application;

    const overridePlacement = placement || position;
    let overrideDelay;
    if (animations) {
      overrideDelay = delay ? [delay, ANIMATION_DELAY[1]] : ANIMATION_DELAY;
    } else {
      overrideDelay = delay ? [delay, 0] : [ANIMATION_DELAY[0], 0];
    }

    const options = {
      aria: null,
      allowHTML: false,
      animation: animations ? DEFAULT_ANIMATION : ANIMATION_NONE,
      appendTo: document.body,
      arrow: roundArrow,
      popperOptions: {
        modifiers: [
          {
            name: 'preventOverflow',
            options: {
              altAxis: true,
              boundary: document.documentElement,
            },
          },
        ],
      },
      content: title,
      delay: overrideDelay,
      duration: animations ? ANIMATION_DURATION : 0,
      interactive: false,
      interactiveBorder: 10,
      onShow: this.onShow,
      onHide: this.onHide,
      offset: TIP_OFFSET,
      placement: overridePlacement,
      touch: ['hold', 1000],
      trigger,
      theme: 'bbbtip',
      maxWidth: 300,
    };
    this.tooltip = Tippy(`#${this.tippySelectorId}`, options);
  }

  onShow() {
    const { title } = this.props;
    if (!title) return false;

    document.addEventListener('keyup', this.handleEscapeHide);
    return true;
  }

  onHide() {
    document.removeEventListener('keyup', this.handleEscapeHide);
  }

  handleEscapeHide(e) {
    if (this.tooltip
      && e.key === ESCAPE
      && this.tooltip.tooltips
      && this.tooltip.tooltips[0]) {
      this.tooltip.tooltips[0].hide();
    }
  }

  render() {
    const {
      children,
      className,
      title,
      trigger,
      ...restProps
    } = this.props;

    let WrappedComponent;
    let WrappedComponentBound;

    if (Tooltip.buttonComponentHasButtonEmoji(children)) {
      const { children: grandChildren } = children.props;

      let otherChildren;

      [WrappedComponent, ...otherChildren] = grandChildren;

      WrappedComponentBound = React.cloneElement(WrappedComponent, {
        id: this.tippySelectorId,
        className: cx(WrappedComponent.props.className, className),
        key: this.tippySelectorId,
      });

      const ParentComponent = React.Children.only(children);
      const updatedChildren = [WrappedComponentBound, ...otherChildren];

      return React.cloneElement(ParentComponent, null,
        updatedChildren);
    }

    WrappedComponent = React.Children.only(children);

    WrappedComponentBound = React.cloneElement(WrappedComponent, {
      ...restProps,
      id: this.tippySelectorId,
      className: cx(children.props.className, className),
    });

    return WrappedComponentBound;
  }
}

export default Tooltip;

Tooltip.defaultProps = defaultProps;
Tooltip.propTypes = propTypes;
