import React, { Component } from 'react';
import PropTypes from 'prop-types';
import cx from 'classnames';
import { ESCAPE } from '/imports/utils/keys';
import { getSettingsSingletonInstance } from '/imports/ui/services/settings';
import Tippy, { hideAll, roundArrow } from 'tippy.js';
import 'tippy.js/dist/svg-arrow.css';
import 'tippy.js/animations/shift-away.css';
import './bbbtip.css';
import BaseButton from '/imports/ui/components/common/button/base/component';
import ButtonEmoji from '/imports/ui/components/common/button/button-emoji/ButtonEmoji';
import { uniqueId } from '/imports/utils/string-utils';
import { formatShortcut, getAriaKeyShortcuts } from '/imports/ui/core/hooks/useShortcutTooltip';

const ANIMATION_DURATION = 350;
const ANIMATION_DELAY = [150, 50];
const DEFAULT_ANIMATION = 'shift-away';
const ANIMATION_NONE = 'none';
const TIP_OFFSET = [0, 10];
// Prefix of the ids given to the wrapped elements. It must differ from tippy's
// own "tippy-<n>" popper ids, otherwise the two sequences collide and
// aria-describedby points to another control.
const TRIGGER_ID_PREFIX = 'tooltip-trigger-';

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

  static keyShortcutsProps(component) {
    const { accessKey, 'aria-keyshortcuts': ariaKeyShortcuts } = component.props;
    if (ariaKeyShortcuts || !accessKey) return {};
    return { 'aria-keyshortcuts': getAriaKeyShortcuts(accessKey) };
  }

  // tippy only links its popup through aria-describedby when it shows or
  // hides, and not at all when aria.content is null: after a policy change it
  // would keep pointing to the popup. Only the popup's own id is touched.
  static syncDescribedBy(instance) {
    const {
      reference, popper, props, state,
    } = instance;
    const ids = (reference.getAttribute('aria-describedby') || '')
      .split(/\s+/)
      .filter((id) => id && id !== popper.id);
    if (props.aria.content === 'describedby' && state.isVisible) ids.push(popper.id);

    if (ids.length) {
      reference.setAttribute('aria-describedby', ids.join(' '));
    } else {
      reference.removeAttribute('aria-describedby');
    }
  }

  constructor(props) {
    super(props);

    this.tippySelectorId = uniqueId(TRIGGER_ID_PREFIX);
    this.onShow = this.onShow.bind(this);
    this.onHide = this.onHide.bind(this);
    this.handleEscapeHide = this.handleEscapeHide.bind(this);
  }

  componentDidMount() {
    const {
      position,
      title,
      delay,
      placement,
      trigger,
    } = this.props;

    const Settings = getSettingsSingletonInstance();
    const { animations } = Settings.application;

    const overridePlacement = placement ? placement : position;
    let overrideDelay;
    if (animations) {
      overrideDelay = delay ? [delay, ANIMATION_DELAY[1]] : ANIMATION_DELAY;
    } else {
      overrideDelay = delay ? [delay, 0] : [ANIMATION_DELAY[0], 0];
    }

    const options = {
      aria: this.getAriaOptions(),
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
      // Keeps the tooltip open while the pointer moves onto it (WCAG 1.4.13)
      interactive: true,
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

  componentDidUpdate(prevProps) {
    const Settings = getSettingsSingletonInstance();
    const { animations } = Settings.application;
    const { title } = this.props;

    const elem = document.getElementById(this.tippySelectorId);
    const ownTippy = elem && elem._tippy;
    if (ownTippy && title !== prevProps.title) {
      ownTippy.setProps({ content: title, appendTo: document.body, aria: this.getAriaOptions() });
      Tooltip.syncDescribedBy(ownTippy);
    } else if (ownTippy && ownTippy.state.isShown && ownTippy.popperInstance) {
      // The parent may have moved the element (e.g. a reordered list) without
      // changing the title; a shown tooltip has to follow it.
      ownTippy.popperInstance.update();
    }

    if (animations === syncedAnimations) return;
    syncedAnimations = animations;

    const elements = document.querySelectorAll(`[id^="${TRIGGER_ID_PREFIX}"]`);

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
    setTimeout(() => {
      const tooltip = this.tooltip[0];
      if (tooltip) tooltip.hide();
    }, 150);
  }

  onShow(instance) {
    const { title } = this.props;
    if (!title) return false;

    // An interactive tooltip stays while the pointer is over it, and it can be
    // wider than its element: close it when the pointer reaches a neighbor
    // with its own tooltip, so they don't pile up.
    hideAll({ exclude: instance });

    document.addEventListener('keyup', this.handleEscapeHide);
    return true;
  }

  onHide() {
    document.removeEventListener('keyup', this.handleEscapeHide);
  }

  handleEscapeHide(e) {
    if (e.key !== ESCAPE) return;
    const tooltip = this.tooltip && this.tooltip[0];
    if (tooltip) tooltip.hide();
  }

  // The tooltip describes the element only when it says more than the
  // element's name and keyboard shortcut (which aria-keyshortcuts exposes),
  // so screen readers don't read the name twice: a tooltip whose text (without
  // the shortcut) is already in the name, in any case, is not a description.
  // tippy never sets aria-expanded: menu triggers manage it themselves.
  getAriaOptions() {
    const { title } = this.props;
    const element = document.getElementById(this.tippySelectorId);
    const name = element
      && (element.getAttribute('aria-label') || element.textContent || '').trim();
    // The access key may sit on a wrapper (e.g. menu triggers)
    const accessKeyElement = element && element.closest('[accesskey]');
    const shortcut = accessKeyElement
      && formatShortcut(accessKeyElement.getAttribute('accesskey') || undefined);
    const shortcutSuffix = shortcut ? ` (${shortcut})` : '';
    const text = (shortcutSuffix && title && title.endsWith(shortcutSuffix)
      ? title.slice(0, -shortcutSuffix.length)
      : (title || '')).trim();
    const repeatsName = !text
      || (!!name && name.toLowerCase().includes(text.toLowerCase()));

    return { content: repeatsName ? null : 'describedby', expanded: false };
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
        ...Tooltip.keyShortcutsProps(WrappedComponent),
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
      ...Tooltip.keyShortcutsProps(WrappedComponent),
    });

    return WrappedComponentBound;
  }
}

export default Tooltip;

Tooltip.defaultProps = defaultProps;
Tooltip.propTypes = propTypes;
