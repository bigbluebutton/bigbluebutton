import { gql } from '@apollo/client';

export const CURRENT_USER_SUBSCRIPTION = gql`
subscription userCurrentSubscription {
  user_current {
    authToken
    avatar
    webcamBackground
    away
    clientType
    color
    ejectReason
    ejectReasonCode
    ejected
    reactionEmoji
    reactionEmojiTime
    extId
    guest
    guestStatus
    whiteboardWriteAccess
    inactivityWarningDisplay
    inactivityWarningTimeoutSecs
    isDialIn
    isModerator
    logoutUrl
    currentlyInMeeting
    joinErrorCode
    joinErrorMessage
    joined
    locked
    loggedOut
    mobile
    bot
    name
    nameSortable
    pinned
    presenter
    raiseHand
    requestedPresenter
    registeredAt
    requestedUnmuteByMod
    role
    speechLocale
    captionLocale
    userId
    meeting {
      ended
      endedReasonCode
      endedByUserName
      logoutUrl
    }
    lastBreakoutRoom {
      isUserCurrentlyInRoom
      sequence
      shortName
    }
    breakoutRoomsSummary {
        totalOfBreakoutRooms
        totalOfIsUserCurrentlyInRoom
        totalOfShowInvitation
        totalOfJoinURL
    }
    cameras {
      streamId
    }
    voice {
      joined
      spoke
      listenOnly
      deafened
      floor
      lastFloorTime
      listenOnlyInputDevice
    }
    userLockSettings {
      disablePublicChat
    }
    sessionCurrent {
      enforceLayout
    }
    livekitRooms(order_by: { roomName: asc }) {
      roomName
      purpose
      token
    }
  }
}
`;

export default CURRENT_USER_SUBSCRIPTION;
