import { gql } from '@apollo/client';

// Presentation data shared by the presentation area, the Excalidraw whiteboard and the components
// that follow the current presentation page (actions bar, layout, webcams, user list, ...).

export interface CurrentPresentationPagesSubscriptionResponse {
  pres_page_curr: PresentationPage[];
}

export interface PresentationPage {
  height: number;
  isCurrentPage: boolean;
  num: number;
  pageId: string;
  scaledHeight: number;
  scaledViewBoxHeight: number;
  scaledViewBoxWidth: number;
  scaledWidth: number;
  svgUrl: string;
  width: number;
  xOffset: number;
  yOffset: number;
  presentationId: string;
  content: string;
  downloadFileUri: string;
  totalPages: number;
  downloadable: boolean;
  presentationName: string;
  isDefaultPresentation: boolean;
  infiniteWhiteboard: boolean;
  nextPagesSvg: string;
  fitToWidth: boolean;
}

export interface PresentationsSubscriptionResponse {
  pres_presentation: Presentation[];
}

export interface Presentation {
  uploadTemporaryId: string | null;
  uploadUserId: string | null;
  uploadInProgress: boolean;
  current: boolean;
  downloadFileUri: string | null;
  downloadable: boolean;
  uploadErrorDetailsJson: string | null;
  uploadErrorMsgKey: string | null;
  filenameConverted: boolean;
  isDefault: boolean;
  name: string;
  totalPages: number;
  totalPagesUploaded: number;
  presentationId: string;
  removable: boolean;
  uploadCompletionNotified: boolean;
  uploadCompleted: boolean;
  exportToChatInProgress: boolean;
  exportToChatStatus: string;
  exportToChatCurrentPage: number;
  exportToChatHasError: boolean;

}

export interface ProcessedPresentationsSubscriptionResponse {
  pres_presentation: ProcessedPresentation[];
}

export interface ProcessedPresentation {
  current: boolean;
  name: string;
  presentationId: string;
}

export interface CurrentPresentationPageSubscriptionResponse {
  pres_page_curr: PresentationPage[];
}

export interface ProcessedPresentationResponse {
  pres_presentation: Partial<Presentation>[];
}

export const CURRENT_PRESENTATION_PAGE_SUBSCRIPTION = gql`subscription CurrentPresentationPagesSubscription {
  pres_page_curr {
    height
    isCurrentPage
    num
    pageId
    scaledHeight
    scaledViewBoxHeight
    scaledViewBoxWidth
    scaledWidth
    svgUrl: urlsJson(path: "$.svg")
    width
    xOffset
    yOffset
    presentationId
    content
    downloadFileUri
    totalPages
    downloadable
    presentationName
    isDefaultPresentation
    infiniteWhiteboard
    nextPagesSvg
    fitToWidth
  }
}`;

export const PRESENTATIONS_SUBSCRIPTION = gql`
  subscription PresentationsSubscription {
    pres_presentation {
      uploadTemporaryId
      uploadUserId
      uploadInProgress
      current
      downloadFileUri
      downloadable
      uploadErrorDetailsJson
      uploadErrorMsgKey
      filenameConverted
      isDefault
      name
      totalPages
      totalPagesUploaded
      presentationId
      removable
      uploadCompletionNotified
      uploadCompleted
      exportToChatInProgress
      exportToChatStatus
      exportToChatCurrentPage
      exportToChatHasError
      firstPageThumbnailUrl
    }
  }
`;

export const CURRENT_PAGE_WRITERS_SUBSCRIPTION = gql`
  subscription whiteboardWriteAccessSubscription {
    user_whiteboardWriteAccess(
      order_by: { userId: asc }
    ) {
      userId
      name
      presenter
      isModerator
    }
  }
`;
