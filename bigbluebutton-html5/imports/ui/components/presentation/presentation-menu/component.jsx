import React, { useState, useEffect, useRef } from 'react';
import PropTypes from 'prop-types';
import { defineMessages, injectIntl } from 'react-intl';
import { toast } from 'react-toastify';
import { UI_DATA_GETTER_SUBSCRIBED } from 'bigbluebutton-html-plugin-sdk/dist/cjs/ui-data/getters/consts';
import * as PluginSdk from 'bigbluebutton-html-plugin-sdk';
import logger from '/imports/startup/client/logger';
import {
  PresentationDropdownItemType,
} from 'bigbluebutton-html-plugin-sdk/dist/cjs/extensible-areas/presentation-dropdown-item/enums';
import ConfirmationModal from '/imports/ui/components/common/modal/confirmation/component';
import Styled from './styles';
import BBBMenu from '/imports/ui/components/common/menu/component';
import TooltipContainer from '/imports/ui/components/common/tooltip/container';
import { ACTIONS } from '/imports/ui/components/layout/enums';
import deviceInfo from '/imports/utils/deviceInfo';
import browserInfo from '/imports/utils/browserInfo';
import { getSettingsSingletonInstance } from '/imports/ui/services/settings';
import SvgIcon from '/imports/ui/components/common/icon-svg/component';
import { useModalRegistration } from '/imports/ui/core/singletons/modalController';

const intlMessages = defineMessages({
  downloading: {
    id: 'app.presentation.options.downloading',
    description: 'Downloading label',
    defaultMessage: 'Downloading...',
  },
  downloaded: {
    id: 'app.presentation.options.downloaded',
    description: 'Downloaded label',
    defaultMessage: 'Current presentation was downloaded',
  },
  downloadFailed: {
    id: 'app.presentation.options.downloadFailed',
    description: 'Downloaded failed label',
    defaultMessage: 'Could not download current presentation',
  },
  fullscreenLabel: {
    id: 'app.presentation.options.fullscreen',
    description: 'Fullscreen label',
    defaultMessage: 'Fullscreen',
  },
  exitFullscreenLabel: {
    id: 'app.presentation.options.exitFullscreen',
    description: 'Exit fullscreen label',
    defaultMessage: 'Exit fullscreen',
  },
  minimizePresentationLabel: {
    id: 'app.presentation.options.minimize',
    description: 'Minimize presentation label',
    defaultMessage: 'Minimize',
  },
  optionsLabel: {
    id: 'app.presentation.options.label',
    description: 'Whiteboard options button label',
    defaultMessage: 'Whiteboard options',
  },
  snapshotLabel: {
    id: 'app.presentation.options.snapshot',
    description: 'Snapshot of current slide label',
    defaultMessage: 'Snapshot of current slide',
  },
  whiteboardLabel: {
    id: 'app.shortcut-help.whiteboard',
    description: 'used for aria whiteboard options button label',
    defaultMessage: 'Whiteboard',
  },
  hideToolsDesc: {
    id: 'app.presentation.presentationToolbar.hideToolsDesc',
    description: 'Hide toolbar label',
  },
  showToolsDesc: {
    id: 'app.presentation.presentationToolbar.showToolsDesc',
    description: 'Show toolbar label',
  },
  clearAnnotationsTitle: {
    id: 'app.presentation.modal.clearAnnotationsTitle',
    description: 'Title of clear annotations modal',
  },
  clearAnnotationsDescription: {
    id: 'app.presentation.modal.modClearAnnotationsDesc',
    description: 'Description of clear annotations modal for presenter and moderator',
  },
  viewerClearAnnotationsDescription: {
    id: 'app.presentation.modal.viewerClearAnnotationsDesc',
    description: 'Description of clear annotations modal for viewers',
  },
  clearAnnotationsCancelLabel: {
    id: 'app.presentation.modal.clearAnnotationsCancelLabel',
    description: 'Label for the cancel button',
  },
  clearAnnotationsConfirmLabel: {
    id: 'app.presentation.modal.clearAnnotationsConfirmLabel',
    description: 'Label for the confirm button',
  },
});

const propTypes = {
  intl: PropTypes.shape({
    formatMessage: PropTypes.func.isRequired,
  }).isRequired,
  allowSnapshotOfCurrentSlide: PropTypes.bool,
  handleToggleFullscreen: PropTypes.func.isRequired,
  isFullscreen: PropTypes.bool,
  elementName: PropTypes.string,
  fullscreenRef: PropTypes.instanceOf(Element),
  meetingName: PropTypes.string,
  isIphone: PropTypes.bool,
  elementId: PropTypes.string,
  elementGroup: PropTypes.string,
  currentElement: PropTypes.string,
  currentGroup: PropTypes.string,
  layoutContextDispatch: PropTypes.func.isRequired,
  isRTL: PropTypes.bool,
  // The whiteboard's engine handle (DESIGN.md 4.3)
  engineHandle: PropTypes.shape({
    clearPage: PropTypes.func.isRequired,
    exportSnapshotPng: PropTypes.func.isRequired,
  }),
  presentationDropdownItems: PropTypes.arrayOf(PropTypes.shape({
    id: PropTypes.string,
    type: PropTypes.string,
  })).isRequired,
};

const PresentationMenu = (props) => {
  const Settings = getSettingsSingletonInstance();
  const {
    intl,
    isFullscreen = false,
    elementId = '',
    elementName = '',
    elementGroup = '',
    currentElement = '',
    currentGroup = '',
    fullscreenRef = null,
    engineHandle = null,
    handleToggleFullscreen,
    layoutContextDispatch,
    meetingName = '',
    isIphone = false,
    isRTL = Settings.application.isRTL,
    isToolbarVisible,
    setIsToolbarVisible,
    allowSnapshotOfCurrentSlide = false,
    presentationDropdownItems,
    currentUser,
    whiteboardId,
    hasWBAccess,
  } = props;

  const [state, setState] = useState({
    hasError: false,
    loading: false,
  });

  // The whiteboard renders the slide and the drawings itself.
  const extractSlideContentToImage = async () => {
    if (!engineHandle) throw new Error('The whiteboard is not ready');
    return engineHandle.exportSnapshotPng();
  };

  useEffect(() => {
    const updateUiDataHookPCurrentWhiteboardSVGWithAnnotationsForPlugin = async () => {
      try {
        const data = await extractSlideContentToImage();
        window.dispatchEvent(new CustomEvent(
          PluginSdk.PresentationWhiteboardUiDataNames.CURRENT_PAGE_SNAPSHOT, {
            detail: {
              base64Png: data,
            },
          },
        ));
      } catch (e) {
        logger.error({
          logCode: 'plugin_ui_data_getter_error',
          extraInfo: {
            uiDataGetter:
              PluginSdk.PresentationWhiteboardUiDataNames.CURRENT_PAGE_SNAPSHOT,
          },
        }, `UI data getter failed to fetch [${PluginSdk.PresentationWhiteboardUiDataNames.CURRENT_PAGE_SNAPSHOT}]: ${e}`);
      }
    };

    window.addEventListener(
      `${UI_DATA_GETTER_SUBSCRIBED}-${PluginSdk.PresentationWhiteboardUiDataNames.CURRENT_PAGE_SNAPSHOT}`,
      updateUiDataHookPCurrentWhiteboardSVGWithAnnotationsForPlugin,
    );
    return () => {
      window.removeEventListener(
        `${UI_DATA_GETTER_SUBSCRIBED}-${PluginSdk.PresentationWhiteboardUiDataNames.CURRENT_PAGE_SNAPSHOT}`,
        updateUiDataHookPCurrentWhiteboardSVGWithAnnotationsForPlugin,
      );
    };
  }, [engineHandle, whiteboardId]);
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const toastId = useRef('presentation-menu-toast');
  const dropdownRef = useRef(null);

  const {
    isOpen: isClearModalOpen,
    open: openIsClearModal,
    close: closeIsClearModal,
  } = useModalRegistration({
    id: 'clearAnnotationsModal',
    priority: 'low',
  });

  const setIsClearModalOpen = (open) => {
    if (open) {
      openIsClearModal();
    } else {
      closeIsClearModal();
    }
  };

  const formattedLabel = (fullscreen) => (fullscreen
    ? intl.formatMessage(intlMessages.exitFullscreenLabel)
    : intl.formatMessage(intlMessages.fullscreenLabel)
  );

  const formattedVisibilityLabel = (visible) => (visible
    ? intl.formatMessage(intlMessages.hideToolsDesc)
    : intl.formatMessage(intlMessages.showToolsDesc)
  );

  function renderToastContent() {
    const { loading, hasError } = state;

    let icon = loading ? 'blank' : 'check';
    if (hasError) icon = 'circle_close';

    return (
      <Styled.Line>
        <Styled.ToastText>
          <span>
            {loading && !hasError && intl.formatMessage(intlMessages.downloading)}
            {!loading && !hasError && intl.formatMessage(intlMessages.downloaded)}
            {!loading && hasError && intl.formatMessage(intlMessages.downloadFailed)}
          </span>
        </Styled.ToastText>
        <Styled.StatusIcon>
          <Styled.ToastIcon
            done={!loading && !hasError}
            error={hasError}
            loading={loading}
            iconName={icon}
          />
        </Styled.StatusIcon>
      </Styled.Line>
    );
  }

  function getAvailableOptions() {
    const menuItems = [];

    if (!isIphone) {
      menuItems.push(
        {
          key: 'list-item-fullscreen',
          dataTest: 'presentationFullscreen',
          label: formattedLabel(isFullscreen),
          icon: isFullscreen ? 'exit_fullscreen' : 'fullscreen',
          onClick: () => {
            handleToggleFullscreen(fullscreenRef);
            const newElement = (elementId === currentElement) ? '' : elementId;
            const newGroup = (elementGroup === currentGroup) ? '' : elementGroup;

            layoutContextDispatch({
              type: ACTIONS.SET_FULLSCREEN_ELEMENT,
              value: {
                element: newElement,
                group: newGroup,
              },
            });
          },
        },
      );
    }

    const { isIos } = deviceInfo;
    const { isSafari } = browserInfo;

    if (allowSnapshotOfCurrentSlide) {
      menuItems.push(
        {
          key: 'list-item-screenshot',
          label: intl.formatMessage(intlMessages.snapshotLabel),
          dataTest: 'presentationSnapshot',
          className: 'bbb-menu__item--snapshot',
          icon: 'video',
          onClick: async () => {
            setState({
              loading: true,
              hasError: false,
            });

            toast(renderToastContent(), {
              hideProgressBar: true,
              autoClose: false,
              newestOnTop: true,
              closeOnClick: true,
              toastId: toastId.current,
            });
            try {
              const data = await extractSlideContentToImage();
              const fileName = (isIos || isSafari)
                ? `${elementName}_${meetingName}_${new Date().toISOString()}.svg`
                : `${elementName}_${meetingName}_${new Date().toISOString()}.png`;
              const anchor = document.createElement('a');
              anchor.href = data;
              anchor.setAttribute(
                'download',
                fileName,
              );
              anchor.click();

              setState({
                loading: false,
                hasError: false,
              });
            } catch (e) {
              setState({
                loading: false,
                hasError: true,
              });

              logger.warn({
                logCode: 'presentation_snapshot_error',
                extraInfo: e,
              });
            }
          },
        },
      );
    }

    const showVisibilityOption = currentUser?.presenter || hasWBAccess;

    if (showVisibilityOption) {
      menuItems.push(
        {
          key: 'list-item-toolvisibility',
          dataTest: 'toolVisibility',
          className: 'bbb-menu__item--toolbar-visibility',
          label: formattedVisibilityLabel(isToolbarVisible),
          icon: isToolbarVisible ? 'close' : 'pen_tool',
          onClick: () => {
            setIsToolbarVisible(!isToolbarVisible);
          },
        },
      );

      menuItems.push(
        {
          key: 'list-item-clear-annotations',
          dataTest: 'clearAnnotations',
          label: intl.formatMessage(intlMessages.clearAnnotationsTitle),
          icon: 'delete',
          onClick: () => {
            setIsClearModalOpen(true);
          },
        },
      );
    }

    presentationDropdownItems.forEach((item, index) => {
      switch (item.type) {
        case PresentationDropdownItemType.OPTION:
          menuItems.push({
            key: `${item.id}-${index}`,
            label: item.label,
            icon: item.icon,
            onClick: item.onClick,
            dataTest: item.dataTest,
          });
          break;
        case PresentationDropdownItemType.SEPARATOR:
          menuItems.push({
            key: `${item.id}-${index}`,
            isSeparator: true,
            dataTest: item.dataTest,
          });
          break;
        default:
          break;
      }
    });

    return menuItems;
  }

  useEffect(() => {
    if (toast.isActive(toastId.current)) {
      toast.update(toastId.current, {
        render: renderToastContent(),
        hideProgressBar: state.loading,
        autoClose: state.loading ? false : 3000,
        newestOnTop: true,
        closeOnClick: true,
      });
    }

    if (dropdownRef.current) {
      document.activeElement.blur();
      dropdownRef.current.focus();
    }
  });

  const options = getAvailableOptions();

  if (options.length === 0) return null;

  return (
    <>
      <Styled.Right id="WhiteboardOptionButton">
        <BBBMenu
          trigger={(
            <TooltipContainer title={intl.formatMessage(intlMessages.optionsLabel)}>
              <Styled.DropdownButton
                state={isDropdownOpen ? 'open' : 'closed'}
                aria-label={`${intl.formatMessage(intlMessages.whiteboardLabel)} ${intl.formatMessage(intlMessages.optionsLabel)}`}
                data-test="whiteboardOptionsButton"
                data-state={isDropdownOpen ? 'open' : 'closed'}
                onClick={() => {
                  setIsDropdownOpen((isOpen) => !isOpen);
                }}
              >
                <SvgIcon iconName="whiteboardOptions" />
              </Styled.DropdownButton>
            </TooltipContainer>
          )}
          opts={{
            id: 'presentation-dropdown-menu',
            keepMounted: true,
            transitionDuration: 0,
            elevation: 3,
            getcontentanchorel: null,
            fullwidth: 'true',
            anchorOrigin: { vertical: 'bottom', horizontal: isRTL ? 'right' : 'left' },
            transformOrigin: { vertical: 'top', horizontal: isRTL ? 'right' : 'left' },
            container: fullscreenRef,
          }}
          actions={options}
        />
      </Styled.Right>

      <ConfirmationModal
        intl={intl}
        isOpen={isClearModalOpen}
        onRequestClose={() => setIsClearModalOpen(false)}
        onConfirm={() => {
          // The whiteboard server deletes what this user may delete (DESIGN.md 6.2, clearPage).
          engineHandle?.clearPage();
          setIsClearModalOpen(false);
        }}
        priority="0"
        title={intl.formatMessage(intlMessages.clearAnnotationsTitle)}
        description={(currentUser?.presenter || currentUser.isModerator)
          ? intl.formatMessage(intlMessages.clearAnnotationsDescription)
          : intl.formatMessage(intlMessages.viewerClearAnnotationsDescription)}
        confirmButtonLabel={intl.formatMessage(intlMessages.clearAnnotationsConfirmLabel)}
        cancelButtonLabel={intl.formatMessage(intlMessages.clearAnnotationsCancelLabel)}
        setIsOpen={setIsClearModalOpen}
      />
    </>
  );
};

PresentationMenu.propTypes = propTypes;

export default injectIntl(PresentationMenu);
