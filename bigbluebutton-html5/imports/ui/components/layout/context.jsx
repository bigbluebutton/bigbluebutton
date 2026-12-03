import React, {
  useEffect, useMemo, useReducer, useRef,
} from 'react';
import { createContext, useContextSelector } from 'use-context-selector';
import PropTypes from 'prop-types';
import { clone } from 'ramda';
import { getDeviceType, presentationContentHasChanges, LAYOUTS_SYNC } from './utils';
import {
  ACTIONS, PRESENTATION_AREA, PANELS,
  CAMERADOCK_POSITION, LAYOUT_ELEMENTS, SYNC,
} from '/imports/ui/components/layout/enums';
import DEFAULT_VALUES from '/imports/ui/components/layout/defaultValues';
import { INITIAL_INPUT_STATE, INITIAL_OUTPUT_STATE } from './initState';
import useUpdatePresentationAreaContentForPlugin from '/imports/ui/components/plugins-engine/ui-data-hooks/layout/presentation-area/utils';
import { useIsPresentationEnabled } from '/imports/ui/services/features';
import wrapLayoutDispatch from '/imports/ui/services/motion/layout';
import { usePrevious } from '../whiteboard/utils';
import Session from '/imports/ui/services/storage/in-memory';
import Local from '/imports/ui/services/storage/local';
import logger from '/imports/startup/client/logger';
import {
  getPluginUnpinnedApps,
  addPluginUnpinnedApp,
  removePluginUnpinnedApp,
} from '/imports/ui/components/apps-gallery/service';
import useMeeting from '/imports/ui/core/hooks/useMeeting';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import useSettings from '/imports/ui/services/settings/hooks/useSettings';
import { SETTINGS } from '/imports/ui/services/settings/enums';

// variable to debug in console log
const debug = false;

const debugActions = (action, value) => {
  const baseStyles = [
    'color: #fff',
    'background-color: #d64541',
    'padding: 2px 4px',
    'border-radius: 2px',
  ].join(';');
  return debug && console.log(`%c${action}`, baseStyles, value);
};

const providerPropTypes = {
  children: PropTypes.oneOfType([
    PropTypes.arrayOf(PropTypes.node),
    PropTypes.node,
  ]).isRequired,
};

const LayoutContextSelector = createContext();

const initPresentationAreaContentActions = [{
  type: ACTIONS.SET_PILE_CONTENT_FOR_PRESENTATION_AREA,
  value: {
    content: PRESENTATION_AREA.WHITEBOARD_OPEN,
    open: true,
  },
}];

const initState = {
  presentationAreaContentActions: initPresentationAreaContentActions,
  deviceType: getDeviceType(),
  isRTL: DEFAULT_VALUES.isRTL,
  layoutType: DEFAULT_VALUES.layoutType,
  layoutLoading: true,
  fontSize: DEFAULT_VALUES.fontSize,
  idChatOpen: '',
  fullscreen: {
    element: '',
    group: '',
  },
  input: INITIAL_INPUT_STATE,
  output: INITIAL_OUTPUT_STATE,
};

let _cachedPinnedApps;
let _initialPersistedPinnedApps;
const PINNED_APPS_STORAGE_KEY = 'pinnedApps';

const getPersistedPinnedApps = () => {
  if (_cachedPinnedApps !== undefined) return _cachedPinnedApps;
  _cachedPinnedApps = Local.getItem(PINNED_APPS_STORAGE_KEY);
  _initialPersistedPinnedApps = _cachedPinnedApps;
  return _cachedPinnedApps;
};

const setPersistedPinnedApps = (apps) => {
  _cachedPinnedApps = apps;
  Local.setItem(PINNED_APPS_STORAGE_KEY, apps);
};

const areResizableEdgesEqual = (a, b) => (
  a === b
  || (
    Boolean(a && b)
    && a.top === b.top
    && a.right === b.right
    && a.bottom === b.bottom
    && a.left === b.left
  )
);

const areDropAreasEqual = (a, b) => {
  if (a === b) return true;
  if (!a || !b) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i += 1) {
    const key = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    const zoneA = a[key];
    const zoneB = b[key];
    if (zoneA !== zoneB) {
      if (!zoneA || !zoneB) return false;
      const zoneKeysA = Object.keys(zoneA);
      const zoneKeysB = Object.keys(zoneB);
      if (zoneKeysA.length !== zoneKeysB.length) return false;
      for (let j = 0; j < zoneKeysA.length; j += 1) {
        const zKey = zoneKeysA[j];
        if (!Object.prototype.hasOwnProperty.call(zoneB, zKey) || zoneA[zKey] !== zoneB[zKey]) {
          return false;
        }
      }
    }
  }
  return true;
};

const projectMeetingForLayout = (m) => ({
  componentsFlags: {
    isSharedNotesPinned: m.componentsFlags?.isSharedNotesPinned,
  },
  layout: {
    setByUserId: m.layout?.setByUserId,
    presentationMinimized: m.layout?.presentationMinimized,
  },
});

const reducer = (state, action) => {
  debugActions(action.type, action.value);
  switch (action.type) {
    case ACTIONS.SET_FOCUSED_CAMERA_ID: {
      const { cameraDock } = state.input;
      const { focusedId } = cameraDock;
      const outputCameraDock = state.output.cameraDock;
      const { value, isLocalChange = true } = action;

      if (focusedId === value && outputCameraDock.focusedId === value) return state;

      return {
        ...state,
        input: {
          ...state.input,
          cameraDock: {
            ...cameraDock,
            focusedId: value,
            isLocalChange,
          },
        },
        output: {
          ...state.output,
          cameraDock: {
            ...outputCameraDock,
            focusedId: value,
          },
        },
      };
    }

    case ACTIONS.SET_LAYOUT_INPUT: {
      if (state.input === action.value) return state;
      return {
        ...state,
        input: typeof action.value === 'function' ? action.value(state.input) : action.value,
      };
    }

    case ACTIONS.SET_IS_RTL: {
      const { isRTL } = state;
      if (isRTL === action.value) return state;
      return {
        ...state,
        isRTL: action.value,
      };
    }

    // LAYOUT TYPE
    // using to load a different layout manager
    case ACTIONS.SET_LAYOUT_TYPE: {
      const { layoutType } = state;
      if (layoutType === action.value) return state;
      return {
        ...state,
        layoutType: action.value,
      };
    }

    // FONT SIZE
    case ACTIONS.SET_FONT_SIZE: {
      const { fontSize } = state;
      if (fontSize === action.value) return state;
      return {
        ...state,
        fontSize: action.value,
      };
    }

    // ID CHAT open in sidebar content panel
    case ACTIONS.SET_ID_CHAT_OPEN: {
      if (state.idChatOpen === action.value) return state;
      return {
        ...state,
        idChatOpen: action.value,
      };
    }

    // DEVICE
    case ACTIONS.SET_DEVICE_TYPE: {
      const { deviceType } = state;
      if (deviceType === action.value) return state;
      return {
        ...state,
        deviceType: action.value,
      };
    }

    // BROWSER
    case ACTIONS.SET_BROWSER_SIZE: {
      const { width, height } = action.value;
      const { browser } = state.input;
      if (browser.width === width
        && browser.height === height) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          browser: {
            width,
            height,
          },
        },
      };
    }

    // BANNER BAR
    case ACTIONS.SET_HAS_BANNER_BAR: {
      const { bannerBar } = state.input;
      if (bannerBar.hasBanner === action.value) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          bannerBar: {
            ...bannerBar,
            hasBanner: action.value,
          },
        },
      };
    }

    // NOTIFICATIONS BAR
    case ACTIONS.SET_HAS_NOTIFICATIONS_BAR: {
      const { notificationsBar } = state.input;
      if (notificationsBar.hasNotification === action.value) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          notificationsBar: {
            ...notificationsBar,
            hasNotification: action.value,
          },
        },
      };
    }

    // NOTIFICATION TOASTS
    case ACTIONS.SET_HIDE_NOTIFICATION_TOASTS: {
      const { notificationsBar } = state.input;
      if (notificationsBar.hideNotificationToasts === action.value) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          notificationsBar: {
            ...notificationsBar,
            hideNotificationToasts: action.value,
          },
        },
      };
    }

    // NAV BAR

    case ACTIONS.SET_HAS_NAVBAR: {
      const { navBar } = state.input;
      if (navBar.hasNavBar === action.value) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          navBar: {
            ...navBar,
            hasNavBar: action.value,
          },
        },
      };
    }

    case ACTIONS.SET_HIDE_NAVBAR_TOP_ROW: {
      const { navBar } = state.output;
      if (navBar.hideTopRow === action.value) {
        return state;
      }
      return {
        ...state,
        output: {
          ...state.output,
          navBar: {
            ...navBar,
            hideTopRow: action.value,
          },
        },
      };
    }

    case ACTIONS.SET_NAVBAR_OUTPUT: {
      const {
        display, width, height, top, left, tabOrder, zIndex,
      } = action.value;
      const { navBar } = state.output;
      if (navBar.display === display
        && navBar.width === width
        && navBar.height === height
        && navBar.top === top
        && navBar.left === left
        && navBar.zIndex === zIndex
        && navBar.tabOrder === tabOrder) {
        return state;
      }
      return {
        ...state,
        output: {
          ...state.output,
          navBar: {
            ...navBar,
            display,
            width,
            height,
            top,
            left,
            tabOrder,
            zIndex,
          },
        },
      };
    }

    // ACTION BAR
    case ACTIONS.SET_HAS_ACTIONBAR: {
      const { actionBar } = state.input;
      if (actionBar.hasActionBar === action.value) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          actionBar: {
            ...actionBar,
            hasActionBar: action.value,
          },
        },
      };
    }

    case ACTIONS.SET_ACTIONBAR_OUTPUT: {
      const {
        display, width, height, innerHeight, top, left, padding, tabOrder, zIndex,
      } = action.value;
      const { actionBar } = state.output;
      if (actionBar.display === display
        && actionBar.width === width
        && actionBar.height === height
        && actionBar.innerHeight === innerHeight
        && actionBar.top === top
        && actionBar.left === left
        && actionBar.padding === padding
        && actionBar.zIndex === zIndex
        && actionBar.tabOrder === tabOrder) {
        return state;
      }
      return {
        ...state,
        output: {
          ...state.output,
          actionBar: {
            ...actionBar,
            display,
            width,
            height,
            innerHeight,
            top,
            left,
            padding,
            tabOrder,
            zIndex,
          },
        },
      };
    }

    // CAPTIONS
    case ACTIONS.SET_CAPTIONS_OUTPUT: {
      const {
        left, right, maxWidth,
      } = action.value;
      const { captions } = state.output;
      if (captions.left === left
        && captions.right === right
        && captions.maxWidth === maxWidth) {
        return state;
      }
      return {
        ...state,
        output: {
          ...state.output,
          captions: {
            ...captions,
            left,
            right,
            maxWidth,
          },
        },
      };
    }

    // SIDEBAR NAVIGATION
    case ACTIONS.SET_SIDEBAR_NAVIGATION_IS_OPEN: {
      const { sidebarNavigation } = state.input;
      if (sidebarNavigation.isOpen === action.value) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          sidebarNavigation: {
            ...sidebarNavigation,
            isOpen: action.value,
          },
        },
      };
    }
    case ACTIONS.SET_SIDEBAR_NAVIGATION_SIZE: {
      const { width, browserWidth } = action.value;
      const { sidebarNavigation } = state.input;
      if (sidebarNavigation.width === width
        && sidebarNavigation.browserWidth === browserWidth) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          sidebarNavigation: {
            ...sidebarNavigation,
            width,
            browserWidth,
          },
        },
      };
    }
    case ACTIONS.REGISTER_SIDEBAR_APP: {
      const {
        id,
        name,
        icon,
        hasNotification = false,
        contentFunction = undefined,
        dataTest = undefined,
        onClick = undefined,
        uuid,
        pluginName,
      } = action.value;
      const { sidebarNavigation } = state.input;
      const { registeredApps = {}, pinnedApps = [] } = sidebarNavigation;

      const savedPinnedApps = getPersistedPinnedApps();
      const maxPinned = window.meetingClientSettings?.public?.app?.appsGallery?.maxPinnedApps ?? 0;
      const shouldRestorePin = Array.isArray(savedPinnedApps)
        && savedPinnedApps.includes(id)
        && !pinnedApps.includes(id)
        && pinnedApps.length < maxPinned;

      const existing = registeredApps[id];
      if (
        existing
        && !shouldRestorePin
        && existing.name === name
        && existing.icon === icon
        && existing.uuid === uuid
        && existing.pluginName === pluginName
        && existing.hasNotification === hasNotification
        && existing.contentFunction === (contentFunction || undefined)
        && existing.onClick === (onClick || undefined)
        && existing.dataTest === (dataTest || undefined)
      ) {
        return state;
      }

      const newRegisteredApps = {
        ...registeredApps,
        [id]: {
          name,
          icon,
          uuid,
          pluginName,
          hasNotification,
          ...(contentFunction && { contentFunction }),
          ...(onClick && { onClick }),
          ...(dataTest && { dataTest }),
        },
      };

      const sortedRegisteredApps = Object.fromEntries(Object.entries(newRegisteredApps)
        .sort(([, a], [, b]) => a.name.localeCompare(b.name)));

      const restoredPinnedApps = shouldRestorePin ? [...pinnedApps, id] : pinnedApps;

      return {
        ...state,
        input: {
          ...state.input,
          sidebarNavigation: {
            ...sidebarNavigation,
            registeredApps: sortedRegisteredApps,
            pinnedApps: restoredPinnedApps,
          },
        },
      };
    }
    case ACTIONS.UNREGISTER_SIDEBAR_APP: {
      const { id } = action;
      const { sidebarNavigation } = state.input;
      const { registeredApps = {}, pinnedApps = [] } = sidebarNavigation;

      if (!(id in registeredApps)) {
        logger.warn({
          logCode: 'unregister_not_found_app',
          extraInfo: { id },
        }, `Layout Context: Attempting to unregister an app "${id}" that is not registered.`);
        return state;
      }

      const updatedRegisteredApps = { ...registeredApps };
      delete updatedRegisteredApps[id];

      // Also remove it from pinned apps
      const updatedPinnedApps = pinnedApps.filter((pinnedApp) => pinnedApp !== id);

      return {
        ...state,
        input: {
          ...state.input,
          sidebarNavigation: {
            ...sidebarNavigation,
            registeredApps: updatedRegisteredApps,
            pinnedApps: updatedPinnedApps,
          },
        },
      };
    }
    case ACTIONS.SET_SIDEBAR_NAVIGATION_PIN_APP: {
      const APP_CONFIG = window.meetingClientSettings.public.app;
      const MAX_PINNED_APPS_GALLERY = APP_CONFIG.appsGallery.maxPinnedApps;
      const {
        id: appId,
        pin,
        // Native apps that should be initially pinned (e.g. timer, poll, breakouts)
        isDefault = false,
        // Plugin injected items in the apps gallery that should be initially pinned.
        isPluginDefault = false,
      } = action.value;
      const { sidebarNavigation } = state.input;
      const { pinnedApps, registeredApps = [] } = sidebarNavigation;

      const isAppRegistered = appId in registeredApps;
      const isAppPinned = pinnedApps.includes(appId);

      if (!isAppRegistered) return state;
      if ((pin && isAppPinned) || (!pin && !isAppPinned)) return state;

      if (isDefault && pin && pinnedApps.length >= MAX_PINNED_APPS_GALLERY) return state;

      if (isDefault && pin) {
        if (_initialPersistedPinnedApps === undefined) getPersistedPinnedApps();
        const savedPinnedApps = _initialPersistedPinnedApps;
        if (savedPinnedApps !== null
          && Array.isArray(savedPinnedApps) && !savedPinnedApps.includes(appId)) {
          return state;
        }
      }

      // Stable key across sessions: appId includes a per-session UUID generated by the plugin.
      // Using pluginName:name is stable even when the same plugin injects multiple panels,
      // since each panel has a distinct display name.
      const pluginAppKey = registeredApps[appId]?.pluginName && registeredApps[appId]?.name
        ? `${registeredApps[appId].pluginName}:${registeredApps[appId].name}`
        : null;

      // Plugin default: skip if user already explicitly unpinned this app.
      // On first load or after user re-pins, behaves like a regular user pin (allows replacement).
      if (
        isPluginDefault
        && pin
        && pluginAppKey
        && getPluginUnpinnedApps().includes(pluginAppKey)
      ) return state;

      // Track user-initiated unpins of plugin apps to prevent re-pinning on reload.
      if (!pin && pluginAppKey) {
        addPluginUnpinnedApp(pluginAppKey);
      }

      // If user manually re-pins a plugin app, clear the unpin memory.
      if (pin && !isDefault && !isPluginDefault && pluginAppKey) {
        removePluginUnpinnedApp(pluginAppKey);
      }

      const baseApps = (pin && !isDefault && pinnedApps.length >= MAX_PINNED_APPS_GALLERY)
        ? pinnedApps.slice(1)
        : pinnedApps;

      const updatedPinnedApps = pin
        ? [...baseApps, appId]
        : pinnedApps.filter((pinnedApp) => pinnedApp !== appId);

      setPersistedPinnedApps(updatedPinnedApps);

      return {
        ...state,
        input: {
          ...state.input,
          sidebarNavigation: {
            ...sidebarNavigation,
            pinnedApps: updatedPinnedApps,
          },
        },
      };
    }
    case ACTIONS.SET_SIDEBAR_NAVIGATION_NOTIFICATION_APP: {
      const { id: appId, hasNotification } = action.value;
      const { sidebarNavigation } = state.input;
      const { registeredApps = {} } = sidebarNavigation;

      const isAppRegistered = appId in registeredApps;

      if (!isAppRegistered) return state;
      if (registeredApps[appId].hasNotification === hasNotification) return state;

      const nextRegisteredApps = {
        ...registeredApps,
        [appId]: {
          ...registeredApps[appId],
          hasNotification,
        },
      };

      return {
        ...state,
        input: {
          ...state.input,
          sidebarNavigation: {
            ...sidebarNavigation,
            registeredApps: nextRegisteredApps,
          },
        },
      };
    }
    case ACTIONS.SET_SIDEBAR_NAVIGATION_OUTPUT: {
      const {
        display,
        width,
        height,
        top,
        left,
        right,
        tabOrder,
        zIndex,
      } = action.value;
      const { sidebarNavigation } = state.output;
      if (sidebarNavigation.display === display
        && sidebarNavigation.width === width
        && sidebarNavigation.height === height
        && sidebarNavigation.top === top
        && sidebarNavigation.left === left
        && sidebarNavigation.right === right
        && sidebarNavigation.tabOrder === tabOrder
        && sidebarNavigation.zIndex === zIndex) {
        return state;
      }
      return {
        ...state,
        output: {
          ...state.output,
          sidebarNavigation: {
            ...sidebarNavigation,
            display,
            width,
            height,
            top,
            left,
            right,
            tabOrder,
            zIndex,
          },
        },
      };
    }

    // SIDEBAR CONTENT AUXILIARY
    case ACTIONS.SET_SIDEBAR_CONTENT_AUXILIARY_IS_OPEN: {
      const CHAT_CONFIG = window.meetingClientSettings.public.chat;
      const PUBLIC_GROUP_CHAT_ID = CHAT_CONFIG.public_group_id;
      const {
        sidebarNavigation,
        sidebarContent,
        sidebarContentAuxiliary,
        cameraDock,
      } = state.input;

      if (sidebarContentAuxiliary.isOpen === action.value) {
        return state;
      }

      // Ensure the sidebar content is open as well
      const nextSidebarContent = (action.value === true && !sidebarContent.isOpen)
        ? { ...sidebarContent, isOpen: true }
        : sidebarContent;
      // Reset camera position if it is under the sidebar content
      const nextCameraDock = (
        action.value === true
        && cameraDock.position === CAMERADOCK_POSITION.SIDEBAR_CONTENT_BOTTOM
      )
        ? { ...cameraDock, position: CAMERADOCK_POSITION.CONTENT_TOP }
        : cameraDock;
      // Reset auxiliary sidebar content panel to none to avoid showing
      // the same content in both sidebars
      const shouldResetAuxPanel = action.value === true
        && sidebarContent.sidebarContentPanel === sidebarContentAuxiliary.sidebarContentPanel;

      return {
        ...state,
        // Reset chat to public if there is no chat open.
        idChatOpen: state.idChatOpen || PUBLIC_GROUP_CHAT_ID,
        input: {
          ...state.input,
          cameraDock: nextCameraDock,
          sidebarNavigation,
          sidebarContent: nextSidebarContent,
          sidebarContentAuxiliary: {
            ...sidebarContentAuxiliary,
            ...(shouldResetAuxPanel ? { sidebarContentPanel: PANELS.NONE } : {}),
            isOpen: action.value,
          },
        },
      };
    }

    case ACTIONS.SET_SIDEBAR_CONTENT_AUXILIARY_PANEL: {
      const { sidebarContentAuxiliary } = state.input;
      if (sidebarContentAuxiliary.sidebarContentPanel === action.value) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          sidebarContentAuxiliary: {
            ...sidebarContentAuxiliary,
            sidebarContentPanel: action.value,
          },
        },
      };
    }

    case ACTIONS.SET_SIDEBAR_CONTENT_AUXILIARY_SIZE: {
      const {
        width,
        browserWidth,
        height,
        browserHeight,
      } = action.value;
      const { sidebarContentAuxiliary } = state.input;
      if (sidebarContentAuxiliary.width === width
        && sidebarContentAuxiliary.browserWidth === browserWidth
        && sidebarContentAuxiliary.height === height
        && sidebarContentAuxiliary.browserHeight === browserHeight) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          sidebarContentAuxiliary: {
            ...sidebarContentAuxiliary,
            width,
            browserWidth,
            height,
            browserHeight,
          },
        },
      };
    }

    case ACTIONS.SET_SIDEBAR_CONTENT_AUXILIARY_OUTPUT: {
      const {
        display,
        minWidth,
        width,
        maxWidth,
        minHeight,
        height,
        maxHeight,
        top,
        left,
        right,
        currentPanelType,
        tabOrder,
        isResizable,
        zIndex,
      } = action.value;
      const { sidebarContentAuxiliary } = state.output;
      if (sidebarContentAuxiliary.display === display
        && sidebarContentAuxiliary.minWidth === minWidth
        && sidebarContentAuxiliary.width === width
        && sidebarContentAuxiliary.maxWidth === maxWidth
        && sidebarContentAuxiliary.minHeight === minHeight
        && sidebarContentAuxiliary.height === height
        && sidebarContentAuxiliary.maxHeight === maxHeight
        && sidebarContentAuxiliary.top === top
        && sidebarContentAuxiliary.left === left
        && sidebarContentAuxiliary.right === right
        && sidebarContentAuxiliary.currentPanelType === currentPanelType
        && sidebarContentAuxiliary.tabOrder === tabOrder
        && sidebarContentAuxiliary.zIndex === zIndex
        && sidebarContentAuxiliary.isResizable === isResizable) {
        return state;
      }
      return {
        ...state,
        output: {
          ...state.output,
          sidebarContentAuxiliary: {
            ...sidebarContentAuxiliary,
            display,
            minWidth,
            width,
            maxWidth,
            minHeight,
            height,
            maxHeight,
            top,
            left,
            right,
            currentPanelType,
            tabOrder,
            isResizable,
            zIndex,
          },
        },
      };
    }

    case ACTIONS.SET_SIDEBAR_CONTENT_AUXILIARY_RESIZABLE_EDGE: {
      const {
        top, right, bottom, left,
      } = action.value;
      const { sidebarContentAuxiliary } = state.output;
      if (sidebarContentAuxiliary.resizableEdge.top === top
        && sidebarContentAuxiliary.resizableEdge.right === right
        && sidebarContentAuxiliary.resizableEdge.bottom === bottom
        && sidebarContentAuxiliary.resizableEdge.left === left) {
        return state;
      }
      return {
        ...state,
        output: {
          ...state.output,
          sidebarContentAuxiliary: {
            ...sidebarContentAuxiliary,
            resizableEdge: {
              top,
              right,
              bottom,
              left,
            },
          },
        },
      };
    }

    // SIDEBAR CONTENT
    case ACTIONS.SET_SIDEBAR_CONTENT_IS_OPEN: {
      const {
        sidebarContent,
        sidebarContentAuxiliary,
        sidebarNavigation,
      } = state.input;
      if (sidebarContent.isOpen === action.value) {
        return state;
      }

      // Enforce auxiliary sidebar close when the default one is closed
      const nextSidebarContentAuxiliary = (action.value === false && sidebarContentAuxiliary.isOpen)
        ? { ...sidebarContentAuxiliary, isOpen: false }
        : sidebarContentAuxiliary;

      return {
        ...state,
        input: {
          ...state.input,
          sidebarNavigation,
          sidebarContentAuxiliary: nextSidebarContentAuxiliary,
          sidebarContent: {
            ...sidebarContent,
            isOpen: action.value,
          },
        },
      };
    }
    case ACTIONS.SET_SIDEBAR_CONTENT_PANEL: {
      const { sidebarContent, sidebarContentAuxiliary } = state.input;
      const isMultiFunctionalModeActive = sidebarContentAuxiliary.isOpen;

      if (isMultiFunctionalModeActive) {
        if (sidebarContentAuxiliary.sidebarContentPanel === action.value) return state;
        return {
          ...state,
          input: {
            ...state.input,
            sidebarContentAuxiliary: {
              ...sidebarContentAuxiliary,
              sidebarContentPanel: action.value,
            },
          },
        };
      }

      if (sidebarContent.sidebarContentPanel === action.value) return state;
      return {
        ...state,
        input: {
          ...state.input,
          sidebarContent: {
            ...sidebarContent,
            sidebarContentPanel: action.value,
          },
        },
      };
    }
    case ACTIONS.SET_SIDEBAR_CONTENT_SIZE: {
      const {
        width,
        browserWidth,
        height,
        browserHeight,
      } = action.value;
      const { sidebarContent } = state.input;
      if (sidebarContent.width === width
        && sidebarContent.browserWidth === browserWidth
        && sidebarContent.height === height
        && sidebarContent.browserHeight === browserHeight) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          sidebarContent: {
            ...sidebarContent,
            width,
            browserWidth,
            height,
            browserHeight,
          },
        },
      };
    }
    case ACTIONS.SET_SIDEBAR_CONTENT_OUTPUT: {
      const {
        display,
        minWidth,
        width,
        maxWidth,
        minHeight,
        height,
        maxHeight,
        top,
        left,
        right,
        currentPanelType,
        tabOrder,
        isResizable,
        zIndex,
      } = action.value;
      const { sidebarContent } = state.output;
      if (sidebarContent.display === display
        && sidebarContent.minWidth === minWidth
        && sidebarContent.width === width
        && sidebarContent.maxWidth === maxWidth
        && sidebarContent.minHeight === minHeight
        && sidebarContent.height === height
        && sidebarContent.maxHeight === maxHeight
        && sidebarContent.top === top
        && sidebarContent.left === left
        && sidebarContent.right === right
        && sidebarContent.currentPanelType === currentPanelType
        && sidebarContent.tabOrder === tabOrder
        && sidebarContent.zIndex === zIndex
        && sidebarContent.isResizable === isResizable) {
        return state;
      }
      return {
        ...state,
        output: {
          ...state.output,
          sidebarContent: {
            ...sidebarContent,
            display,
            minWidth,
            width,
            maxWidth,
            minHeight,
            height,
            maxHeight,
            top,
            left,
            right,
            currentPanelType,
            tabOrder,
            isResizable,
            zIndex,
          },
        },
      };
    }
    case ACTIONS.SET_SIDEBAR_CONTENT_RESIZABLE_EDGE: {
      const {
        top, right, bottom, left,
      } = action.value;
      const { sidebarContent } = state.output;
      if (sidebarContent.resizableEdge.top === top
        && sidebarContent.resizableEdge.right === right
        && sidebarContent.resizableEdge.bottom === bottom
        && sidebarContent.resizableEdge.left === left) {
        return state;
      }
      return {
        ...state,
        output: {
          ...state.output,
          sidebarContent: {
            ...sidebarContent,
            resizableEdge: {
              top,
              right,
              bottom,
              left,
            },
          },
        },
      };
    }

    // MEDIA
    case ACTIONS.SET_MEDIA_AREA_SIZE: {
      const { width, height } = action.value;
      const { mediaArea } = state.output;
      if (mediaArea.width === width
        && mediaArea.height === height) {
        return state;
      }
      return {
        ...state,
        output: {
          ...state.output,
          mediaArea: {
            ...mediaArea,
            width,
            height,
          },
        },
      };
    }

    // WEBCAMS
    case ACTIONS.SET_NUM_CAMERAS: {
      const { cameraDock } = state.input;
      if (cameraDock.numCameras === action.value) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          cameraDock: {
            ...cameraDock,
            numCameras: action.value,
          },
        },
      };
    }
    case ACTIONS.SET_CAMERA_DOCK_IS_DRAGGING: {
      const { cameraDock } = state.input;
      if (cameraDock.isDragging === action.value) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          cameraDock: {
            ...cameraDock,
            isDragging: action.value,
          },
        },
      };
    }
    case ACTIONS.SET_CAMERA_DOCK_IS_RESIZING: {
      const { cameraDock } = state.input;
      const { value, isLocalChange = true } = action;
      if (cameraDock.isResizing === value) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          cameraDock: {
            ...cameraDock,
            isResizing: value,
            isLocalChange,
          },
        },
      };
    }
    case ACTIONS.SET_CAMERA_DOCK_POSITION: {
      const { cameraDock } = state.input;
      const { value, isLocalChange = true } = action;
      if (cameraDock.position === value) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          cameraDock: {
            ...cameraDock,
            position: value,
            isLocalChange,
          },
        },
      };
    }
    case ACTIONS.SET_CAMERA_DOCK_SIZE: {
      const { value, isLocalChange = true } = action;
      const {
        browserWidth, browserHeight,
      } = value;
      const { cameraDock } = state.input;
      const width = value.width ?? cameraDock.width;
      const height = value.height ?? cameraDock.height;
      if (cameraDock.width === width
        && cameraDock.height === height
        && cameraDock.browserWidth === browserWidth
        && cameraDock.browserHeight === browserHeight) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          cameraDock: {
            ...cameraDock,
            width,
            height,
            browserWidth,
            browserHeight,
            isLocalChange,
          },
        },
      };
    }
    case ACTIONS.SET_CAMERA_DOCK_OPTIMAL_GRID_SIZE: {
      const { width, height } = action.value;
      const { cameraDock } = state.input;
      const { cameraOptimalGridSize } = cameraDock;
      if (cameraOptimalGridSize.width === width
        && cameraOptimalGridSize.height === height) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          cameraDock: {
            ...cameraDock,
            cameraOptimalGridSize: {
              width,
              height,
            },
          },
        },
      };
    }
    case ACTIONS.SET_CAMERA_DOCK_OUTPUT: {
      const {
        display,
        position,
        minWidth,
        width,
        maxWidth,
        presenterMaxWidth,
        minHeight,
        height,
        maxHeight,
        top,
        left,
        right,
        tabOrder,
        isDraggable,
        resizableEdge,
        zIndex,
        focusedId,
        isLocalOnly = false,
      } = action.value;
      const { cameraDock } = state.output;
      const resolvedFocusedId = focusedId !== undefined
        ? focusedId
        : state.input.cameraDock.focusedId;
      if (cameraDock.display === display
        && cameraDock.position === position
        && cameraDock.minWidth === minWidth
        && cameraDock.width === width
        && cameraDock.maxWidth === maxWidth
        && cameraDock.presenterMaxWidth === presenterMaxWidth
        && cameraDock.minHeight === minHeight
        && cameraDock.height === height
        && cameraDock.maxHeight === maxHeight
        && cameraDock.top === top
        && cameraDock.left === left
        && cameraDock.right === right
        && cameraDock.tabOrder === tabOrder
        && cameraDock.isDraggable === isDraggable
        && cameraDock.zIndex === zIndex
        && areResizableEdgesEqual(cameraDock.resizableEdge, resizableEdge)
        && cameraDock.focusedId === resolvedFocusedId
        && cameraDock.isLocalOnly === isLocalOnly) {
        return state;
      }
      return {
        ...state,
        output: {
          ...state.output,
          cameraDock: {
            ...cameraDock,
            display,
            position,
            minWidth,
            width,
            maxWidth,
            presenterMaxWidth,
            minHeight,
            height,
            maxHeight,
            top,
            left,
            right,
            tabOrder,
            isDraggable,
            resizableEdge,
            zIndex,
            focusedId: resolvedFocusedId,
            isLocalOnly,
          },
        },
      };
    }
    case ACTIONS.SET_CAMERA_DOCK_IS_DRAGGABLE: {
      const { cameraDock } = state.output;
      if (cameraDock.isDraggable === action.value) {
        return state;
      }
      return {
        ...state,
        output: {
          ...state.output,
          cameraDock: {
            ...cameraDock,
            isDraggable: action.value,
          },
        },
      };
    }

    // WEBCAMS DROP AREAS
    case ACTIONS.SET_DROP_AREAS: {
      const { dropZoneAreas } = state.output;
      if (areDropAreasEqual(dropZoneAreas, action.value)) {
        return state;
      }
      return {
        ...state,
        output: {
          ...state.output,
          dropZoneAreas: action.value,
        },
      };
    }

    // PRESENTATION
    case ACTIONS.SET_PRESENTATION_CONTENT_UPDATED: {
      const { presentation } = state.input;
      return {
        ...state,
        input: {
          ...state.input,
          presentation: {
            ...presentation,
            contentUpdatedAt: Date.now(),
          },
        },
      };
    }
    case ACTIONS.SET_PRESENTATION_IS_OPEN: {
      const { presentation } = state.input;
      if (presentation.isOpen === action.value) {
        return state;
      }
      const { presentationAreaContentActions } = state;
      const lastIndex = presentationAreaContentActions.length - 1;
      const nextPresentationAreaContentActions = lastIndex >= 0
        ? [
          ...presentationAreaContentActions.slice(0, lastIndex),
          {
            ...presentationAreaContentActions[lastIndex],
            value: {
              ...presentationAreaContentActions[lastIndex].value,
              open: action.value,
            },
          },
        ]
        : presentationAreaContentActions;
      return {
        ...state,
        input: {
          ...state.input,
          presentation: {
            ...presentation,
            isOpen: action.value,
          },
        },
        presentationAreaContentActions: nextPresentationAreaContentActions,
      };
    }
    case ACTIONS.SET_PRESENTATION_SLIDES_LENGTH: {
      const { presentation } = state.input;
      if (presentation.slidesLength === action.value) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          presentation: {
            ...presentation,
            slidesLength: action.value,
          },
        },
      };
    }
    case ACTIONS.SET_PRESENTATION_NUM_CURRENT_SLIDE: {
      const { presentation } = state.input;
      if (presentation.currentSlide.num === action.value) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          presentation: {
            ...presentation,
            currentSlide: {
              ...presentation.currentSlide,
              num: action.value,
            },
          },
        },
      };
    }
    case ACTIONS.SET_PRESENTATION_CURRENT_SLIDE_SIZE: {
      const { width, height } = action.value;
      const { presentation } = state.input;
      const { currentSlide } = presentation;
      if (currentSlide.size.width === width
        && currentSlide.size.height === height) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          presentation: {
            ...presentation,
            currentSlide: {
              ...currentSlide,
              size: {
                width,
                height,
              },
            },
          },
        },
      };
    }
    case ACTIONS.SET_PRESENTATION_RESIZABLE_EDGE: {
      const {
        top, right, bottom, left,
      } = action.value;
      const { presentation } = state.output;
      const { resizableEdge } = presentation;
      if (resizableEdge.top === top
        && resizableEdge.right === right
        && resizableEdge.bottom === bottom
        && resizableEdge.left === left) {
        return state;
      }
      return {
        ...state,
        output: {
          ...state.output,
          presentation: {
            ...presentation,
            resizableEdge: {
              top,
              right,
              bottom,
              left,
            },
          },
        },
      };
    }
    case ACTIONS.SET_PRESENTATION_SIZE: {
      const {
        width, height, browserWidth, browserHeight,
      } = action.value;
      const { presentation } = state.input;
      if (presentation.width === width
        && presentation.height === height
        && presentation.browserWidth === browserWidth
        && presentation.browserHeight === browserHeight) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          presentation: {
            ...presentation,
            width,
            height,
            browserWidth,
            browserHeight,
          },
        },
      };
    }
    case ACTIONS.SET_PRESENTATION_OUTPUT: {
      const {
        display,
        minWidth,
        width,
        maxWidth,
        minHeight,
        height,
        maxHeight,
        top,
        left,
        right,
        tabOrder,
        isResizable,
        zIndex,
      } = action.value;
      const { presentation } = state.output;
      if (presentation.display === display
        && presentation.minWidth === minWidth
        && presentation.width === width
        && presentation.maxWidth === maxWidth
        && presentation.minHeight === minHeight
        && presentation.height === height
        && presentation.maxHeight === maxHeight
        && presentation.top === top
        && presentation.left === left
        && presentation.right === right
        && presentation.tabOrder === tabOrder
        && presentation.zIndex === zIndex
        && presentation.isResizable === isResizable) {
        return state;
      }
      return {
        ...state,
        output: {
          ...state.output,
          presentation: {
            ...presentation,
            display,
            minWidth,
            width,
            maxWidth,
            minHeight,
            height,
            maxHeight,
            top,
            left,
            right,
            tabOrder,
            isResizable,
            zIndex,
          },
        },
      };
    }

    // FULLSCREEN
    case ACTIONS.SET_FULLSCREEN_ELEMENT: {
      const { fullscreen } = state;
      if (fullscreen.element === action.value.element
        && fullscreen.group === action.value.group) {
        return state;
      }
      return {
        ...state,
        fullscreen: {
          element: action.value.element,
          group: action.value.group,
        },
      };
    }

    // SCREEN SHARE
    case ACTIONS.SET_HAS_SCREEN_SHARE: {
      const { screenShare } = state.input;
      if (screenShare.hasScreenShare === action.value) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          screenShare: {
            ...screenShare,
            hasScreenShare: action.value,
          },
        },
      };
    }
    case ACTIONS.SET_SCREEN_SHARE_SIZE: {
      const {
        width, height, browserWidth, browserHeight,
      } = action.value;
      const { screenShare } = state.input;
      if (screenShare.width === width
        && screenShare.height === height
        && screenShare.browserWidth === browserWidth
        && screenShare.browserHeight === browserHeight) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          screenShare: {
            ...screenShare,
            width,
            height,
            browserWidth,
            browserHeight,
          },
        },
      };
    }
    case ACTIONS.SET_SCREEN_SHARE_OUTPUT: {
      const {
        width,
        height,
        top,
        left,
        right,
        zIndex,
      } = action.value;
      const { screenShare } = state.output;
      if (screenShare.width === width
        && screenShare.height === height
        && screenShare.top === top
        && screenShare.left === left
        && screenShare.right === right
        && screenShare.zIndex === zIndex) {
        return state;
      }
      return {
        ...state,
        output: {
          ...state.output,
          screenShare: {
            ...screenShare,
            width,
            height,
            top,
            left,
            right,
            zIndex,
          },
        },
      };
    }

    // EXTERNAL VIDEO
    case ACTIONS.SET_HAS_EXTERNAL_VIDEO: {
      const { externalVideo } = state.input;
      if (externalVideo?.hasExternalVideo === action.value) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          externalVideo: {
            ...externalVideo,
            hasExternalVideo: action.value,
          },
        },
      };
    }
    case ACTIONS.SET_EXTERNAL_VIDEO_SIZE: {
      const {
        width, height, browserWidth, browserHeight,
      } = action.value;
      const { externalVideo } = state.input;
      if (externalVideo.width === width
        && externalVideo.height === height
        && externalVideo.browserWidth === browserWidth
        && externalVideo.browserHeight === browserHeight) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          externalVideo: {
            ...externalVideo,
            width,
            height,
            browserWidth,
            browserHeight,
          },
        },
      };
    }
    case ACTIONS.SET_EXTERNAL_VIDEO_OUTPUT: {
      const {
        width,
        height,
        top,
        left,
        right,
        display,
      } = action.value;
      const { externalVideo } = state.output;
      if (externalVideo.width === width
        && externalVideo.height === height
        && externalVideo.top === top
        && externalVideo.left === left
        && externalVideo.right === right
        && externalVideo.display === display) {
        return state;
      }
      return {
        ...state,
        output: {
          ...state.output,
          externalVideo: {
            ...externalVideo,
            width,
            height,
            top,
            left,
            right,
            display,
          },
        },
      };
    }

    // LAYOUT TYPE MANAGEMENT
    case ACTIONS.SET_LAYOUT_LOADING: {
      const { layoutLoading } = state;
      if (layoutLoading === action.value) {
        return state;
      }
      return {
        ...state,
        layoutLoading: action.value,
      };
    }

    // GENERIC COMPONENT
    case ACTIONS.SET_HAS_GENERIC_CONTENT: {
      const { genericMainContent } = state.input;
      if (genericMainContent.genericContentId === action.value) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          genericMainContent: {
            ...genericMainContent,
            genericContentId: action.value,
          },
        },
      };
    }

    case ACTIONS.SET_GENERIC_CONTENT_OUTPUT: {
      const {
        width,
        height,
        top,
        left,
        right,
      } = action.value;
      const { genericMainContent } = state.output;
      if (genericMainContent.width === width
        && genericMainContent.height === height
        && genericMainContent.top === top
        && genericMainContent.left === left
        && genericMainContent.right === right) {
        return state;
      }
      return {
        ...state,
        output: {
          ...state.output,
          genericMainContent: {
            ...genericMainContent,
            width,
            height,
            top,
            left,
            right,
          },
        },
      };
    }

    // NOTES
    case ACTIONS.SET_SHARED_NOTES_OUTPUT: {
      const {
        width,
        height,
        top,
        left,
        right,
      } = action.value;
      const { sharedNotes } = state.output;
      if (sharedNotes.width === width
        && sharedNotes.height === height
        && sharedNotes.top === top
        && sharedNotes.left === left
        && sharedNotes.right === right) {
        return state;
      }
      return {
        ...state,
        output: {
          ...state.output,
          sharedNotes: {
            ...sharedNotes,
            width,
            height,
            top,
            left,
            right,
          },
        },
      };
    }
    case ACTIONS.SET_NOTES_IS_PINNED: {
      const { sharedNotes } = state.input;
      if (sharedNotes.isPinned === action.value) {
        return state;
      }
      return {
        ...state,
        input: {
          ...state.input,
          sharedNotes: {
            ...sharedNotes,
            isPinned: action.value,
          },
        },
      };
    }
    case ACTIONS.SET_PILE_CONTENT_FOR_PRESENTATION_AREA: {
      const { presentationAreaContentActions } = state;
      if (action.value.open) {
        const nextPresentationAreaContentActions = presentationAreaContentActions.slice();
        const { replacesGenericContentId, ...value } = action.value;
        const replacedIndex = replacesGenericContentId
          ? nextPresentationAreaContentActions.findIndex((p) => (
            p.value.content === PRESENTATION_AREA.GENERIC_CONTENT
            && p.value.genericContentId === replacesGenericContentId
          ))
          : -1;
        if (replacedIndex !== -1) {
          nextPresentationAreaContentActions.splice(replacedIndex, 1, { ...action, value });
          // The pile keeps its shape, so nothing re-derives the area: point it at the new item
          const { genericMainContent } = state.input;
          if (genericMainContent.genericContentId === replacesGenericContentId) {
            return {
              ...state,
              presentationAreaContentActions: nextPresentationAreaContentActions,
              input: {
                ...state.input,
                genericMainContent: {
                  ...genericMainContent,
                  genericContentId: value.genericContentId,
                },
              },
            };
          }
        } else if (value.content === PRESENTATION_AREA.GENERIC_CONTENT) {
          // Plugin content goes under the core content on top (screenshare, external video,
          // pinned notes) and shows once that content stops. For a new share, the presenter's
          // client stops it. Content restored after a reload, or seen by a late joiner, must
          // not cover what everyone else sees.
          let index = nextPresentationAreaContentActions.length;
          while (index > 0 && ![
            PRESENTATION_AREA.GENERIC_CONTENT,
            PRESENTATION_AREA.WHITEBOARD_OPEN,
          ].includes(nextPresentationAreaContentActions[index - 1].value.content)) {
            index -= 1;
          }
          nextPresentationAreaContentActions.splice(index, 0, { ...action, value });
        } else {
          nextPresentationAreaContentActions.push({ ...action, value });
        }
        return {
          ...state,
          presentationAreaContentActions: nextPresentationAreaContentActions,
        };
      }

      const indexesOfOpenedContent = presentationAreaContentActions.reduce((indexes, p, index) => {
        if (action.value.content === PRESENTATION_AREA.GENERIC_CONTENT) {
          // Not filtered by open: minimizing the presentation area marks its top
          // item as closed, and that item must still go away when the plugin removes it
          if (
            p.value.content === action.value.content
            && p.value.genericContentId === action.value.genericContentId
          ) {
            indexes.push(index);
          }
        } else if (p.value.content === action.value.content) {
          indexes.push(index);
        }
        return indexes;
      }, []);

      if (indexesOfOpenedContent.length === 0) {
        return state;
      }

      const nextPresentationAreaContentActions = presentationAreaContentActions.slice();
      indexesOfOpenedContent.reverse().forEach((index) => {
        nextPresentationAreaContentActions.splice(index, 1);
      });

      return {
        ...state,
        presentationAreaContentActions: nextPresentationAreaContentActions,
      };
    }
    default: {
      throw new Error('Unexpected action');
    }
  }
};

const updatePresentationAreaContent = (
  layoutContextState,
  previousLayoutType,
  previousPresentationAreaContentActions,
  layoutContextDispatch,
  isPresentationEnabled,
  followerPresentationOpen,
) => {
  const { layoutType } = layoutContextState;
  const { sidebarContent, sidebarContentAuxiliary, sharedNotes } = layoutContextState.input;
  const {
    presentationAreaContentActions: currentPresentationAreaContentActions,
  } = layoutContextState;
  const hasPresentationContentChanged = presentationContentHasChanges(
    currentPresentationAreaContentActions,
    previousPresentationAreaContentActions.current,
    layoutType,
    previousLayoutType,
  );
  if (hasPresentationContentChanged) {
    // eslint-disable-next-line no-param-reassign
    previousPresentationAreaContentActions.current = clone(currentPresentationAreaContentActions);
    const lastIndex = currentPresentationAreaContentActions.length - 1;
    const lastPresentationContentInPile = clone(currentPresentationAreaContentActions[lastIndex]);
    let shouldOpenPresentation = true;
    switch (lastPresentationContentInPile.value.content) {
      case PRESENTATION_AREA.GENERIC_CONTENT: {
        layoutContextDispatch({
          type: ACTIONS.SET_NOTES_IS_PINNED,
          value: !lastPresentationContentInPile.value.open,
        });
        layoutContextDispatch({
          type: ACTIONS.SET_HAS_GENERIC_CONTENT,
          value: lastPresentationContentInPile.value.genericContentId,
        });
        break;
      }
      case PRESENTATION_AREA.PINNED_NOTES: {
        if (
          (sidebarContent.isOpen || !isPresentationEnabled)
          && ((
            sidebarContent.sidebarContentPanel === PANELS.SHARED_NOTES
          )
            || !isPresentationEnabled)
        ) {
          layoutContextDispatch({
            type: ACTIONS.SET_SIDEBAR_CONTENT_IS_OPEN,
            value: false,
          });
          layoutContextDispatch({
            type: ACTIONS.SET_SIDEBAR_CONTENT_PANEL,
            value: PANELS.NONE,
          });
        }
        if (
          (sidebarContentAuxiliary.isOpen || !isPresentationEnabled)
          && (sidebarContentAuxiliary.sidebarContentPanel === PANELS.SHARED_NOTES
            || !isPresentationEnabled)
        ) {
          layoutContextDispatch({
            type: ACTIONS.SET_SIDEBAR_CONTENT_AUXILIARY_IS_OPEN,
            value: false,
          });
          layoutContextDispatch({
            type: ACTIONS.SET_SIDEBAR_CONTENT_AUXILIARY_PANEL,
            value: PANELS.NONE,
          });
        }

        layoutContextDispatch({
          type: ACTIONS.SET_HAS_GENERIC_CONTENT,
          value: undefined,
        });
        layoutContextDispatch({
          type: ACTIONS.SET_NOTES_IS_PINNED,
          value: sharedNotes.isPinned,
        });
        break;
      }
      case PRESENTATION_AREA.EXTERNAL_VIDEO: {
        layoutContextDispatch({
          type: ACTIONS.SET_HAS_GENERIC_CONTENT,
          value: undefined,
        });
        layoutContextDispatch({
          type: ACTIONS.SET_NOTES_IS_PINNED,
          value: !lastPresentationContentInPile.value.open,
        });
        layoutContextDispatch({
          type: ACTIONS.SET_HAS_EXTERNAL_VIDEO,
          value: lastPresentationContentInPile.value.open,
        });
        break;
      }
      case PRESENTATION_AREA.SCREEN_SHARE: {
        layoutContextDispatch({
          type: ACTIONS.SET_HAS_GENERIC_CONTENT,
          value: undefined,
        });
        layoutContextDispatch({
          type: ACTIONS.SET_NOTES_IS_PINNED,
          value: !lastPresentationContentInPile.value.open,
        });
        layoutContextDispatch({
          type: ACTIONS.SET_HAS_SCREEN_SHARE,
          value: lastPresentationContentInPile.value.open,
        });
        break;
      }
      case PRESENTATION_AREA.WHITEBOARD_OPEN: {
        layoutContextDispatch({
          type: ACTIONS.SET_HAS_SCREEN_SHARE,
          value: !lastPresentationContentInPile.value.open,
        });
        layoutContextDispatch({
          type: ACTIONS.SET_HAS_EXTERNAL_VIDEO,
          value: !lastPresentationContentInPile.value.open,
        });
        layoutContextDispatch({
          type: ACTIONS.SET_HAS_GENERIC_CONTENT,
          value: undefined,
        });
        layoutContextDispatch({
          type: ACTIONS.SET_NOTES_IS_PINNED,
          value: !lastPresentationContentInPile.value.open,
        });
        // The pop back to the whiteboard is a shared transition, driven by
        // meeting state on every client at once. Followers of a synchronized
        // layout restore to the meeting presentation state (mirroring
        // replicatePresentationState) so they land on the same view as the
        // presenter, instead of on their own local memory.
        if (typeof followerPresentationOpen === 'boolean') {
          shouldOpenPresentation = followerPresentationOpen;
          Session.setItem('presentationLastState', followerPresentationOpen);
        } else {
          shouldOpenPresentation = Session.getItem('presentationLastState');
        }
        break;
      }
      default:
        break;
    }
    if (typeof shouldOpenPresentation !== 'boolean') return;
    layoutContextDispatch({
      type: ACTIONS.SET_PRESENTATION_IS_OPEN,
      value: shouldOpenPresentation,
    });
    layoutContextDispatch({
      type: ACTIONS.SET_PRESENTATION_CONTENT_UPDATED,
    });
  }
};

const LayoutContextProvider = (props) => {
  const previousPresentationAreaContentActions = useRef(
    [{
      type: ACTIONS.SET_PILE_CONTENT_FOR_PRESENTATION_AREA,
      value: {
        content: PRESENTATION_AREA.WHITEBOARD_OPEN,
        open: true,
      },
    }],
  );

  const { data: currentMeeting } = useMeeting(projectMeetingForLayout);

  const isSharedNotesPinned = currentMeeting?.componentsFlags?.isSharedNotesPinned;

  const { data: currentUser } = useCurrentUser((user) => ({
    presenter: user.presenter,
  }));
  const { selectedLayout } = useSettings(SETTINGS.LAYOUT);

  const meetingLayout = currentMeeting?.layout;
  const notInitialLayoutValues = !!meetingLayout?.setByUserId
    && meetingLayout.setByUserId !== 'system';
  const layoutReplicatesPresentationState = !!LAYOUTS_SYNC[selectedLayout]
    ?.[SYNC.REPLICATE_ELEMENTS]?.includes(LAYOUT_ELEMENTS.PRESENTATION_STATE);
  const followerPresentationOpen = (
    !currentUser?.presenter && notInitialLayoutValues && layoutReplicatesPresentationState
  ) ? !meetingLayout.presentationMinimized : undefined;

  const [layoutContextState, rawLayoutContextDispatch] = useReducer(reducer, initState);
  // Motion: discrete layout changes go through a View Transition.
  const layoutStateRef = useRef(layoutContextState);
  layoutStateRef.current = layoutContextState;
  const layoutContextDispatch = useMemo(
    () => wrapLayoutDispatch(rawLayoutContextDispatch, () => layoutStateRef.current),
    [rawLayoutContextDispatch],
  );
  const isPresentationEnabled = useIsPresentationEnabled();
  const { children } = props;
  const { layoutType } = layoutContextState;
  const previousLayoutType = usePrevious(layoutType);

  useEffect(() => {
    const currentPile = layoutContextState.presentationAreaContentActions;
    const previousPile = previousPresentationAreaContentActions.current;
    const top = (pile) => pile[pile.length - 1]?.value;
    if (
      currentPile.length !== previousPile.length
      // A plugin replacing its generic content in a single render keeps the pile size
      || top(currentPile)?.genericContentId !== top(previousPile)?.genericContentId
      // So does one content replacing another (e.g. an external video unpinning the notes)
      || top(currentPile)?.content !== top(previousPile)?.content
    ) {
      updatePresentationAreaContent(
        layoutContextState,
        previousLayoutType,
        previousPresentationAreaContentActions,
        layoutContextDispatch,
        isPresentationEnabled,
        followerPresentationOpen,
      );
    }
  }, [layoutContextState.presentationAreaContentActions, isPresentationEnabled]);
  useEffect(() => {
    if (typeof isSharedNotesPinned === 'boolean') {
      layoutContextDispatch({
        type: ACTIONS.SET_NOTES_IS_PINNED,
        value: isSharedNotesPinned,
      });
      layoutContextDispatch({
        type: ACTIONS.SET_PILE_CONTENT_FOR_PRESENTATION_AREA,
        value: {
          content: PRESENTATION_AREA.PINNED_NOTES,
          open: isSharedNotesPinned,
        },
      });
    }
  }, [isSharedNotesPinned]);
  useUpdatePresentationAreaContentForPlugin(layoutContextState);
  const contextValue = useMemo(
    () => [layoutContextState, layoutContextDispatch],
    [layoutContextState],
  );
  return (
    <LayoutContextSelector.Provider value={contextValue}>
      {children}
    </LayoutContextSelector.Provider>
  );
};
LayoutContextProvider.propTypes = providerPropTypes;

const layoutSelect = (
  selector,
) => useContextSelector(LayoutContextSelector, (layout) => selector(layout[0]));
const layoutSelectInput = (
  selector,
) => useContextSelector(LayoutContextSelector, (layout) => selector(layout[0].input));
const layoutSelectOutput = (
  selector,
) => useContextSelector(LayoutContextSelector, (layout) => selector(layout[0].output));
const layoutDispatch = () => useContextSelector(LayoutContextSelector, (layout) => layout[1]);

export {
  LayoutContextProvider,
  layoutSelect,
  layoutSelectInput,
  layoutSelectOutput,
  layoutDispatch,
};
