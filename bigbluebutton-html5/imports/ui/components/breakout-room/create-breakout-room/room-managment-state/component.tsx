import React, {
  useCallback, useEffect, useMemo, useRef, useState,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { useQuery } from '@apollo/client';
import { addAlert } from '/imports/ui/components/screenreader-alert/service';
import {
  BreakoutUser,
  Rooms,
  ChildComponentProps,
  Room,
  moveUserRegistery,
  Presentation,
  RoomPresentations,
} from './types';
import {
  getBreakoutsResponse, getLastBreakouts, getMeetingGroupResponse, LastBreakoutData,
} from '../queries';

const MOVE_ANNOUNCEMENT_DELAY = 400;

const intlMessages = defineMessages({
  movedAnnouncement: {
    id: 'app.createBreakoutRoom.movedAnnouncement',
    description: 'Screen reader announcement after assigning a participant to a room',
  },
  movedToUnassignedAnnouncement: {
    id: 'app.createBreakoutRoom.movedToUnassignedAnnouncement',
    description: 'Screen reader announcement after moving a participant to unassigned users',
  },
  breakoutRoom: {
    id: 'app.createBreakoutRoom.room',
    description: 'breakout room',
  },
  notAssigned: {
    id: 'app.createBreakoutRoom.notAssigned',
    description: 'Not assigned label',
  },
});

const isAssignedToRoom = (rooms: number[], room: number) => (
  rooms.includes(room) || (room === 0 && rooms.length === 0)
);

interface RoomManagmentStateProps {
  numberOfRooms: number;
  users: BreakoutUser[];
  RendererComponent: React.FC<ChildComponentProps>;
  runningRooms: getBreakoutsResponse['breakoutRoom'] | null;
  setFormIsValid: (isValid: boolean) => void;
  setRoomsRef: (rooms: Rooms) => void;
  setMoveRegisterRef: (moveRegister: moveUserRegistery) => void;
  presentations: Presentation[];
  roomPresentations: RoomPresentations;
  setRoomPresentations: React.Dispatch<React.SetStateAction<RoomPresentations>>;
  currentPresentation: string;
  currentSlidePrefix: string;
  getRoomPresentation: (roomId: number) => string;
  isUpdate: boolean;
  setNumberOfRooms: React.Dispatch<React.SetStateAction<number>>;
  groups: getMeetingGroupResponse['meeting_group'];
  freeJoin: boolean;
  randomlyAssignFunction: (fn: () => void) => void;
  randomlyAssignModeratorsFunction: (fn: () => void) => void;
  resetAssignmentsFunction: (fn: () => void) => void;
  onAssignmentStateChange: (state: 'hasViewers' | 'onlyModerators' | 'allAssigned') => void;
  isMobile: boolean;
}

const RoomManagmentState: React.FC<RoomManagmentStateProps> = ({
  numberOfRooms,
  users,
  RendererComponent,
  setFormIsValid,
  runningRooms,
  setRoomsRef,
  setMoveRegisterRef,
  presentations,
  roomPresentations,
  setRoomPresentations,
  currentPresentation,
  currentSlidePrefix,
  getRoomPresentation,
  isUpdate,
  setNumberOfRooms,
  groups,
  freeJoin,
  randomlyAssignFunction,
  randomlyAssignModeratorsFunction,
  resetAssignmentsFunction,
  onAssignmentStateChange,
  isMobile,
}) => {
  const intl = useIntl();
  const moveAnnouncements = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const announcements = moveAnnouncements.current;
    return () => announcements.forEach((timeout) => clearTimeout(timeout));
  }, []);
  const [selectedId, setSelectedId] = useState<string>('');
  const [selectedRoom, setSelectedRoom] = useState<number>(0);
  const [movementRegistered, setMovementRegistered] = useState<moveUserRegistery>({});

  const [userAssignedRooms, setUserAssignedRooms] = useState<{
    [key: string]: number[];
  }>({});

  const [roomNames, setRoomNames] = useState<{
    [key: number]: string;
  }>({});

  const recordUserMovement = (userId: string, fromRoom: number, toRoom: number) => {
    // Use the actual running room as fromRoomId source of truth.
    // If the user was dragged through the unassigned box (fromRoom=0),
    // the previous movementRegistered entry still holds the real fromRoomId.
    const runningRoom = runningRooms?.find((r) => r.participants.some((p) => p.user.userId === userId));
    const fromRoomId = runningRoom?.breakoutRoomMeetingId
      ?? movementRegistered[userId]?.fromRoomId;
    let updatedMovementRegistered = { ...movementRegistered };
    updatedMovementRegistered = {
      ...updatedMovementRegistered,
      [userId]: {
        fromSequence: runningRoom?.sequence ?? fromRoom,
        toSequence: toRoom,
        toRoomId: runningRooms?.find((r) => r.sequence === toRoom)?.breakoutRoomMeetingId,
        fromRoomId,
      },
    };
    setMovementRegistered(updatedMovementRegistered);
    setMoveRegisterRef(updatedMovementRegistered);
  };

  const roomName = (room: number) => {
    const defaultName = intl.formatMessage(intlMessages.breakoutRoom, {
      roomNumber: room,
    });
    if (roomNames[room]) {
      return roomNames[room];
    }
    return defaultName;
  };

  const moveUser = (userId: string, from: number, to: number) => {
    if (from === to) return;
    const current = new Set(userAssignedRooms[userId] ?? []);
    current.delete(from); // no-op if not present
    current.add(to);

    const updatedRooms = Array.from(current);
    setUserAssignedRooms((prev) => ({
      ...prev,
      [userId]: updatedRooms,
    }));

    recordUserMovement(userId, from, to);

    const user = users.find((participant) => participant.userId === userId);
    if (!user) return;
    const count = users.filter((participant) => (
      isAssignedToRoom(
        participant.userId === userId ? updatedRooms : userAssignedRooms[participant.userId] ?? [],
        to,
      )
    )).length;
    const announcement = to === 0
      ? intl.formatMessage(intlMessages.movedToUnassignedAnnouncement, { userName: user.name, count })
      : intl.formatMessage(intlMessages.movedAnnouncement, {
        userName: user.name, roomName: roomName(to), count,
      });

    const announcements = moveAnnouncements.current;
    clearTimeout(announcements.get(userId));
    announcements.set(userId, setTimeout(() => {
      announcements.delete(userId);
      addAlert(announcement);
    }, MOVE_ANNOUNCEMENT_DELAY));
  };

  const changeRoomName = useCallback((room: number, name: string) => {
    setRoomNames((prev) => ({
      ...prev,
      [room]: name,
    }));
  }, []);

  const resetRooms = useCallback((cap: number) => {
    setUserAssignedRooms((prev) => {
      const newUserAssignedRooms = { ...prev };
      Object.keys(newUserAssignedRooms).forEach((userId) => {
        newUserAssignedRooms[userId] = newUserAssignedRooms[userId].filter((room) => room <= cap);
      });
      return newUserAssignedRooms;
    });
  }, []);

  const randomlyAssign = () => {
    const updatedUserAssignedRooms = { ...userAssignedRooms };
    const noModerators = users.filter((user) => !user.isModerator);
    const userIds = noModerators.sort(() => Math.random() - 0.5).map((user) => user.userId);
    const numberOfUsers = noModerators.length;
    const assignments = new Array(numberOfUsers);

    // eslint-disable-next-line no-plusplus
    for (let i = 0; i < numberOfUsers; i++) {
      assignments[i] = (i % numberOfRooms) + 1;
    }

    const updatedMovementRegistered = { ...movementRegistered };
    userIds.forEach((userId, index) => {
      const roomNumber = assignments[index];
      // Find where the user actually is in the running rooms (ground truth),
      // regardless of any UI reassignments or unassigns done in the modal.
      const runningRoom = runningRooms?.find((r) => r.participants.some((p) => p.user.userId === userId));
      updatedUserAssignedRooms[userId] = [roomNumber];
      updatedMovementRegistered[userId] = {
        fromSequence: runningRoom?.sequence ?? 0,
        toSequence: roomNumber,
        fromRoomId: runningRoom?.breakoutRoomMeetingId,
        toRoomId: runningRooms?.find((r) => r.sequence === roomNumber)?.breakoutRoomMeetingId,
      };
    });
    setMovementRegistered(updatedMovementRegistered);
    setMoveRegisterRef(updatedMovementRegistered);
    setUserAssignedRooms(updatedUserAssignedRooms);
  };

  const randomlyAssignModerators = () => {
    const updatedUserAssignedRooms = { ...userAssignedRooms };
    const unassignedModerators = users.filter((user) => user.isModerator && (
      (updatedUserAssignedRooms[user.userId] ?? []).length === 0
      || (updatedUserAssignedRooms[user.userId] ?? []).includes(0)
    ));
    const userIds = unassignedModerators.sort(() => Math.random() - 0.5).map((user) => user.userId);
    const numberOfUsers = userIds.length;
    const assignments = new Array(numberOfUsers);

    const roomSizes: { [key: number]: number } = {};
    for (let r = 1; r <= numberOfRooms; r += 1) {
      roomSizes[r] = Object.values(updatedUserAssignedRooms).filter(
        (assignedRooms) => assignedRooms.includes(r),
      ).length;
    }

    // eslint-disable-next-line no-plusplus
    for (let i = 0; i < numberOfUsers; i++) {
      let minRoom = 1;
      for (let r = 2; r <= numberOfRooms; r += 1) {
        if (roomSizes[r] < roomSizes[minRoom]) minRoom = r;
      }
      assignments[i] = minRoom;
      roomSizes[minRoom] += 1;
    }

    const updatedMovementRegistered = { ...movementRegistered };
    userIds.forEach((userId, index) => {
      const roomNumber = assignments[index];
      const runningRoom = runningRooms?.find((r) => r.participants.some((p) => p.user.userId === userId));
      updatedUserAssignedRooms[userId] = [roomNumber];
      updatedMovementRegistered[userId] = {
        fromSequence: runningRoom?.sequence ?? 0,
        toSequence: roomNumber,
        fromRoomId: runningRoom?.breakoutRoomMeetingId,
        toRoomId: runningRooms?.find((r) => r.sequence === roomNumber)?.breakoutRoomMeetingId,
      };
    });
    setMovementRegistered(updatedMovementRegistered);
    setMoveRegisterRef(updatedMovementRegistered);
    setUserAssignedRooms(updatedUserAssignedRooms);
  };

  const getUserIdsByNumber = (n: number) => (
    Object.keys(userAssignedRooms).filter((key) => isAssignedToRoom(userAssignedRooms[key], n))
  );

  const getUsers = (n: number): BreakoutUser[] => {
    const userIds = getUserIdsByNumber(n);
    return userIds
      .map((userId) => users.find((user) => user.userId === userId))
      .filter((u) => !(u === undefined))
      ?? [];
  };

  const {
    data: lastBreakoutData,
  } = useQuery<LastBreakoutData>(getLastBreakouts, {
    fetchPolicy: 'network-only',
  });

  useEffect(() => {
    if (users.length > 0) {
      setUserAssignedRooms((prev) => {
        const updated = { ...prev };

        // Add new users that don't exist in the state
        users.forEach((user) => {
          if (!updated[user.userId]) {
            updated[user.userId] = [];
          }
        });

        // Remove users that are no longer in the users list
        const currentUserIds = new Set(users.map((u) => u.userId));
        Object.keys(updated).forEach((userId) => {
          if (!currentUserIds.has(userId)) {
            delete updated[userId];
          }
        });

        return updated;
      });
    }
  }, [users]);

  randomlyAssignFunction(randomlyAssign);
  randomlyAssignModeratorsFunction(randomlyAssignModerators);
  resetAssignmentsFunction(() => { resetRooms(0); });

  // Manage a running room
  useEffect(() => {
    if (runningRooms && runningRooms.length > 0) {
      const assignUsers = runningRooms
        .reduce((
          acc: { [key: string]: number[] },
          room,
        ) => {
          room.participants.forEach((user) => {
            const { userId } = user.user;
            if (!acc[userId]) {
              acc[userId] = [room.sequence];
            } else {
              acc[userId].push(room.sequence);
            }
          });

          return acc;
        }, {});

      const roomNames = runningRooms.reduce((acc: { [key: number]: string }, room) => {
        acc[room.sequence] = room.name;
        return acc;
      }, {});

      setNumberOfRooms(runningRooms.length);
      setUserAssignedRooms((prev) => {
        const updated = { ...prev };
        users.forEach((user) => {
          if (!updated[user.userId]) {
            updated[user.userId] = [];
          }
        });
        Object.assign(updated, assignUsers);
        return updated;
      });

      setRoomNames((prev) => ({
        ...prev,
        ...roomNames,
      }));
    }
  }, [runningRooms, users.length]);

  useEffect(() => {
    if (getUserIdsByNumber(0).length === users.length) {
      setFormIsValid(false);
    } else {
      setFormIsValid(true);
    }
  }, [userAssignedRooms]);

  useEffect(() => {
    if (
      (lastBreakoutData
        && lastBreakoutData.breakoutRoom_createdLatest.length > 0)
      && (runningRooms
        && runningRooms.length === 0)
    ) {
      const assignUsers = lastBreakoutData.user.reduce((acc: { [key: string]: number[] }, user) => {
        //  means user wasn't either not assigned or not joined a breakout room
        if (!user.lastBreakoutRoom) return acc;
        const { userId, sequence } = user.lastBreakoutRoom;
        if (!acc[userId]) {
          acc[userId] = [sequence];
        } else {
          acc[userId].push(sequence);
        }
        return acc;
      }, {});
      const roomNames = lastBreakoutData.breakoutRoom_createdLatest.reduce((acc: {[key: number]: string}, room) => {
        acc[room.sequence] = room.shortName;
        return acc;
      }, {});

      setNumberOfRooms(lastBreakoutData.breakoutRoom_createdLatest.length);
      setUserAssignedRooms((prev) => ({
        ...prev,
        ...assignUsers,
      }));
      setRoomNames((prev) => ({
        ...prev,
        ...roomNames,
      }));
    }
  }, [lastBreakoutData]);

  useEffect(() => {
    if (
      groups.length
      && users.length > 0
      && lastBreakoutData
      && !(lastBreakoutData.breakoutRoom_createdLatest.length > 0)
    ) {
      const roomNamesToSet: { [key: number]: string } = {};
      const groupUserAssignments: { [key: string]: number[] } = {};

      Array.from(groups).forEach((group, index) => {
        const idx = index + 1;
        const userIds = group.usersExtId
          .map((id) => users.find((user) => user.extId === id))
          .filter((user) => user !== undefined)
          .map((user) => user.userId);
        userIds.forEach((userId) => {
          if (!groupUserAssignments[userId]) {
            groupUserAssignments[userId] = [idx];
          } else {
            groupUserAssignments[userId].push(idx);
          }
        });
        roomNamesToSet[idx] = group.name;
      });

      setUserAssignedRooms((prev) => {
        const updated = { ...prev };
        users.forEach((user) => {
          if (!updated[user.userId]) {
            updated[user.userId] = [];
          }
        });
        Object.entries(groupUserAssignments).forEach(([userId, rooms]) => {
          updated[userId] = rooms;
        });
        return updated;
      });

      setRoomNames(roomNamesToSet);
    }
  }, [lastBreakoutData, groups, users]);

  const rooms = useMemo(() => {
    const roomList: {
      [key: number]: Room;
    } = {};

    for (let i = 0; i <= numberOfRooms; i += 1) {
      if (!roomList[i]) {
        if (i === 0) {
          roomList[i] = {
            id: i,
            name: intl.formatMessage(intlMessages.notAssigned),
            users: getUsers(i),
          };
        } else {
          roomList[i] = {
            id: i,
            name: roomName(i),
            users: getUsers(i),
          };
        }
      }
    }

    return roomList;
  }, [
    userAssignedRooms,
    numberOfRooms,
    roomNames,
    users,
  ]);

  useEffect(() => {
    setRoomsRef(rooms);
  }, [rooms, setRoomsRef]);

  useEffect(() => {
    const unassigned = rooms[0]?.users ?? [];
    if (unassigned.length === 0) {
      onAssignmentStateChange('allAssigned');
    } else if (unassigned.every((u) => u.isModerator)) {
      onAssignmentStateChange('onlyModerators');
    } else {
      onAssignmentStateChange('hasViewers');
    }
  }, [rooms]);

  return (
    <>
      <RendererComponent
        moveUser={moveUser}
        rooms={rooms}
        getRoomName={roomName}
        changeRoomName={changeRoomName}
        numberOfRooms={numberOfRooms}
        selectedId={selectedId ?? ''}
        setSelectedId={setSelectedId}
        selectedRoom={selectedRoom}
        setSelectedRoom={setSelectedRoom}
        resetRooms={resetRooms}
        users={users}
        currentSlidePrefix={currentSlidePrefix}
        presentations={presentations}
        roomPresentations={roomPresentations}
        setRoomPresentations={setRoomPresentations}
        getRoomPresentation={getRoomPresentation}
        currentPresentation={currentPresentation}
        isUpdate={isUpdate}
        freeJoin={freeJoin}
        isMobile={isMobile}
      />
    </>
  );
};

export default RoomManagmentState;
