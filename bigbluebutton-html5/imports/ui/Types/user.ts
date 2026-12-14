export interface Cameras {
  streamId: string;
}

export interface LastBreakoutRoom {
    breakoutRoomMeetingId: string;
    isDefaultName: boolean;
    sequence: number;
    shortName: string;
    isUserCurrentlyInRoom: boolean;
    meetingId: string;
    userId: string;
}

export interface BreakoutRoomsSummary {
  totalOfBreakoutRooms: number;
  totalOfIsUserCurrentlyInRoom: number;
  totalOfShowInvitation: number;
  totalOfJoinURL: number;
}

export interface UserMeeting {
  ended: boolean;
  endedReasonCode: string;
  endedByUserName: string;
  logoutUrl: string;
  roomMode: string;
  usersPolicies: {
    guestPolicy: string;
  } | null;
}

export interface Voice {
  joined: boolean;
  listenOnly: boolean;
  talking: boolean;
  muted: boolean;
  listenOnlyInputDevice: boolean;
  deafened: boolean;
  voiceUserId: string;
  callerName: string;
  callerNum: string;
  callingWith: string;
  color: string;
  endTime: number;
  floor: boolean;
  lastFloorTime: string
  meetingId: string;
  spoke: boolean;
  startTime: number;
  requestedUnmuteByMod: boolean;
}

export interface userLockSettings {
  disablePublicChat: boolean;
}

export interface sessionCurrent {
  /** the layout type the moderator enforced on this user (a LAYOUT_TYPE key), or null */
  enforceLayout: string | null;
}

export interface LiveKitRoomMembership {
  roomName: string;
  purpose: string;
  token: string | null;
}

export interface User {
  logoutUrl: string;
  authToken: string;
  userId: string;
  meetingId: string;
  extId: string;
  name: string;
  nameSortable: string;
  isModerator: boolean;
  clientType: string;
  disconnected: boolean;
  currentlyInMeeting: boolean;
  ejectReason: string;
  ejectReasonCode: string;
  ejected: boolean;
  role: string;
  color: string;
  avatar: string;
  webcamBackground: string;
  reactionEmoji: string;
  presenter?: boolean;
  pinned?: boolean;
  bot?: boolean;
  guest?: boolean;
  guestStatus: string;
  joinErrorCode: string;
  joinErrorMessage: string;
  inactivityWarningDisplay: boolean;
  inactivityWarningTimeoutSecs: number;
  joined: boolean;
  loggedOut: boolean;
  mobile?: boolean;
  whiteboardAccess?: boolean;
  isDialIn: boolean;
  voice?: Partial<Voice>;
  locked: boolean;
  registeredAt: string;
  requestedUnmuteByMod: boolean;
  requestedCameraByMod: boolean;
  whiteboardWriteAccess: boolean;
  lastBreakoutRoom?: LastBreakoutRoom;
  breakoutRoomsSummary?: BreakoutRoomsSummary;
  cameras: Array<Cameras>;
  speechLocale: string;
  captionLocale: string;
  authed: boolean;
  size: number;
  away: boolean;
  raiseHand: boolean;
  requestedPresenter?: boolean;
  raiseHandTime?: string;
  userLockSettings: userLockSettings;
  sessionCurrent: sessionCurrent;
  livekitRooms?: LiveKitRoomMembership[];
  meeting: UserMeeting;
  presPagesWritable: Array<{
    pageId: string;
    isCurrentPage: boolean;
    userId: string;
  }>;
}

export interface UserBasicInfo {
  userId: string;
  extId: string;
  name: string;
  nameSortable: string;
  bot: boolean;
  isModerator: boolean;
  role: string;
  color: string;
  avatar: string;
  presenter?: boolean;
}

export interface RaisedHandUser extends Partial<User> {
  userId: string;
  name: string;
  raiseHandTime?: string;
}
