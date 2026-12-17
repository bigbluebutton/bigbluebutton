import React, { useState, useEffect, useRef } from 'react';
import PropTypes from 'prop-types';
import { defineMessages, injectIntl } from 'react-intl';
import { toPng, toSvg } from 'html-to-image';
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
import {
  HUNDRED_PERCENT,
  MAX_PERCENT,
  MIN_PERCENT,
  STEP,
} from '/imports/utils/slideCalcUtils';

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
  zoomInLabel: {
    id: 'app.presentation.presentationToolbar.zoomInLabel',
    description: 'Zoom in label',
  },
  zoomOutLabel: {
    id: 'app.presentation.presentationToolbar.zoomOutLabel',
    description: 'Zoom out label',
  },
  zoomReset: {
    id: 'app.presentation.presentationToolbar.zoomReset',
    description: 'Reset zoom label',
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
  tldrawAPI: PropTypes.shape({
    getSvg: PropTypes.func.isRequired,
    getCurrentPageShapes: PropTypes.func.isRequired,
  }),
  presentationDropdownItems: PropTypes.arrayOf(PropTypes.shape({
    id: PropTypes.string,
    type: PropTypes.string,
  })).isRequired,
  amIPresenter: PropTypes.bool.isRequired,
  isToolbarCompact: PropTypes.bool.isRequired,
  isInfiniteWhiteboard: PropTypes.bool,
  zoom: PropTypes.number.isRequired,
  zoomChanger: PropTypes.func.isRequired,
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
    tldrawAPI = null,
    handleToggleFullscreen,
    layoutContextDispatch,
    meetingName = '',
    isIphone = false,
    isRTL = Settings.application.isRTL,
    isToolbarVisible,
    setIsToolbarVisible,
    allowSnapshotOfCurrentSlide = false,
    presentationDropdownItems,
    slideNum,
    currentUser,
    whiteboardId,
    persistShape,
    hasWBAccess,
    amIPresenter,
    isToolbarCompact,
    isInfiniteWhiteboard = false,
    zoom,
    zoomChanger,
  } = props;

  const [state, setState] = useState({
    hasError: false,
    loading: false,
  });

  const extractSlideContentToImage = async () => {
    const { isIos } = deviceInfo;
    const { isSafari } = browserInfo;
    const backgroundShape = tldrawAPI.getCurrentPageShapes().find((s) => s.id === `shape:BG-${slideNum}`);
    const shapes = tldrawAPI.getCurrentPageShapes();
    const pollShape = shapes.find((shape) => shape.type === 'poll');
    const svgElem = await tldrawAPI.getSvg(
      shapes
        .filter((shape) => shape.type !== 'poll')
        .map((shape) => shape.id),
    );
    svgElem.setAttribute('width', backgroundShape.props.w);
    svgElem.setAttribute('height', backgroundShape.props.h);
    svgElem.setAttribute('viewBox', `1 1 ${backgroundShape.props.w} ${backgroundShape.props.h}`);
    if (pollShape) {
      const pollShapeElement = document.getElementById(pollShape.id);
      const pollShapeSvg = await toSvg(pollShapeElement);
      const pollShapeImage = document.createElementNS('http://www.w3.org/2000/svg', 'image');
      pollShapeImage.setAttribute('href', pollShapeSvg);
      pollShapeImage.setAttribute('width', pollShape.props.w);
      pollShapeImage.setAttribute('height', pollShape.props.h);
      pollShapeImage.setAttribute('x', pollShape.x);
      pollShapeImage.setAttribute('y', pollShape.y);
      svgElem.appendChild(pollShapeImage);
    }

    // Embed the slide background as a credentialed data URL before rasterizing.
    // tldraw's getSvg fetches image assets WITHOUT credentials, so under a
    // cluster-proxy (client on the proxy origin, slide served by the BBB node
    // origin) the slide request is answered with 401 and tldraw inlines the
    // error page instead of the slide - the exported snapshot then shows a
    // broken image. We re-fetch the slide from its asset src WITH credentials
    // and replace the broken reference so the export matches what is on screen,
    // on same-origin and cluster-proxy setups alike.
    try {
      const bgAssetId = backgroundShape?.props?.assetId;
      const asset = bgAssetId
        ? (tldrawAPI.getAsset?.(bgAssetId) || tldrawAPI.store?.get?.(bgAssetId))
        : null;
      const slideSrc = asset?.props?.src;
      if (slideSrc) {
        const response = await fetch(slideSrc, { credentials: 'include' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        const slideDataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
        svgElem.querySelectorAll('image').forEach((imageEl) => {
          const href = imageEl.getAttribute('href') || imageEl.getAttribute('xlink:href');
          // Annotations and polls are already valid data:image URIs; only the
          // slide background fails to inline, so replace anything that is not.
          if (!href || !href.startsWith('data:image')) {
            imageEl.removeAttribute('xlink:href');
            imageEl.setAttribute('href', slideDataUrl);
          }
        });
      }
    } catch (error) {
      logger.warn({
        logCode: 'presentation_snapshot_inline_image_error',
        extraInfo: { error: error?.message || String(error) },
      }, `Snapshot: failed to embed slide image for export: ${error?.message || error}`);
    }

    if (isIos || isSafari) {
      const svgString = new XMLSerializer().serializeToString(svgElem);
      const blob = new Blob([svgString], { type: 'image/svg+xml' });

      return URL.createObjectURL(blob);
    }
    const width = svgElem?.width?.baseVal?.value ?? window.screen.width;
    const height = svgElem?.height?.baseVal?.value ?? window.screen.height;

    return toPng(svgElem, {
      width,
      height,
      backgroundColor: '#FFF',
      skipFonts: true,
    });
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
  }, [tldrawAPI, slideNum]);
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

  const extractShapes = (savedState) => {
    let data;

    // Check if savedState is a string (JSON) or an object
    if (typeof savedState === 'string') {
      try {
        data = JSON.parse(savedState);
      } catch (e) {
        console.error('Error parsing JSON:', e);
        return {};
      }
    } else if (typeof savedState === 'object' && savedState !== null) {
      data = savedState;
    } else {
      console.error('Invalid savedState type:', typeof savedState);
      return {};
    }

    // Check if 'records' key exists and extract shapes into an object keyed by shape ID
    if (data && data.records) {
      return data.records.reduce((acc, record) => {
        if (record.typeName === 'shape') {
          acc[record.id] = record;
        }
        return acc;
      }, {});
    }

    return {};
  };

  const handleFileInput = (event) => {
    const fileInput = event.target;
    const file = fileInput.files[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (e) => {
        const fileContent = e.target.result;
        const dataObj = extractShapes(JSON.parse(fileContent));
        const dataArray = Object.values(dataObj);
        dataArray.forEach((originalShape) => {
          const shape = {
            ...originalShape,
            parentId: `page:${slideNum}`,
            meta: {
              ...originalShape.meta,
              createdBy: currentUser.userId,
            },
          };
          persistShape(shape, whiteboardId, currentUser.isModerator);
        });
      };
      reader.readAsText(file);

      // Reset the file input
      fileInput.value = '';
    }
  };

  // const handleFileClick = () => {
  //   const fileInput = document.getElementById('hiddenFileInput');
  //   if (fileInput) {
  //     fileInput.click();
  //   } else {
  //     console.error('File input not found');
  //   }
  // };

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
    // if any item is changed, please verify the function handleMouseLeave in whiteboard/hooks.js
    // to make sure the menu is closed when clicking on the options
    const menuItems = [];

    if (amIPresenter && isToolbarCompact) {
      const minZoom = isInfiniteWhiteboard ? MIN_PERCENT : HUNDRED_PERCENT;
      menuItems.push(
        {
          key: 'list-item-zoom-in',
          dataTest: 'presentationZoomIn',
          label: intl.formatMessage(intlMessages.zoomInLabel),
          icon: 'add',
          onClick: () => zoomChanger(zoom + STEP),
          disabled: zoom >= MAX_PERCENT,
        },
        {
          key: 'list-item-zoom-out',
          dataTest: 'presentationZoomOut',
          label: intl.formatMessage(intlMessages.zoomOutLabel),
          icon: 'substract',
          onClick: () => zoomChanger(zoom - STEP),
          disabled: zoom <= minZoom,
        },
        {
          key: 'list-item-zoom-reset',
          dataTest: 'presentationZoomReset',
          label: intl.formatMessage(intlMessages.zoomReset),
          icon: 'undo',
          onClick: () => zoomChanger(HUNDRED_PERCENT),
          disabled: zoom === HUNDRED_PERCENT,
        },
      );
    }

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

    // if (props.amIPresenter) {
    //   menuItems.push({
    //     key: 'list-item-load-shapes',
    //     dataTest: 'loadShapes',
    //     label: 'Load .tldr Data',
    //     icon: 'pen_tool',
    //     onClick: handleFileClick,
    //   });
    // }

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

  if (options.length === 0) {
    const undoCtrls = document.getElementById('TD-Styles')?.nextSibling;
    if (undoCtrls?.style) {
      undoCtrls.style = 'padding:0px';
    }
    const styleTool = document.getElementById('TD-Styles')?.parentNode;
    if (styleTool?.style) {
      styleTool.style = 'right:0px';
    }
    return null;
  }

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
        <input
          type="file"
          id="hiddenFileInput"
          style={{ display: 'none' }}
          onChange={handleFileInput}
        />
      </Styled.Right>

      <ConfirmationModal
        intl={intl}
        isOpen={isClearModalOpen}
        onRequestClose={() => setIsClearModalOpen(false)}
        onConfirm={() => {
          tldrawAPI?.deleteShapes(tldrawAPI?.getCurrentPageShapes().map((shape) => {
            if (currentUser?.presenter
              || currentUser.isModerator
              || (shape?.meta?.createdBy === currentUser?.userId)
            ) {
              return shape?.id;
            }
            return '';
          })?.filter((s) => s?.length > 0));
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
