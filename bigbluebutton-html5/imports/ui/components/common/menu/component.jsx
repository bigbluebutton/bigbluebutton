import React from 'react';
import { flushSync } from 'react-dom';
import PropTypes from 'prop-types';
import { defineMessages, injectIntl } from 'react-intl';
import { Divider } from '@mui/material';
import Icon from '/imports/ui/components/common/icon/component';
import { SMALL_VIEWPORT_BREAKPOINT } from '/imports/ui/components/layout/enums';
import KEYS from '/imports/utils/keys';
import { getAriaKeyShortcuts } from '/imports/ui/core/hooks/useShortcutTooltip';
import MenuSkeleton from './skeleton';
import GenericContentItem from '/imports/ui/components/generic-content/generic-content-item/component';
import Styled from './styles';

const intlMessages = defineMessages({
  close: {
    id: 'app.dropdown.close',
    description: 'Close button label',
  },
  active: {
    id: 'app.dropdown.list.item.activeLabel',
    description: 'active item label',
  },
});

const TRIGGER_FOCUSABLE_SELECTOR = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

const renderIcon = (icon, color, iconKey = 'icon', IconComponent = Icon, iconStyles = {}) => {
  if (typeof icon === 'string') {
    return <IconComponent color={color} iconName={icon} key={iconKey} style={iconStyles} />;
  }
  if (icon && typeof icon === 'object' && 'iconName' in icon) {
    return (
      <IconComponent
        color={color}
        iconName={icon.iconName}
        key={iconKey}
        style={iconStyles}
      />
    );
  }
  if (icon && typeof icon === 'object' && 'svgContent' in icon) {
    return (
      <Styled.SvgContentIconWrapper key={iconKey}>
        {icon.svgContent}
      </Styled.SvgContentIconWrapper>
    );
  }
  return null;
};

class BBBMenu extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      anchorEl: null,
    };

    this.optsToMerge = {};
    this.autoFocus = false;
    this.activatingTrigger = null;
    this.previousFocus = null;

    this.handleKeyDown = this.handleKeyDown.bind(this);
    this.handleClick = this.handleClick.bind(this);
    this.handleClose = this.handleClose.bind(this);
    this.restoreTriggerFocus = this.restoreTriggerFocus.bind(this);
  }

  componentDidMount() {
    this.syncTriggerAria();
  }

  componentDidUpdate() {
    const { anchorEl } = this.state;
    const { open } = this.props;
    if (open === false && anchorEl) {
      this.setState({ anchorEl: null });
    } else if (open === true && !anchorEl) {
      this.setState({ anchorEl: this.anchorElRef });
    }
    this.syncTriggerAria();
  }

  handleKeyDown(event) {
    const { anchorEl } = this.state;
    const { isHorizontal } = this.props;
    const { key } = event;
    const isMenuOpen = Boolean(anchorEl);

    const previousKey = isHorizontal ? KEYS.ARROW_LEFT : KEYS.ARROW_UP;
    const nextKey = isHorizontal ? KEYS.ARROW_RIGHT : KEYS.ARROW_DOWN;

    if ([KEYS.ESCAPE, KEYS.TAB].includes(key)) {
      this.handleClose();
      return;
    }

    if (isMenuOpen && [previousKey, nextKey].includes(key)) {
      event.preventDefault();
      event.stopPropagation();
      const menuItems = Array.from(event.currentTarget.querySelectorAll('[data-key^="menuItem-"]'));
      if (menuItems.length === 0) return;

      const focusedIndex = menuItems.findIndex((item) => item === document.activeElement);
      const nextIndex = key === previousKey ? focusedIndex - 1 : focusedIndex + 1;
      let indexToFocus = 0;
      if (nextIndex < 0) {
        indexToFocus = menuItems.length - 1;
      } else if (nextIndex >= menuItems.length) {
        indexToFocus = 0;
      } else {
        indexToFocus = nextIndex;
      }

      menuItems[indexToFocus].focus();
    }
  }

  handleClick(event) {
    const { disabled } = this.props;
    if (disabled) return;
    const activatingTrigger = event.target?.closest?.(TRIGGER_FOCUSABLE_SELECTOR);
    this.activatingTrigger = this.anchorElRef?.contains(activatingTrigger)
      ? activatingTrigger
      : null;
    this.previousFocus = document.activeElement;
    this.setState({ anchorEl: event.currentTarget });
  }

  handleClose() {
    const { onCloseCallback } = this.props;
    this.setState({ anchorEl: null }, onCloseCallback);
    const focusedOnClose = document.activeElement;

    setTimeout(() => {
      // An item can open something that takes focus itself, like a confirmation
      // modal focusing its cancel button. Only bring focus back to the trigger
      // if nothing has claimed it since the menu closed.
      const { activeElement } = document;
      const focusUnclaimed = !activeElement || activeElement === document.body
        || activeElement === focusedOnClose || this.anchorElRef?.contains(activeElement);
      if (focusUnclaimed) this.restoreTriggerFocus();
      this.activatingTrigger = null;
      this.previousFocus = null;
    }, 0);
  }

  getTriggerElement() {
    return this.anchorElRef?.querySelector('[aria-haspopup]')
      ?? this.anchorElRef?.querySelector(TRIGGER_FOCUSABLE_SELECTOR)
      ?? null;
  }

  restoreTriggerFocus() {
    const triggerFocusableElement = this.activatingTrigger ?? this.getTriggerElement();

    if (triggerFocusableElement && typeof triggerFocusableElement.focus === 'function') {
      triggerFocusableElement.focus();
      return;
    }

    if (this.previousFocus && typeof this.previousFocus.focus === 'function'
      && document.body.contains(this.previousFocus)) {
      this.previousFocus.focus();
    }
  }

  syncTriggerAria() {
    const markedTriggerElements = Array.from(
      this.anchorElRef?.querySelectorAll('[aria-haspopup]') ?? [],
    );
    const triggerElements = markedTriggerElements.length > 0
      ? markedTriggerElements
      : [this.getTriggerElement()].filter(Boolean);
    if (triggerElements.length === 0) return;

    const { anchorEl } = this.state;
    const { opts, accessKey } = this.props;
    // The access key sits on the wrapper, so the trigger announces it
    const keyShortcuts = getAriaKeyShortcuts(accessKey);
    triggerElements.forEach((triggerElement) => {
      triggerElement.setAttribute('aria-haspopup', 'menu');
      if (keyShortcuts) triggerElement.setAttribute('aria-keyshortcuts', keyShortcuts);
      triggerElement.setAttribute('aria-expanded', String(Boolean(anchorEl)));
      if (anchorEl && opts.id) {
        triggerElement.setAttribute('aria-controls', opts.id);
      } else {
        triggerElement.removeAttribute('aria-controls');
      }
    });
  }

  makeMenuItems() {
    const {
      actions, selectedEmoji, intl, isHorizontal, isEmoji, isMobile, roundButtons, keepOpen,
    } = this.props;

    return actions?.map((a) => {
      const {
        dataTest, label, onClick, key, disabled,
        description, selected, textColor, isToggle, loading, checked,
        isTitle, titleActions, contentFunction, ariaLabel, className,
      } = a;
      const itemClassName = className ? `bbb-menu__item ${className}` : 'bbb-menu__item';
      const emojiSelected = key?.toLowerCase()?.includes(selectedEmoji?.toLowerCase());

      let customStyles = {
        paddingLeft: '16px',
        paddingRight: '16px',
        paddingTop: '12px',
        paddingBottom: '12px',
        marginLeft: '0px',
        marginRight: '0px',
      };

      let iconStyles = {};

      if (a.customStyles) {
        customStyles = { ...customStyles, ...a.customStyles };
      }

      if (a.iconStyles) {
        iconStyles = { ...iconStyles, ...a.iconStyles };
      }

      if (loading) {
        return (
          <MenuSkeleton key={label} />
        );
      }

      return [
        (!a.isSeparator && onClick && !isToggle) && (
          <Styled.BBBMenuItem
            aria-label={ariaLabel}
            role={typeof checked === 'boolean' ? 'menuitemradio' : undefined}
            aria-checked={typeof checked === 'boolean' ? checked : undefined}
            emoji={emojiSelected ? 'yes' : 'no'}
            key={label}
            id={dataTest}
            className={itemClassName}
            data-test={dataTest}
            data-key={`menuItem-${dataTest}`}
            disableRipple
            disableGutters
            disabled={disabled || isTitle}
            style={customStyles}
            $roundButtons={roundButtons}
            $isToggle={isToggle}
            onClick={(event) => {
              const close = !keepOpen && !key?.includes('setstatus') && !key?.includes('back');
              // prevent menu close for sub menu actions
              if (close) {
                const { onCloseCallback } = this.props;
                flushSync(() => {
                  this.setState({ anchorEl: null });
                  if (onCloseCallback) onCloseCallback();
                });
                this.restoreTriggerFocus();
              }
              onClick(event);
              if (close) {
                if (!document.activeElement || document.activeElement === document.body) {
                  this.restoreTriggerFocus();
                }
                this.previousFocus = null;
                this.activatingTrigger = null;
              }
              event.stopPropagation();
            }}
          >
            <Styled.MenuItemWrapper
              isMobile={isMobile}
              isEmoji={isEmoji}
            >
              {renderIcon(a.icon)}
              <Styled.Option hasIcon={!!(a.icon)} isHorizontal={isHorizontal} isMobile={isMobile} aria-describedby={`${key}-option-desc`} $isToggle={isToggle}>{label}</Styled.Option>
              {description && <div className="sr-only" id={`${key}-option-desc`}>{`${description}${selected ? ` - ${intl.formatMessage(intlMessages.active)}` : ''}`}</div>}
              {renderIcon(a.iconRight, undefined, 'iconRight', Styled.IconRight, iconStyles)}
            </Styled.MenuItemWrapper>
          </Styled.BBBMenuItem>
        ),
        (!a.isSeparator && (!onClick || isToggle)) && (
          <Styled.BBBMenuInformation
            key={a.key}
            isTitle={isTitle}
            isGenericContent={!!contentFunction}
            className={itemClassName}
            data-test={dataTest}
            data-key={isToggle ? `menuItem-${dataTest}` : undefined}
            tabIndex={isToggle && !disabled ? 0 : undefined}
            onClick={isToggle && onClick && !disabled ? onClick : undefined}
            onKeyDown={isToggle && onClick && !disabled ? (e) => {
              if ([KEYS.ENTER, KEYS.SPACE].includes(e.key)) {
                e.preventDefault();
                e.stopPropagation();
                onClick(e);
              }
            } : undefined}
            aria-disabled={isToggle && disabled ? 'true' : undefined}
            aria-checked={isToggle ? Boolean(selected) : undefined}
            // eslint-disable-next-line no-nested-ternary
            role={isToggle ? 'menuitemcheckbox' : (isTitle ? 'presentation' : undefined)}
            aria-label={isToggle ? (ariaLabel || label) : undefined}
          >
            <Styled.MenuItemWrapper
              hasSpaceBetween={isTitle && titleActions}
            >
              {!contentFunction ? (
                <>
                  {renderIcon(a.icon, textColor)}
                  <Styled.Option hasIcon={!!(a.icon)} isTitle={isTitle} textColor={textColor} isHorizontal={isHorizontal} isMobile={isMobile} aria-describedby={`${key}-option-desc`} $isToggle={isToggle}>{label}</Styled.Option>
                  {renderIcon(a.iconRight, textColor, 'iconRight', Styled.IconRight)}
                  {(isTitle && titleActions?.length > 0) ? (
                    titleActions.map((item, index) => (
                      <Styled.TitleAction
                        key={item.id || index}
                        tooltipplacement="right"
                        size="md"
                        onClick={item.onClick}
                        circle
                        tooltipLabel={item.tooltip}
                        hideLabel
                        icon={item.icon}
                      />
                    ))
                  ) : null}
                </>
              ) : (
                <GenericContentItem
                  width="100%"
                  renderFunction={contentFunction}
                />
              )}
            </Styled.MenuItemWrapper>
          </Styled.BBBMenuInformation>
        ),
        a.isSeparator && <Divider data-test={dataTest} disabled />,
      ];
    }) ?? [];
  }

  render() {
    const { anchorEl } = this.state;
    const {
      trigger,
      intl,
      customStyles,
      dataTest,
      opts,
      accessKey,
      renderOtherComponents,
      customAnchorEl,
      hasRoundedCorners,
      overrideMobileStyles,
      isHorizontal,
      minContent,
    } = this.props;
    const actionsItems = this.makeMenuItems();

    const roundedCornersStyles = { borderRadius: '3rem' };
    let menuStyles = { zIndex: 999 };

    if (customStyles) {
      menuStyles = { ...menuStyles, ...customStyles };
    }

    if (isHorizontal) {
      const horizontalStyles = { display: 'flex' };
      menuStyles = { ...menuStyles, ...horizontalStyles };
    }

    const paperStyle = {
      ...(hasRoundedCorners ? roundedCornersStyles : {}),
      ...(minContent ? { 'max-width': 'min-content' } : {}),
    };

    return (
      <>
        {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
        <div
          onClick={(e) => {
            e.persist();
            // 1 = mouse, 5 = touch (firefox only)
            const firefoxInputSource = !([1, 5].includes(e.nativeEvent.mozInputSource));
            const chromeInputSource = !(['mouse', 'touch'].includes(e.nativeEvent.pointerType));

            this.optsToMerge.autoFocus = firefoxInputSource && chromeInputSource;
            this.handleClick(e);
          }}
          onKeyPress={(e) => {
            e.persist();
            if (e.key !== KEYS.ENTER) return null;
            // Since Chrome 159 no click follows when opening the menu moves the focus
            this.optsToMerge.autoFocus = true;
            return this.handleClick(e);
          }}
          accessKey={accessKey}
          ref={(ref) => { this.anchorElRef = ref; }}
          tabIndex={-1}
        >
          {trigger}
        </div>

        <Styled.MenuWrapper
          {...opts}
          {...this.optsToMerge}
          anchorEl={customAnchorEl || anchorEl}
          open={Boolean(anchorEl)}
          onClose={this.handleClose}
          style={menuStyles}
          data-test={dataTest}
          onKeyDownCapture={this.handleKeyDown}
          $isHorizontal={isHorizontal}
          PaperProps={{
            style: paperStyle,
            className: overrideMobileStyles ? 'override-mobile-styles' : 'MuiPaper-root-mobile',
          }}
        >
          {actionsItems}
          {renderOtherComponents}
          {!overrideMobileStyles && anchorEl && window.innerWidth < SMALL_VIEWPORT_BREAKPOINT
            && (
              <Styled.CloseButton
                label={intl.formatMessage(intlMessages.close)}
                size="lg"
                color="default"
                onClick={this.handleClose}
              />
            )}
        </Styled.MenuWrapper>
      </>
    );
  }
}

BBBMenu.defaultProps = {
  opts: {
    id: 'default-dropdown-menu',
    autoFocus: false,
    keepMounted: true,
    transitionDuration: 0,
    elevation: 3,
    getcontentanchorel: null,
    fullwidth: 'true',
    anchorOrigin: { vertical: 'top', horizontal: 'right' },
    transformorigin: { vertical: 'top', horizontal: 'right' },
  },
  onCloseCallback: () => { },
  dataTest: '',
  minContent: false,
};

BBBMenu.propTypes = {
  intl: PropTypes.shape({
    formatMessage: PropTypes.func.isRequired,
  }).isRequired,

  trigger: PropTypes.element.isRequired,

  actions: PropTypes.arrayOf(PropTypes.shape({
    checked: PropTypes.bool,
  })).isRequired,

  onCloseCallback: PropTypes.func,
  dataTest: PropTypes.string,
  open: PropTypes.bool,
  customStyles: PropTypes.shape({}),
  customAnchorEl: PropTypes.shape({}),
  disabled: PropTypes.bool,
  hasRoundedCorners: PropTypes.bool,
  isEmoji: PropTypes.bool,
  isHorizontal: PropTypes.bool,
  isMobile: PropTypes.bool,
  keepOpen: PropTypes.bool,
  overrideMobileStyles: PropTypes.bool,
  opts: PropTypes.shape({
    id: PropTypes.string,
  }),
  accessKey: PropTypes.string,
  minContent: PropTypes.bool,
  renderOtherComponents: PropTypes.node,
  roundButtons: PropTypes.bool,
  selectedEmoji: PropTypes.string,
};

export default injectIntl(BBBMenu);
