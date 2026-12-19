import React, { useEffect, useRef, useState } from 'react';
import Icon from '/imports/ui/components/common/icon/component';
import Styled from './styles';
import { toast } from 'react-toastify';
import { defineMessages } from 'react-intl';
import { usePreviousValue } from '/imports/ui/hooks/usePreviousValue';
import { notify } from '/imports/ui/services/notification';
import Session from '/imports/ui/services/storage/in-memory';
import getSizeWithUnit from '/imports/utils/getSizeWithUnit';

const EXPORT_STATUSES = {
  RUNNING: 'RUNNING',
  COLLECTING: 'COLLECTING',
  PROCESSING: 'PROCESSING',
  TIMEOUT: 'TIMEOUT',
  EXPORTED: 'EXPORTED',
};

const TIMEOUT_CLOSE_TOAST = 2; // second

// Numbers the converting toasts across mounts, so a new mount cannot reuse the id of the
// previous mount's toast while that one is still closing.
let convertingToastCount = 0;

const intlMessages = defineMessages({
  uploading: {
    id: 'app.presentationUploder.uploading',
    description: 'uploading label for toast notification',
  },
  uploadingPlural: {
    id: 'app.presentationUploder.uploadingPlural',
    description: 'uploading label for toast notification (plural)',
  },
  uploadFailed: {
    id: 'app.presentationUploder.uploadFailed',
    description: 'failed upload label for toast notification',
  },
  uploadFailedPlural: {
    id: 'app.presentationUploder.uploadFailedPlural',
    description: 'failed uploads label for toast notification (plural)',
  },
  uploadStatus: {
    id: 'app.presentationUploder.uploadStatus',
    description: 'upload status for toast notification',
  },
  completed: {
    id: 'app.presentationUploder.completed',
    description: 'uploads complete label for toast notification',
  },
  GENERATING_THUMBNAIL: {
    id: 'app.presentationUploder.conversion.generatingThumbnail',
    description: 'indicatess that it is generating thumbnails',
  },
  GENERATING_SVGIMAGES: {
    id: 'app.presentationUploder.conversion.generatingSvg',
    description: 'warns that it is generating svg images',
  },
  GENERATED_SLIDE: {
    id: 'app.presentationUploder.conversion.generatedSlides',
    description: 'warns that were slides generated',
  },
  413: {
    id: 'app.presentationUploder.upload.413',
    description: 'error that file exceed the size limit',
  },
  FILE_VIRUS: {
    id: 'app.presentationUploder.upload.fileVirus',
    description: 'error that the file could not be uploaded due to security concerns',
  },
  SCAN_FAILED: {
    id: 'app.presentationUploder.upload.scanFailed',
    description: 'error that the file could not be uploaded because scanning failed',
  },
  CONVERSION_TIMEOUT: {
    id: 'app.presentationUploder.conversion.conversionTimeout',
    description: 'warns the user that the presentation timed out in the back-end in specific page of the document',
  },
  FILE_TOO_LARGE: {
    id: 'app.presentationUploder.upload.413',
    description: 'error that file exceed the size limit',
  },
  INVALID_MIME_TYPE: {
    id: 'app.presentationUploder.conversion.invalidMimeType',
    description: 'warns user that the file\'s mime type is not supported or it doesn\'t match the extension',
  },
  PAGE_COUNT_FAILED: {
    id: 'app.presentationUploder.conversion.pageCountFailed',
    description: 'warns the user that the number of pages of the file could not be determined',
  },
  PAGE_COUNT_EXCEEDED: {
    id: 'app.presentationUploder.conversion.pageCountExceeded',
    description: 'warns the user that the conversion failed because of the page count',
  },
  PDF_HAS_BIG_PAGE: {
    id: 'app.presentationUploder.conversion.pdfHasBigPage',
    description: 'warns the user that the conversion failed because of the pdf page siz that exceeds the allowed limit',
  },
  PRESENTATION_UPLOAD_POD_LIMIT_REACHED: {
    id: 'app.presentationUploder.conversion.podLimitReached',
    description: 'warns the user that the presentation area already holds the maximum number of presentations',
  },
  CONVERSION_RATE_LIMIT_EXCEEDED: {
    id: 'app.presentationUploder.conversion.rateLimitExceeded',
    description: 'warns the user that too many presentations were uploaded recently',
  },
  PRESENTATION_UPLOAD_RATE_LIMIT_EXCEEDED: {
    id: 'app.presentationUploder.upload.rateLimitExceeded',
    description: 'warns the user that they requested too many uploads in a short time',
  },
  PRESENTATION_UPLOAD_FAILED: {
    id: 'app.presentationUploder.upload.failed',
    description: 'error when the upload request failed after it was authorized',
  },
  PRESENTATION_UPLOAD_UNKNOWN_POD: {
    id: 'app.presentationUploder.conversion.unknownPod',
    description: 'warns the user that the upload could not be assigned to a presentation area',
  },
  OFFICE_DOC_CONVERSION_INVALID: {
    id: 'app.presentationUploder.conversion.officeDocConversionInvalid',
    description: '',
  },
  OFFICE_DOC_CONVERSION_FAILED: {
    id: 'app.presentationUploder.conversion.officeDocConversionFailed',
    description: 'warns the user that the conversion failed because of wrong office file',
  },
  PPTX_RESOURCE_LIMIT_EXCEEDED: {
    id: 'app.presentationUploder.conversion.pptxResourceLimitExceeded',
    description: 'warns the user that PPTX processing exceeded internal limits',
  },
  UNSUPPORTED_DOCUMENT: {
    id: 'app.presentationUploder.conversion.unsupportedDocument',
    description: 'warns the user that the file extension is not supported',
  },
  204: {
    id: 'app.presentationUploder.conversion.204',
    description: 'error indicating that the file has no content to capture',
  },
  fileToUpload: {
    id: 'app.presentationUploder.fileToUpload',
    description: 'message used in the file selected for upload',
  },
  uploadProcess: {
    id: 'app.presentationUploder.upload.progress',
    description: 'message that indicates the percentage of the upload',
  },
  badConnectionError: {
    id: 'app.presentationUploder.connectionClosedError',
    description: 'message indicating that the connection was closed',
  },
  conversionProcessingSlides: {
    id: 'app.presentationUploder.conversion.conversionProcessingSlides',
    description: 'indicates how many slides were converted',
  },
  genericError: {
    id: 'app.presentationUploder.genericError',
    description: 'generic error while uploading/converting',
  },
  genericConversionStatus: {
    id: 'app.presentationUploder.conversion.genericConversionStatus',
    description: 'indicates that file is being converted',
  },
  linkAvailable: {
    id: 'app.presentationUploader.export.linkAvailable',
    description: 'download presentation link available on public chat',
  },
  downloadButtonAvailable: {
    id: 'app.presentationUploader.export.downloadButtonAvailable',
    description: 'download presentation link available on public chat',
  },
  exportToastHeader: {
    id: 'app.presentationUploader.exportToastHeader',
    description: 'exporting toast header',
  },
  exportToastHeaderPlural: {
    id: 'app.presentationUploader.exportToastHeaderPlural',
    description: 'exporting toast header in plural',
  },
  sending: {
    id: 'app.presentationUploader.sending',
    description: 'sending label',
  },
  collecting: {
    id: 'app.presentationUploader.collecting',
    description: 'collecting label',
  },
  processing: {
    id: 'app.presentationUploader.processing',
    description: 'processing label',
  },
  sent: {
    id: 'app.presentationUploader.sent',
    description: 'sent label',
  },
  exportingTimeout: {
    id: 'app.presentationUploader.exportingTimeout',
    description: 'exporting timeout label',
  },
});

function renderPresentationItemStatus(item, intl) {
  if ((('progress' in item) && item.progress === 0) || (('upload' in item) && item.upload.progress === 0 && !item.upload.error)) {
    return intl.formatMessage(intlMessages.fileToUpload);
  }

  if (('progress' in item) && item.progress < 100 && !('conversion' in item)) {
    return intl.formatMessage(intlMessages.uploadProcess, {
      progress: Math.floor(item.progress).toString(),
    });
  }

  const constraint = {};

  if (('upload' in item) && (item.upload.done && item.upload.error)) {
    if (item.progress < 100) {
      const errorMessage = intlMessages.badConnectionError;
      return intl.formatMessage(errorMessage);
    }

    const errorMessage = intlMessages[item.upload.status] || intlMessages.genericError;
    return intl.formatMessage(errorMessage, constraint);
  }

  if (('uploadErrorMsgKey' in item) && item.uploadErrorMsgKey) {
    const errorMessage = intlMessages[item.uploadErrorMsgKey]
      || intlMessages.genericError;

    switch (item.uploadErrorMsgKey) {
      case 'CONVERSION_TIMEOUT':
        constraint['slideNumber'] = item.uploadErrorDetailsJson.numberPageError;
        constraint['maxAttempts'] = item.uploadErrorDetailsJson.maxNumberOfAttempts;
        break;
      case 'FILE_TOO_LARGE': {
        const { maxFileSize } = item.uploadErrorDetailsJson;
        constraint['maxFileSize'] = getSizeWithUnit(maxFileSize);
        break;
      }
      case 'PAGE_COUNT_EXCEEDED':
        constraint['maxNumberOfPages'] = item.uploadErrorDetailsJson.maxNumberOfPages;
        break;
      case 'PDF_HAS_BIG_PAGE':
        constraint['maxPageSize'] = (item.uploadErrorDetailsJson.bigPageSize / 1000 / 1000).toFixed(2);
        break;
      case 'INVALID_MIME_TYPE':
        constraint['extension'] = item.uploadErrorDetailsJson.fileExtension;
        constraint['contentType'] = item.uploadErrorDetailsJson.fileMime;
        break;
      case 'PRESENTATION_UPLOAD_POD_LIMIT_REACHED':
        constraint['maxPresentationsPerPod'] = item.uploadErrorDetailsJson.maxPresentationsPerPod;
        break;
      default:
        break;
    }

    return intl.formatMessage(errorMessage, constraint);
  }

  if ((('uploadInProgress' in item) && (item.uploadInProgress && !item.uploadErrorMsgKey)) || (('progress' in item) && item.progress === 100)) {
    let conversionStatusMessage;
    if ('totalPagesUploaded' in item) {
      if (item.totalPagesUploaded < item.totalPages) {
        return intl.formatMessage(intlMessages.conversionProcessingSlides, {
          currentPage: item.totalPagesUploaded,
          totalPages: item.totalPages,
        });
      }

      conversionStatusMessage = intlMessages[item.conversion?.status]
        || intlMessages.genericConversionStatus;
    } else {
      conversionStatusMessage = intlMessages.genericConversionStatus;
    }
    return intl.formatMessage(conversionStatusMessage);
  }

  return null;
}

function renderToastItem(item, intl) {
  const isUploading = ('totalPages' in item) && ('totalPagesUploaded' in item)
    && item.totalPages > 0 && item.totalPages > item.totalPagesUploaded;
  const uploadInProgress = ('uploadCompleted' in item) && !item.uploadCompleted;
  const hasError = (('uploadErrorMsgKey' in item) && item.uploadErrorMsgKey);
  const isProcessing = (isUploading || uploadInProgress) && !hasError;

  let icon = isProcessing ? 'blank' : 'check';
  if (hasError) icon = 'circle_close';

  const isDone = !isProcessing && !hasError;

  return (
    <Styled.UploadRow
      key={item.presentationId || item.temporaryPresentationId}
    >
      <Styled.FileLine>
        <span>
          <Icon iconName="file" />
        </span>
        <Styled.ToastFileName>
          <span>{item.filename || item.name}</span>
        </Styled.ToastFileName>
        <Styled.StatusIcon>
          <Styled.ToastItemIcon
            data-test={isDone && 'uploadDoneIcon'}
            done={isDone}
            error={hasError}
            loading={isProcessing}
            iconName={icon}
          />
        </Styled.StatusIcon>
      </Styled.FileLine>
      <Styled.StatusInfo>
        <Styled.StatusInfoSpan data-test={isProcessing && 'processingPresentationItem'} styles={hasError ? 'error' : 'info'}>
          {renderPresentationItemStatus(item, intl)}
        </Styled.StatusInfoSpan>
      </Styled.StatusInfo>
    </Styled.UploadRow>
  );
}

const renderToastList = (presentations, intl) => {
  let converted = 0;
  let failed = 0;

  const presentationsSorted = presentations
    .sort((a, b) => a.uploadCompleted - b.uploadCompleted);

  presentationsSorted
    .forEach((p) => {
      const presDone = p?.totalPages !== 0 && p?.totalPagesUploaded === p?.totalPages;
      if (presDone) converted += 1;
      if (p?.uploadErrorMsgKey) failed += 1;
      return p;
    });

  let toastHeading = '';

  if (converted === 0) {
    toastHeading = presentationsSorted.length > 1
    ? intl.formatMessage(intlMessages.uploadingPlural, {
      numberOfPresentations: presentationsSorted.length,
    })
    : intl.formatMessage(intlMessages.uploading);
  }

  if (converted > 0 && converted !== presentationsSorted.length) {
    toastHeading = intl.formatMessage(intlMessages.uploadStatus, {
      completeUploads: converted,
      totalUploads: presentationsSorted.length,
    });
  }

  if (converted === presentationsSorted.length) {
    toastHeading = intl.formatMessage(intlMessages.completed, {
      numberOfCompleteUploads: converted,
    });
  }

  // Only refused or failed uploads are left (e.g. after a burst or a reload): none is uploading.
  const allFailed = failed > 0 && failed === presentationsSorted.length;
  if (allFailed) {
    toastHeading = failed > 1
      ? intl.formatMessage(intlMessages.uploadFailedPlural, {
        numberOfPresentations: failed,
      })
      : intl.formatMessage(intlMessages.uploadFailed);
  }

  return (
    <Styled.ToastWrapper data-test="presentationUploadProgressToast">
      <Styled.UploadToastHeader>
        <Styled.UploadIcon iconName={allFailed ? 'close' : 'upload'} $error={allFailed} />
        <Styled.UploadToastTitle>{toastHeading}</Styled.UploadToastTitle>
      </Styled.UploadToastHeader>
      <Styled.InnerToast>
        <div>
          <div>
            {presentationsSorted.map((item) => renderToastItem(item, intl))}
          </div>
        </div>
      </Styled.InnerToast>
    </Styled.ToastWrapper>
  );
};

function handleDismissToast(toastId) {
  return toast.dismiss(toastId);
}

function renderExportationStatus(item, intl) {
  switch (item.exportToChatStatus) {
    case EXPORT_STATUSES.RUNNING:
      return intl.formatMessage(intlMessages.sending);
    case EXPORT_STATUSES.COLLECTING:
      return intl.formatMessage(intlMessages.collecting,
        { currentPage: item.exportToChatCurrentPage, totalPages: item.totalPages });
    case EXPORT_STATUSES.PROCESSING:
      return intl.formatMessage(intlMessages.processing,
        { currentPage: item.exportToChatCurrentPage, totalPages: item.totalPages });
    case EXPORT_STATUSES.TIMEOUT:
      return intl.formatMessage(intlMessages.exportingTimeout);
    case EXPORT_STATUSES.EXPORTED:
      return intl.formatMessage(intlMessages.sent);
    default:
      return '';
  }
}

function renderToastExportItem(item, intl) {
  const { exportToChatStatus: status } = item;
  const loading = [EXPORT_STATUSES.RUNNING, EXPORT_STATUSES.COLLECTING,
  EXPORT_STATUSES.PROCESSING].includes(status);
  const done = status === EXPORT_STATUSES.EXPORTED;
  const statusIconMap = {
    [EXPORT_STATUSES.RUNNING]: 'blank',
    [EXPORT_STATUSES.COLLECTING]: 'blank',
    [EXPORT_STATUSES.PROCESSING]: 'blank',
    [EXPORT_STATUSES.EXPORTED]: 'check',
    [EXPORT_STATUSES.TIMEOUT]: 'warning',
  };

  const icon = statusIconMap[status] || '';

  return (
    <Styled.UploadRow
      key={item.presentationId || item.temporaryPresentationId}
    >
      <Styled.FileLine>
        <span>
          <Icon iconName="file" />
        </span>
        <Styled.ToastFileName>
          <span>{item.name}</span>
        </Styled.ToastFileName>
        <Styled.StatusIcon>
          <Styled.ToastItemIcon
            loading={loading}
            done={done}
            iconName={icon}
            color="#0F70D7"
          />
        </Styled.StatusIcon>
      </Styled.FileLine>
      <Styled.StatusInfo>
        <Styled.StatusInfoSpan>
          {renderExportationStatus(item, intl)}
        </Styled.StatusInfoSpan>
      </Styled.StatusInfo>
    </Styled.UploadRow>
  );
}

function renderExportToast(presToShow, intl, exportToastId) {
  const isAllExported = presToShow.every(
    (p) => p.exportToChatStatus === EXPORT_STATUSES.EXPORTED,
  );
  const shouldDismiss = isAllExported && exportToastId;

  if (shouldDismiss) {
    handleDismissToast(exportToastId);
    return null;
  }

  const presToShowSorted = [
    ...presToShow.filter((p) => p.exportToChatStatus === EXPORT_STATUSES.RUNNING),
    ...presToShow.filter((p) => p.exportToChatStatus === EXPORT_STATUSES.COLLECTING),
    ...presToShow.filter((p) => p.exportToChatStatus === EXPORT_STATUSES.PROCESSING),
    ...presToShow.filter((p) => p.exportToChatStatus === EXPORT_STATUSES.TIMEOUT),
    ...presToShow.filter((p) => p.exportToChatStatus === EXPORT_STATUSES.EXPORTED),
  ];

  const headerLabelId = presToShowSorted.length === 1
    ? 'exportToastHeader'
    : 'exportToastHeaderPlural';

  return (
    <Styled.ToastWrapper data-test="downloadPresentationToast">
      <Styled.UploadToastHeader>
        <Styled.UploadIcon iconName="download" />
        <Styled.UploadToastTitle>
          {intl.formatMessage(intlMessages[headerLabelId], { numberOfPresentations: presToShowSorted.length })}
        </Styled.UploadToastTitle>
      </Styled.UploadToastHeader>
      <Styled.InnerToast>
        <div>
          <div>
            {presToShowSorted.map((item) => renderToastExportItem(item, intl))}
          </div>
        </div>
      </Styled.InnerToast>
    </Styled.ToastWrapper>
  );
}

export const PresentationUploaderToast = ({
  intl,
  presentations,
  presentationsToBeShowed,
  setPresentationUploadCompletionNotified,
  forceShowToast,
  setForceShowToast,
}) => {
  const [showToast, setShowToast] = useState(false);
  const [dismissedItems, setDismissedItems] = useState([]);
  const prevPresentations = usePreviousValue(presentations);
  const exportToastIdRef = useRef('presentationUploaderExportPresentationId');
  const convertingToastIdRef = useRef('presentationUploaderConvertingPresentationId');
  const closeTimeoutReference = useRef();
  // Ids of failed uploads the converting toast has displayed and that are not yet notified
  const shownErrorIdsRef = useRef(null);
  if (!shownErrorIdsRef.current) shownErrorIdsRef.current = new Set();
  // Ids of uploads being marked as notified, until they leave presentationsToBeShowed
  const notifyingIdsRef = useRef(null);
  if (!notifyingIdsRef.current) notifyingIdsRef.current = new Set();

  const rememberShownErrors = (pres) => {
    pres.forEach((p) => {
      if (p.uploadErrorMsgKey) shownErrorIdsRef.current.add(p.presentationId);
    });
  };

  const addPressIdToDismissed = (presId) => {
    setDismissedItems((prev) => {
      prev.push(presId);
      return prev;
    });
  };

  const getIdsFromPresentationsAndDismiss = (pres) => {
    pres.forEach((p) => {
      if (!dismissedItems.includes(p.presentationId)) {
        addPressIdToDismissed(p.presentationId);
      }
    });
  };

  useEffect(() => {
    const exportingPres = presentations.map((p) => {
      const prevPropPres = (prevPresentations || [])
        .find((pres) => pres.presentationId === p.presentationId);
      // display notification when presentation is exported
      if (prevPropPres?.exportToChatStatus
        && p?.exportToChatStatus === EXPORT_STATUSES.EXPORTED
        && prevPropPres?.exportToChatStatus !== p?.exportToChatStatus
      ) {
        notify(intl.formatMessage(intlMessages.linkAvailable, { presentationName: p.name }), 'success');
        handleDismissToast(exportToastIdRef.current);
      }
      return p;
    }).filter((p) => (dismissedItems.length > 0 && !dismissedItems.includes(p.presentationId))
      || p.exportToChatInProgress);

    if (exportingPres && exportingPres.length > 0) {
      if (toast.isActive(exportToastIdRef.current)) {
        toast.update(exportToastIdRef.current, {
          render: renderExportToast(exportingPres, intl, exportToastIdRef.current),
        });
      } else {
        toast(
          renderExportToast(exportingPres, intl, exportToastIdRef.current), {
          hideProgressBar: true,
          autoClose: false,
          newestOnTop: true,
          closeOnClick: true,
          toastId: exportToastIdRef.current,
          onClose: () => {
            Session.setItem('presentationUploaderExportToastId', null);
            getIdsFromPresentationsAndDismiss(exportingPres);
          },
        },
        );
      }
    }
  }, [presentations, dismissedItems]);

  useEffect(() => {
    setForceShowToast(false);
    return () => {
      clearTimeout(closeTimeoutReference.current);
      // Dismiss toast if active when unmounting (presenter status is lost)
      if (toast.isActive(convertingToastIdRef.current)) {
        handleDismissToast(convertingToastIdRef.current);
      }
    };
  }, []);

  // An error is marked as notified only once the toast has displayed it, so errors that already
  // existed when this mounted (after a reload, or when this user became presenter) are shown.
  useEffect(() => {
    if (showToast) return;
    presentationsToBeShowed.filter(
      (p) => (p.uploadErrorMsgKey
        ? shownErrorIdsRef.current.has(p.presentationId)
        : p.uploadCompleted),
    ).forEach((p) => {
      shownErrorIdsRef.current.delete(p.presentationId);
      notifyingIdsRef.current.add(p.presentationId);
      setPresentationUploadCompletionNotified(
        { variables: { presentationId: p.presentationId } },
      );
    });
  }, [showToast]);

  useEffect(() => {
    // Closing the toast marks its rows as notified one mutation at a time. Rows still waiting
    // for theirs must not reopen it, or it comes back until the last mutation lands.
    const ids = new Set(presentationsToBeShowed.map((p) => p.presentationId));
    notifyingIdsRef.current.forEach((id) => {
      if (!ids.has(id)) notifyingIdsRef.current.delete(id);
    });
    const pending = presentationsToBeShowed.filter(
      (p) => !notifyingIdsRef.current.has(p.presentationId),
    );
    const allPresentationsDone = pending.every(
      (p) => (p.uploadCompleted && !p.uploadErrorMsgKey),
    );
    // Forcing to show toast will only work if there are any presentations to show
    setShowToast(pending.length > 0 && (!allPresentationsDone || forceShowToast));
  }, [presentationsToBeShowed]);

  useEffect(() => {
    // Closing the toast marks every finished or failed upload in it as notified, so a close
    // scheduled while it had nothing left to show must not run once new uploads arrive.
    if (showToast && closeTimeoutReference.current) {
      clearTimeout(closeTimeoutReference.current);
      closeTimeoutReference.current = null;
    }
    if (showToast && !toast.isActive(convertingToastIdRef.current)) {
      // A new id for each toast, so one still closing can neither block this one nor close it.
      convertingToastCount += 1;
      const toastId = `presentationUploaderConvertingPresentationId-${convertingToastCount}`;
      convertingToastIdRef.current = toastId;
      toast(() => renderToastList(presentationsToBeShowed, intl), {
        hideProgressBar: true,
        autoClose: false,
        newestOnTop: true,
        closeOnClick: true,
        className: 'presentationUploaderToast toastClass',
        toastId,
        onClose: () => {
          if (convertingToastIdRef.current !== toastId) return;
          setShowToast(false);
          Session.setItem('presentationUploaderToastId', null);
        },
      });
      rememberShownErrors(presentationsToBeShowed);
    } else if (!showToast && toast.isActive(convertingToastIdRef.current)
      && !closeTimeoutReference.current) {
      const toastId = convertingToastIdRef.current;
      closeTimeoutReference.current = setTimeout(() => {
        closeTimeoutReference.current = null;
        handleDismissToast(toastId);
      }, TIMEOUT_CLOSE_TOAST * 1000);
    } else if (presentationsToBeShowed.length > 0 && toast.isActive(convertingToastIdRef.current)) {
      toast.update(convertingToastIdRef.current, {
        render: renderToastList(presentationsToBeShowed, intl),
      });
      rememberShownErrors(presentationsToBeShowed);
    }
  }, [showToast, presentationsToBeShowed, intl]);

  return null;
};

export default {
  handleDismissToast,
  renderPresentationItemStatus,
};
