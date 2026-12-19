import { gql } from '@apollo/client';

// Interface for a single cursor coordinates object
export interface CursorCoordinates {
  xPercent: number;
  yPercent: number;
  userId: string;
}

// Interface for the response data
export interface CursorCoordinatesResponse {
  pres_page_cursor_stream: CursorCoordinates[];
}

export interface UserWhiteboardWriteAccess {
  userId: string;
  name: string;
  presenter: boolean;
  isModerator: boolean;
}

// Interface for the whiteboard writers subscription
export interface CurrentPageWritersResponse {
  user_whiteboardWriteAccess: Array<UserWhiteboardWriteAccess>;
}

export interface UserWhiteboardCursor {
  meetingId: string;
  userId: string;
  name: string;
  presenter: boolean;
}

export interface UserWhiteboardCursorResponse {
  user_whiteboardCursorAccess: Array<UserWhiteboardCursor>;
}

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

export const CURRENT_PAGE_ANNOTATIONS_QUERY = gql`query CurrentPageAnnotationsQuery($pageId: String!) {
  pres_annotation_curr(
    where: {pageId: {_eq: $pageId}},
    order_by: { lastUpdatedAt: desc }) {
    annotationId
    annotationInfo
    lastUpdatedAt
    pageId
    presentationId
    userId
  }
}`;

// Answered once for the whole meeting: while hideViewersAnnotation is on, a locked viewer gets
// only the annotations of the moderators from it (see OWN_AND_VISIBLE_ANNOTATIONS_STREAM).
export const ANNOTATION_HISTORY_STREAM = gql`
  subscription annotationHistoryStream($updatedAt: timestamptz, $pageId: String!) {
    pres_annotation_history_curr_stream(
      batch_size: 1000,
      where: {pageId: {_eq: $pageId}},
      cursor: {initial_value: {updatedAt: $updatedAt}, ordering: ASC}
    ) {
      annotationId
      annotationInfo
      pageId
      presentationId
      updatedAt
      userId
    }
  }
`;

// What ANNOTATION_HISTORY_STREAM returns plus the annotations of the current user, even when a lock
// hides the viewers' annotations. Hasura runs it once per user on every poll, so it is only for
// the locked viewers who can draw while that lock is on.
export const OWN_AND_VISIBLE_ANNOTATIONS_STREAM = gql`
  subscription ownAndVisibleAnnotationsStream($updatedAt: timestamptz, $pageId: String!) {
    pres_annotation_curr_stream(
      batch_size: 1000,
      where: {pageId: {_eq: $pageId}},
      cursor: {initial_value: {lastUpdatedAt: $updatedAt}, ordering: ASC}
    ) {
      annotationId
      annotationInfo
      pageId
      presentationId
      lastUpdatedAt
      userId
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

export const CURRENT_CURSORS_SUBSCRIPTION = gql`
  subscription whiteboardCursorAccessSubscription {
    user_whiteboardCursorAccess(
      order_by: { userId: asc }
    ) {
      meetingId
      userId
      name
      presenter
      isModerator
    }
  }
`;

// This subscription is handled by bbb-graphql-middleware and its content should not be modified
export const CURRENT_PAGE_CURSORS_COORDINATES_STREAM = gql`
  subscription getCursorCoordinatesStream {
    pres_page_cursor_stream(cursor: {initial_value: {lastUpdatedAt: "2020-01-01"}},
                            where: {isCurrentPage: {_eq: true}},
                            batch_size: 100) {
      xPercent
      yPercent
      userId
    }
  }
`;

export default CURRENT_PAGE_ANNOTATIONS_QUERY;
