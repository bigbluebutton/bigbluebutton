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
const TOOLTIP_CLEARANCE = 16; // 6px SVG arrow and 10px shift-away animation.
const ACTIONABLE_CONTROLS = 'button, select, a[href], [role="button"], [role="combobox"], [tabindex="0"]';

function raiseAboveControls({ state }) {
  const { reference } = state.elements;
  const anchor = reference.getBoundingClientRect();
  const { width, height } = state.rects.popper;
  const offsets = state.modifiersData.popperOffsets;
  const left = offsets.x + anchor.left - state.rects.reference.x;
  const controls = Array.from(document.querySelectorAll(ACTIONABLE_CONTROLS))
    .map((element) => ({ element, rect: element.getBoundingClientRect() }))
    .filter(({ element, rect }) => (
      rect.width && rect.height && rect.right > left && rect.left < left + width
      && !reference.contains(element)
      && !element.contains(reference)
      && !element.closest('[data-tippy-root], [inert], [aria-hidden="true"]')
      && getComputedStyle(element).visibility === 'visible'
    ))
    .map(({ rect }) => rect)
    .sort((a, b) => b.top - a.top);

  let bottom = anchor.top - TIP_OFFSET[1];
  controls.forEach((rect) => {
    if (rect.top < bottom + TOOLTIP_CLEARANCE && rect.bottom > bottom - height) {
      bottom = rect.top - TOOLTIP_CLEARANCE;
    }
  });
  const viewportWidth = document.documentElement.clientWidth;
  if (bottom - height < 0 || left < 0 || left + width > viewportWidth) return state;

  offsets.y = state.rects.reference.y + bottom - anchor.top - height;
  // Tippy reads the Popper instance's original state to track pointer travel.
  // eslint-disable-next-line no-param-reassign
  state.placement = 'top';
  return state;
}

let tooltipPassage;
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
  avoidAdjacentControls: PropTypes.bool,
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
    this.trackPassage = this.trackPassage.bind(this);
    this.endPassage = this.endPassage.bind(this);
  }

  componentDidMount() {
    const {
      position,
      title,
      delay,
      placement,
      trigger,
      avoidAdjacentControls,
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
          ...(avoidAdjacentControls ? [{
            name: 'raiseAboveControls',
            enabled: true,
            phase: 'afterMain',
            fn: raiseAboveControls,
            requires: ['popperOffsets'],
          }] : []),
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
      onTrigger: (_, event) => {
        this.triggerType = event.type;
      },
      onUntrigger: (_, event) => {
        if (event.type === 'blur' || event.type === 'focusout') this.endPassage();
      },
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
    if (ownTippy) {
      const aria = this.getAriaOptions();
      if (title !== prevProps.title || aria.content !== ownTippy.props.aria.content) {
        ownTippy.setProps({ content: title, appendTo: document.body, aria });
        Tooltip.syncDescribedBy(ownTippy);
      } else if (ownTippy.state.isShown && ownTippy.popperInstance) {
        // The parent may have moved the element without changing the title.
        ownTippy.popperInstance.update();
      }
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
    this.endPassage();
    setTimeout(() => {
      const tooltip = this.tooltip[0];
      if (tooltip) tooltip.hide();
    }, 150);
  }

  onShow(instance) {
    const { title, avoidAdjacentControls } = this.props;
    if (!title) return false;

    if (tooltipPassage && this.triggerType === 'mouseenter') {
      tooltipPassage.pendingTooltip = instance;
      return false;
    }

    tooltipPassage?.endPassage();

    // An interactive tooltip stays while the pointer is over it, and it can be
    // wider than its element: close it when the pointer reaches a neighbor
    // with its own tooltip, so they don't pile up.
    hideAll({ exclude: instance });

    if (avoidAdjacentControls) {
      // Escape can close a device menu and focus its trigger during keydown.
      // Only dismiss a tooltip that was already open before that focus return.
      document.addEventListener('keydown', this.handleEscapeHide, true);
      document.addEventListener('mousemove', this.trackPassage, true);
      document.addEventListener('pointerdown', this.endPassage, true);
      document.addEventListener('focusin', this.endPassage, true);
    } else {
      document.addEventListener('keyup', this.handleEscapeHide);
    }
    return true;
  }

  handleEscapeHide(e) {
    if (e.key !== ESCAPE) return;
    this.endPassage();
    const tooltip = this.tooltip && this.tooltip[0];
    if (tooltip) tooltip.hide();
  }

  onHide() {
    if (tooltipPassage === this) return false;
    this.endPassage();
    document.removeEventListener('keydown', this.handleEscapeHide, true);
    document.removeEventListener('keyup', this.handleEscapeHide);
    return true;
  }

  // Expose only tooltip text that adds to the element's name and description.
  // aria-keyshortcuts already exposes the shortcut separately.
  // tippy never sets aria-expanded: menu triggers manage it themselves.
  getAriaOptions() {
    const { title } = this.props;
    const titleText = String(title ?? '');
    const element = document.getElementById(this.tippySelectorId);
    const name = element
      && (element.getAttribute('aria-label') || element.textContent || '').trim();
    // The access key may sit on a wrapper (e.g. menu triggers)
    const accessKeyElement = element && element.closest('[accesskey]');
    const shortcut = accessKeyElement
      && formatShortcut(accessKeyElement.getAttribute('accesskey') || undefined);
    const shortcutSuffix = shortcut ? ` (${shortcut})` : '';
    const text = (shortcutSuffix && titleText.endsWith(shortcutSuffix)
      ? titleText.slice(0, -shortcutSuffix.length)
      : titleText).trim();
    const description = (element?.getAttribute('aria-describedby')?.match(/\S+/g) || [])
      .filter((id) => !id.startsWith('tippy-'))
      .map((id) => document.getElementById(id)?.textContent || '')
      .join(' ');
    const tooltipText = text.toLowerCase();
    const repeatsText = !tooltipText
      || name?.toLowerCase().includes(tooltipText)
      || description.toLowerCase().includes(tooltipText);

    return { content: repeatsText ? null : 'describedby', expanded: false };
  }

  endPassage(event) {
    // Opening on focus is synchronous in Tippy, before the same focusin bubbles.
    if (event?.type === 'focusin' && this.tooltip?.[0]?.reference.contains(event.target)) return;

    if (tooltipPassage === this) tooltipPassage = null;
    this.pendingTooltip = null;
    document.removeEventListener('mousemove', this.trackPassage, true);
    document.removeEventListener('pointerdown', this.endPassage, true);
    document.removeEventListener('focusin', this.endPassage, true);
  }

  trackPassage(event) {
    const [instance] = this.tooltip;
    const { reference, popper } = instance;
    const anchor = reference.getBoundingClientRect();
    const popup = popper.getBoundingClientRect();
    const { clientX: x, clientY: y, target } = event;
    const gap = anchor.top - popup.bottom;
    const fraction = gap > 0 ? (anchor.top - y) / gap : -1;
    const left = anchor.left + fraction * (popup.left - anchor.left);
    const right = anchor.right + fraction * (popup.right - anchor.right);
    const inPassage = fraction >= 0 && fraction <= 1 && x >= left && x <= right;

    if (inPassage) {
      tooltipPassage = this;
    } else if (tooltipPassage === this
      && !reference.contains(target) && !popper.contains(target)) {
      const pending = this.pendingTooltip;
      this.endPassage();
      instance.hide();
      if (pending?.reference.contains(target) && !pending.state.isDestroyed) pending.show();
    } else if (tooltipPassage === this) {
      tooltipPassage = null;
      this.pendingTooltip = null;
    }
  }

  render() {
    const {
      children,
      className,
      title,
      trigger,
      avoidAdjacentControls,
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
