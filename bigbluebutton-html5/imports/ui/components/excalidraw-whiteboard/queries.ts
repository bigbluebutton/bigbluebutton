import { gql } from '@apollo/client';

// The presentation and cursor data the Excalidraw whiteboard reads from GraphQL; the whiteboard
// elements themselves come from bbb-whiteboard-server, not from GraphQL.

/** The fields of the current page (pres_page_curr) the board uses; the presentation area passes it. */
export interface CurrentPage {
  num: number;
  pageId: string;
  presentationId: string;
  scaledWidth: number;
  scaledHeight: number;
  scaledViewBoxWidth: number;
  scaledViewBoxHeight: number;
  xOffset: number;
  yOffset: number;
  svgUrl: string;
  infiniteWhiteboard: boolean;
  fitToWidth: boolean;
  totalPages: number;
}

export interface Writer {
  userId: string;
  name: string;
  presenter: boolean;
  isModerator: boolean;
}

export interface WritersResponse {
  user_whiteboardWriteAccess: Writer[];
}

export const WRITERS_SUBSCRIPTION = gql`subscription ExcalidrawWritersSubscription {
  user_whiteboardWriteAccess(order_by: { userId: asc }) {
    userId
    name
    presenter
    isModerator
  }
}`;

export interface CursorUser {
  meetingId: string;
  userId: string;
  name: string;
  presenter: boolean;
  isModerator: boolean;
}

export interface CursorUsersResponse {
  user_whiteboardCursorAccess: CursorUser[];
}

export const CURSOR_USERS_SUBSCRIPTION = gql`subscription ExcalidrawCursorUsersSubscription {
  user_whiteboardCursorAccess(order_by: { userId: asc }) {
    meetingId
    userId
    name
    presenter
    isModerator
  }
}`;

export interface CursorPosition {
  xPercent: number;
  yPercent: number;
  userId: string;
}

export interface CursorPositionsResponse {
  pres_page_cursor_stream: CursorPosition[];
}

// Served by bbb-graphql-middleware, which recognises it by its operation name
// (OpCursorCoordinatesStream): the name and fields must stay as they are.
export const CURSOR_POSITIONS_STREAM = gql`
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
