import React, {
  useState, useMemo, useCallback, useRef, useEffect,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { useMutation } from '@apollo/client';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import TooltipContainer from '/imports/ui/components/common/tooltip/container';
import { BBButton } from '@bigbluebutton/bbb-ui-components-react';
import { BBBToggle } from '@bigbluebutton/bbb-ui-components-react/Toggle';
import Styled from './styles';
import {
  Rooms,
  RoomToWithSettings,
  BreakoutUser,
  moveUserRegistery,
  Presentation,
  RoomPresentations,
} from '../room-managment-state/types';
import RoomManagmentState from '../room-managment-state/component';
import SidebarRoomAssignment from './sidebar-room-assignment';
import { BREAKOUT_ROOM_CREATE } from '../../mutations';
import { ACTIONS, PANELS } from '/imports/ui/components/layout/enums';
import { layoutDispatch } from '/imports/ui/components/layout/context';
import logger from '/imports/startup/client/logger';
import {
  type BreakoutDurationProblem,
  breakoutDurationProblem,
  getRemainingMeetingTime,
} from '/imports/ui/core/utils/calculateRemaingTime';
import {
  useIsImportPresentationWithAnnotationsFromBreakoutRoomsEnabled,
  useIsImportSharedNotesFromBreakoutRoomsEnabled,
  useIsLockSettingsEnabled,
} from '/imports/ui/services/features';
import PanelHeader from '/imports/ui/components/common/panel-header/component';

const MIN_BREAKOUT_TIME = 300;
const DEFAULT_SIDEBAR_BREAKOUT_TIME = 15;
const CURRENT_SLIDE_PREFIX = 'current-';
// Mirrors bbb-web's default for breakoutRoomsCapture*Filename (ParamsProcessorUtil CONF_NAME): the value it
// stores when the create call gives no file name. A server value, not a client setting: keep it in sync.
const SERVER_DEFAULT_CAPTURE_FILENAME = '%%CONFNAME%%';

const intlMessages = defineMessages({
  numberOfRooms: {
    id: 'app.createBreakoutRoom.numberOfRooms',
    description: 'Number of breakout rooms label',
  },
  breakoutTitle: {
    id: 'app.createBreakoutRoom.title',
    description: 'breakout title',
  },
  dismissLabel: {
    id: 'app.presentationUploder.dismissLabel',
    description: 'used in the button that close modal',
  },
  durationLabel: {
    id: 'app.createBreakoutRoom.duration',
    description: 'duration label',
  },
  confirmButton: {
    id: 'app.createBreakoutRoom.confirm',
    description: 'confirm button label',
  },
  breakoutRoom: {
    id: 'app.createBreakoutRoom.room',
    description: 'breakout room',
  },
  randomlyAssignDesc: {
    id: 'app.createBreakoutRoom.randomlyAssignDesc',
    description: 'randomly assign label description',
  },
  assignModeratorsRandomlyDesc: {
    id: 'app.createBreakoutRoom.assignModeratorsRandomlyDesc',
    description: 'assign moderators randomly label description',
  },
  resetAssignmentsDesc: {
    id: 'app.createBreakoutRoom.resetAssignmentsDesc',
    description: 'Reset all user room assignments',
  },
  freeJoinLabel: {
    id: 'app.createBreakoutRoom.freeJoin',
    description: 'free join label',
  },
  captureSlidesLabel: {
    id: 'app.createBreakoutRoom.captureSlides',
    description: 'capture slides label',
  },
  captureNotesLabel: {
    id: 'app.createBreakoutRoom.captureNotes',
    description: 'capture shared notes label',
  },
  sendInvitationToMods: {
    id: 'app.createBreakoutRoom.sendInvitationToMods',
    description: 'label for checkbox send invitation to moderators',
  },
  record: {
    id: 'app.createBreakoutRoom.record',
    description: 'label for checkbox to allow record',
  },
  captureSlidesType: {
    id: 'app.shortcut-help.whiteboard',
    description: 'indicates the whiteboard has been captured',
  },
  captureNotesType: {
    id: 'app.notes.label',
    description: 'indicates notes have been captured',
  },
  notAssigned: {
    id: 'app.createBreakoutRoom.notAssigned',
    description: 'Not assigned label',
  },
  moreOptions: {
    id: 'app.createBreakoutRoom.moreOptions',
    description: 'More options label',
  },
  infoBannerTitle: {
    id: 'app.createBreakoutRoom.infoBannerTitle',
    description: 'Info banner title',
  },
  infoBannerText: {
    id: 'app.createBreakoutRoom.infoBannerText',
    description: 'Info banner description text',
  },
  infoBannerGotIt: {
    id: 'app.createBreakoutRoom.infoBannerGotIt',
    description: 'Info banner got it button',
  },
  infoBannerClose: {
    id: 'app.createBreakoutRoom.infoBannerClose',
    description: 'Info banner close button label',
  },
  startLabel: {
    id: 'app.createBreakoutRoom.start',
    description: 'Start button label',
  },
  durationOfBreakout: {
    id: 'app.createBreakoutRoom.durationOfBreakout',
    description: 'Duration of Breakout Rooms label',
  },
  unassignedUsers: {
    id: 'app.createBreakoutRoom.unassignedUsers',
    description: 'Unassigned users label',
  },
  leastOneWarnBreakout: {
    id: 'app.createBreakoutRoom.leastOneWarnBreakout',
    description: 'Warning: at least one user must be assigned',
  },
  minimumDurationWarnBreakout: {
    id: 'app.createBreakoutRoom.minimumDurationWarnBreakout',
    description: 'Warning: minimum breakout duration',
  },
  timeCannotExceedMainRoom: {
    id: 'app.createBreakoutRoom.timeCannotExceedMainRoom',
    description: 'Warning: breakout duration cannot exceed the time left in the meeting',
  },
  timerHours: {
    id: 'app.createBreakoutRoom.timerHours',
    description: 'Timer hours field label',
  },
  timerMinutes: {
    id: 'app.createBreakoutRoom.timerMinutes',
    description: 'Timer minutes field label',
  },
  timerSeconds: {
    id: 'app.createBreakoutRoom.timerSeconds',
    description: 'Timer seconds field label',
  },
  decreaseBreakoutTime: {
    id: 'app.createBreakoutRoom.decreaseBreakoutTime',
    description: 'Decrease breakout time button label',
  },
  increaseBreakoutTime: {
    id: 'app.createBreakoutRoom.increaseBreakoutTime',
    description: 'Increase breakout time button label',
  },
  decreaseRooms: {
    id: 'app.createBreakoutRoom.decreaseRooms',
    description: 'Decrease number of rooms button label',
  },
  increaseRooms: {
    id: 'app.createBreakoutRoom.increaseRooms',
    description: 'Increase number of rooms button label',
  },
  inheritLockSettings: {
    id: 'app.createBreakoutRoom.inheritLockSettings',
    description: 'label for checkbox to propagate lock settings to breakout rooms',
  },
});

interface CreateTimerPickerProps {
  minBreakoutTime: number;
  onDurationChange: (s: number) => void;
  durationProblem: BreakoutDurationProblem;
}

const CreateTimerPicker = React.memo(({
  minBreakoutTime, onDurationChange, durationProblem,
}: CreateTimerPickerProps) => {
  const intl = useIntl();
  const [hours, setHours] = useState(0);
  const [minutes, setMinutes] = useState(DEFAULT_SIDEBAR_BREAKOUT_TIME);
  const [seconds, setSeconds] = useState(0);
  const padNum = (n: number) => n.toString().padStart(2, '0');
  const duration = (hours * 3600) + (minutes * 60) + seconds;

  useEffect(() => {
    onDurationChange(duration);
  }, [duration, onDurationChange]);

  return (
    <Styled.TimerSection>
      <Styled.TimerLabel>
        {intl.formatMessage(intlMessages.durationOfBreakout)}
      </Styled.TimerLabel>
      <Styled.TimeInputGroup>
        <Styled.TimeUnitContainer>
          <Styled.TimerInput
            type="number"
            min={0}
            max={23}
            value={padNum(hours)}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
              setHours(Math.max(0, Math.min(23, Number(e.target.value))));
            }}
            aria-label={intl.formatMessage(intlMessages.timerHours)}
            aria-valuetext={String(hours)}
          />
          <Styled.InputArrows>
            <Styled.InputArrowButton
              type="button"
              onClick={() => setHours((h) => Math.min(23, h + 1))}
              aria-label={`${intl.formatMessage(intlMessages.increaseBreakoutTime)}
              ${intl.formatMessage(intlMessages.timerHours)}`}
            />
            <Styled.InputArrowButtonDown
              type="button"
              onClick={() => setHours((h) => Math.max(0, h - 1))}
              aria-label={`${intl.formatMessage(intlMessages.decreaseBreakoutTime)}
              ${intl.formatMessage(intlMessages.timerHours)}`}
            />
          </Styled.InputArrows>
          <Styled.TimeUnitLabel>
            {intl.formatMessage(intlMessages.timerHours)}
          </Styled.TimeUnitLabel>
        </Styled.TimeUnitContainer>
        <Styled.TimeUnitContainer>
          <Styled.TimerInput
            type="number"
            min={0}
            max={59}
            value={padNum(minutes)}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
              setMinutes(Math.max(0, Math.min(59, Number(e.target.value))));
            }}
            aria-label={intl.formatMessage(intlMessages.timerMinutes)}
            aria-valuetext={String(minutes)}
            data-test="durationTime"
          />
          <Styled.InputArrows>
            <Styled.InputArrowButton
              type="button"
              onClick={() => setMinutes((m) => Math.min(59, m + 1))}
              aria-label={`${intl.formatMessage(intlMessages.increaseBreakoutTime)}
              ${intl.formatMessage(intlMessages.timerMinutes)}`}
            />
            <Styled.InputArrowButtonDown
              type="button"
              onClick={() => setMinutes((m) => Math.max(0, m - 1))}
              aria-label={`${intl.formatMessage(intlMessages.decreaseBreakoutTime)}
              ${intl.formatMessage(intlMessages.timerMinutes)}`}
            />
          </Styled.InputArrows>
          <Styled.TimeUnitLabel>
            {intl.formatMessage(intlMessages.timerMinutes)}
          </Styled.TimeUnitLabel>
        </Styled.TimeUnitContainer>
        <Styled.TimeUnitContainer>
          <Styled.TimerInput
            type="number"
            min={0}
            max={59}
            value={padNum(seconds)}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
              setSeconds(Math.max(0, Math.min(59, Number(e.target.value))));
            }}
            aria-label={intl.formatMessage(intlMessages.timerSeconds)}
            aria-valuetext={String(seconds)}
          />
          <Styled.InputArrows>
            <Styled.InputArrowButton
              type="button"
              onClick={() => setSeconds((s) => Math.min(59, s + 1))}
              aria-label={`${intl.formatMessage(intlMessages.increaseBreakoutTime)}
              ${intl.formatMessage(intlMessages.timerSeconds)}`}
            />
            <Styled.InputArrowButtonDown
              type="button"
              onClick={() => setSeconds((s) => Math.max(0, s - 1))}
              aria-label={`${intl.formatMessage(intlMessages.decreaseBreakoutTime)}
              ${intl.formatMessage(intlMessages.timerSeconds)}`}
            />
          </Styled.InputArrows>
          <Styled.TimeUnitLabel>
            {intl.formatMessage(intlMessages.timerSeconds)}
          </Styled.TimeUnitLabel>
        </Styled.TimeUnitContainer>
      </Styled.TimeInputGroup>
      {durationProblem === 'belowMinimum' && (
        <Styled.TimerWarning data-test="minimumDurationWarnBreakout">
          {intl.formatMessage(
            intlMessages.minimumDurationWarnBreakout,
            { timeInMinutes: minBreakoutTime / 60 },
          )}
        </Styled.TimerWarning>
      )}
      {durationProblem === 'exceedsMeeting' && (
        <Styled.TimerWarning data-test="breakoutDurationExceedsMeeting">
          {intl.formatMessage(intlMessages.timeCannotExceedMainRoom)}
        </Styled.TimerWarning>
      )}
    </Styled.TimerSection>
  );
});

interface SidebarCreateBreakoutProps {
  users: BreakoutUser[];
  presentations: Presentation[];
  currentPresentation: string;
  isBreakoutRecordable: boolean;
  meetingCapturesSlides: boolean;
  meetingCapturesNotes: boolean;
  meetingSlidesFilename: string;
  meetingNotesFilename: string;
  groups: Array<{ groupId: string; name: string; usersExtId: string[] }>;
  durationInSeconds: number;
  createdTime: number;
  timeSync: number;
}

const SidebarCreateBreakout: React.FC<SidebarCreateBreakoutProps> = ({
  users,
  presentations,
  currentPresentation,
  isBreakoutRecordable,
  meetingCapturesSlides,
  meetingCapturesNotes,
  meetingSlidesFilename,
  meetingNotesFilename,
  groups,
  durationInSeconds,
  createdTime,
  timeSync,
}) => {
  const intl = useIntl();
  const layoutContextDispatch = layoutDispatch();

  // @ts-ignore
  const BREAKOUT_SETTINGS = window.meetingClientSettings.public.app.breakouts;
  const {
    allowUserChooseRoomByDefault,
    recordRoomByDefault,
    offerRecordingForBreakouts,
    breakoutRoomLimit: BREAKOUT_LIM,
    breakoutRoomMinimum: MIN_BREAKOUT_ROOMS,
    sendInvitationToAssignedModeratorsByDefault: inviteModsByDefault,
    inheritLockSettingsByDefault,
    lockBreakoutRecordingSetting,
  } = BREAKOUT_SETTINGS;

  const MAX_BREAKOUT_ROOMS = BREAKOUT_LIM > MIN_BREAKOUT_ROOMS ? BREAKOUT_LIM : MIN_BREAKOUT_ROOMS;

  const isImportPresentationWithAnnotationsEnabled = useIsImportPresentationWithAnnotationsFromBreakoutRoomsEnabled();
  const isImportSharedNotesEnabled = useIsImportSharedNotesFromBreakoutRoomsEnabled();
  const isLockSettingsEnabled = useIsLockSettingsEnabled();

  // breakoutRoomsCaptureSlides / breakoutRoomsCaptureNotes from the create call pre-tick the options
  // too. bbb-web stores its fixed default (false) when they are not given, and the panel cannot tell
  // that from an explicit false, so they can switch an option on, not off.
  const captureWhiteboardByDefault = (BREAKOUT_SETTINGS.captureWhiteboardByDefault || meetingCapturesSlides)
    && isImportPresentationWithAnnotationsEnabled;
  const captureSharedNotesByDefault = (BREAKOUT_SETTINGS.captureSharedNotesByDefault || meetingCapturesNotes)
    && isImportSharedNotesEnabled;
  // lockBreakoutRecordingSetting takes the recording decision away from the moderator:
  // the rooms are recorded whenever the meeting allows it (breakoutRoomsRecord)
  const forceRecord = !!lockBreakoutRecordingSetting && isBreakoutRecordable;

  const [numberOfRooms, setNumberOfRooms] = useState(MIN_BREAKOUT_ROOMS);
  const [durationProblem, setDurationProblem] = useState<BreakoutDurationProblem>(() => (
    breakoutDurationProblem(
      DEFAULT_SIDEBAR_BREAKOUT_TIME * 60,
      getRemainingMeetingTime(durationInSeconds, createdTime, timeSync),
    )
  ));
  const [moreOptionsOpen, setMoreOptionsOpen] = useState(false);
  const [infoBannerVisible, setInfoBannerVisible] = useState(true);

  const [freeJoin, setFreeJoin] = useState(allowUserChooseRoomByDefault);
  const [captureSlides, setCaptureSlides] = useState(captureWhiteboardByDefault);
  const [captureNotes, setCaptureNotes] = useState(captureSharedNotesByDefault);
  const [record, setRecord] = useState(isBreakoutRecordable && (forceRecord || recordRoomByDefault || false));
  const [inviteMods, setInviteMods] = useState(inviteModsByDefault);
  const [leastOneUserIsValid, setLeastOneUserIsValid] = useState(false);
  const [roomPresentations, setRoomPresentations] = useState<RoomPresentations>([]);
  const [assignmentState, setAssignmentState] = useState<'hasViewers' | 'onlyModerators' | 'allAssigned'>(
    () => (users.every((u) => u.isModerator) ? 'onlyModerators' : 'hasViewers'),
  );
  const [inheritLockSettings, setInheritLockSettings] = useState(inheritLockSettingsByDefault);

  useEffect(() => {
    if (forceRecord) setRecord(true);
  }, [forceRecord]);

  const [createBreakoutRoom] = useMutation(BREAKOUT_ROOM_CREATE);

  const roomsRef = useRef<Rooms>({});
  const moveRegisterRef = useRef<moveUserRegistery>({});
  const randomlyAssignFunction = useRef<() => void>(() => {});
  const randomlyAssignModeratorsFunction = useRef<() => void>(() => {});
  const resetAssignmentsFunction = useRef<() => void>(() => {});
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const breakoutDurationRef = useRef<number>(DEFAULT_SIDEBAR_BREAKOUT_TIME * 60);
  const meetingTimeRef = useRef({ durationInSeconds, createdTime, timeSync });
  meetingTimeRef.current = { durationInSeconds, createdTime, timeSync };

  const refreshDurationProblem = useCallback((secs: number) => {
    const meetingTime = meetingTimeRef.current;
    const remainingTime = getRemainingMeetingTime(
      meetingTime.durationInSeconds,
      meetingTime.createdTime,
      meetingTime.timeSync,
    );
    const next = breakoutDurationProblem(secs, remainingTime);
    setDurationProblem((prev) => (prev === next ? prev : next));
  }, []);

  const handleDurationChange = useCallback((secs: number) => {
    breakoutDurationRef.current = secs;
    refreshDurationProblem(secs);
  }, [refreshDurationProblem]);

  // The meeting clock is not a prop, so re-check once a second while this panel is open.
  // Otherwise Start stays enabled after the chosen length runs past the time left.
  useEffect(() => {
    const id = window.setInterval(() => {
      refreshDurationProblem(breakoutDurationRef.current);
    }, 1000);
    return () => window.clearInterval(id);
  }, [refreshDurationProblem]);

  const setRoomsRef = useCallback((rooms: Rooms) => { roomsRef.current = rooms; }, []);
  const setMoveRegisterRef = useCallback((moveRegister: moveUserRegistery) => {
    moveRegisterRef.current = moveRegister;
  }, []);

  const SCROLL_ZONE = 60;
  const SCROLL_SPEED = 8;

  const handleScrollDragOver = useCallback((ev: React.DragEvent<HTMLDivElement>) => {
    ev.preventDefault();
    const container = scrollContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const y = ev.clientY;

    if (y - rect.top < SCROLL_ZONE) {
      container.scrollTop -= SCROLL_SPEED;
    } else if (rect.bottom - y < SCROLL_ZONE) {
      container.scrollTop += SCROLL_SPEED;
    }
  }, []);

  const getRoomPresentation = (position: number) => {
    if (roomPresentations[position]) return roomPresentations[position];
    const presentationToUse = currentPresentation || presentations[0]?.presentationId || '';
    return `${CURRENT_SLIDE_PREFIX}${presentationToUse}`;
  };

  // takenNames: the names already given to the other rooms of the same batch
  const getCaptureFilename = (roomName: string, slides: boolean, takenNames: string[]) => {
    const meetingFilename = slides ? meetingSlidesFilename : meetingNotesFilename;
    let fileName = meetingFilename;
    if (!meetingFilename || meetingFilename === SERVER_DEFAULT_CAPTURE_FILENAME) {
      const captureType = slides
        ? intl.formatMessage(intlMessages.captureSlidesType)
        : intl.formatMessage(intlMessages.captureNotesType);
      fileName = `${roomName.replace(/\s/g, '_')}_${captureType}`.replace(/ /g, '_');
    }
    // fileName itself, its numbered copies "fileName(N)" and the uploaded "fileName.pdf", but not
    // another name that merely starts with it ("cap-slide" for "cap")
    const isTaken = (name?: string) => !!name?.startsWith(fileName)
      && ['', '(', '.'].includes(name.charAt(fileName.length));
    const fileNameDuplicatedCount = [...presentations.map((pres) => pres.name), ...takenNames]
      .filter(isTaken).length;
    return fileNameDuplicatedCount === 0 ? fileName : `${fileName}(${fileNameDuplicatedCount + 1})`;
  };

  const decreaseRooms = () => {
    if (numberOfRooms > MIN_BREAKOUT_ROOMS) setNumberOfRooms(numberOfRooms - 1);
  };

  const increaseRooms = () => {
    if (numberOfRooms < MAX_BREAKOUT_ROOMS) setNumberOfRooms(numberOfRooms + 1);
  };

  const handleCreateRoom = useCallback(() => {
    const breakoutDuration = breakoutDurationRef.current;
    const remainingTime = getRemainingMeetingTime(durationInSeconds, createdTime, timeSync);
    if (breakoutDurationProblem(breakoutDuration, remainingTime) !== null) return;

    const rooms = roomsRef.current;
    const roomsArray: RoomToWithSettings[] = [];
    const captureFilenames: string[] = [];
    const nextCaptureFilename = (roomName: string, slides: boolean) => {
      const fileName = getCaptureFilename(roomName, slides, captureFilenames);
      captureFilenames.push(fileName);
      return fileName;
    };

    for (let i = 0; i < numberOfRooms; i += 1) {
      const roomNumber = i + 1;
      if (rooms[roomNumber]) {
        const r = rooms[roomNumber];
        roomsArray.push({
          name: r.name,
          sequence: r.id,
          captureNotesFilename: nextCaptureFilename(r.name, false),
          captureSlidesFilename: nextCaptureFilename(r.name, true),
          isDefaultName: r.name === intl.formatMessage(intlMessages.breakoutRoom, { roomNumber: r.id }),
          users: r.users.map((u) => u.userId),
          freeJoin,
          shortName: r.name,
          allPages: !getRoomPresentation(r.id).startsWith(CURRENT_SLIDE_PREFIX),
          presId: getRoomPresentation(r.id).replace(CURRENT_SLIDE_PREFIX, ''),
        });
      } else {
        const defaultName = intl.formatMessage(intlMessages.breakoutRoom, { roomNumber });
        roomsArray.push({
          name: defaultName,
          sequence: roomNumber,
          captureNotesFilename: nextCaptureFilename(defaultName, false),
          captureSlidesFilename: nextCaptureFilename(defaultName, true),
          isDefaultName: true,
          freeJoin,
          shortName: defaultName,
          users: [],
          allPages: !getRoomPresentation(roomNumber).startsWith(CURRENT_SLIDE_PREFIX),
          presId: getRoomPresentation(roomNumber).replace(CURRENT_SLIDE_PREFIX, ''),
        });
      }
    }

    logger.info({
      logCode: 'breakout_create_rooms',
      extraInfo: { rooms: roomsArray },
    }, 'Creating breakout rooms');

    createBreakoutRoom({
      variables: {
        record: isBreakoutRecordable && record,
        captureNotes,
        captureSlides,
        durationInSeconds: breakoutDuration,
        sendInviteToModerators: inviteMods,
        inheritLockSettings,
        rooms: roomsArray,
      },
    }).then(() => {
      layoutContextDispatch({ type: ACTIONS.SET_SIDEBAR_CONTENT_IS_OPEN, value: true });
      layoutContextDispatch({ type: ACTIONS.SET_SIDEBAR_CONTENT_PANEL, value: PANELS.BREAKOUT });
    });
  }, [
    numberOfRooms, freeJoin, record, isBreakoutRecordable, captureNotes,
    captureSlides, inviteMods, inheritLockSettings, roomPresentations,
    presentations, currentPresentation, meetingSlidesFilename, meetingNotesFilename,
    durationInSeconds, createdTime, timeSync,
  ]);

  const roomPadNum = (n: number) => n.toString().padStart(2, '0');

  const canStart = durationProblem === null && (freeJoin || leastOneUserIsValid);

  const assignBtnProps = useMemo(() => {
    if (assignmentState === 'allAssigned') {
      return {
        label: intl.formatMessage(intlMessages.resetAssignmentsDesc),
        tooltip: intl.formatMessage(intlMessages.resetAssignmentsDesc),
        dataTest: 'resetAssignments',
      };
    }
    if (assignmentState === 'onlyModerators') {
      return {
        label: intl.formatMessage(intlMessages.assignModeratorsRandomlyDesc),
        tooltip: intl.formatMessage(intlMessages.assignModeratorsRandomlyDesc),
        dataTest: 'assignModeratorsRandomly',
      };
    }
    return {
      label: intl.formatMessage(intlMessages.randomlyAssignDesc),
      tooltip: intl.formatMessage(intlMessages.randomlyAssignDesc),
      dataTest: 'randomlyAssign',
    };
  }, [assignmentState, intl]);

  const handleRandomAssign = useCallback(() => {
    if (assignmentState === 'allAssigned') {
      resetAssignmentsFunction.current();
    } else if (assignmentState === 'onlyModerators') {
      randomlyAssignModeratorsFunction.current();
    } else {
      randomlyAssignFunction.current();
    }
  }, [assignmentState]);

  const tooltipText = (() => {
    if (durationProblem === 'exceedsMeeting') {
      return intl.formatMessage(intlMessages.timeCannotExceedMainRoom);
    }
    if (durationProblem === 'belowMinimum') {
      return intl.formatMessage(
        intlMessages.minimumDurationWarnBreakout,
        { timeInMinutes: MIN_BREAKOUT_TIME / 60 },
      );
    }
    if (!freeJoin && !leastOneUserIsValid) {
      return intl.formatMessage(intlMessages.leastOneWarnBreakout);
    }
    return undefined;
  })();

  const optionsConfig = useMemo(() => [
    {
      key: 'freeJoin',
      label: intl.formatMessage(intlMessages.freeJoinLabel),
      checked: freeJoin,
      onChange: () => setFreeJoin(!freeJoin),
      allowed: true,
    },
    {
      key: 'record',
      label: intl.formatMessage(intlMessages.record),
      checked: record,
      onChange: () => setRecord(!record),
      allowed: isBreakoutRecordable && offerRecordingForBreakouts,
      disabled: forceRecord,
    },
    {
      key: 'captureSlides',
      label: intl.formatMessage(intlMessages.captureSlidesLabel),
      checked: captureSlides,
      onChange: () => setCaptureSlides(!captureSlides),
      allowed: isImportPresentationWithAnnotationsEnabled,
    },
    {
      key: 'captureNotes',
      label: intl.formatMessage(intlMessages.captureNotesLabel),
      checked: captureNotes,
      onChange: () => setCaptureNotes(!captureNotes),
      allowed: isImportSharedNotesEnabled,
    },
    {
      key: 'inviteMods',
      label: intl.formatMessage(intlMessages.sendInvitationToMods),
      checked: inviteMods,
      onChange: () => setInviteMods(!inviteMods),
      allowed: true,
    },
    {
      key: 'inheritLockSettings',
      inputId: 'inheritLockSettingsCheckbox',
      label: intl.formatMessage(intlMessages.inheritLockSettings),
      checked: inheritLockSettings,
      onChange: () => setInheritLockSettings(!inheritLockSettings),
      allowed: isLockSettingsEnabled,
    },
  ], [freeJoin, record, captureSlides, captureNotes, inviteMods, inheritLockSettings,
    isBreakoutRecordable, isImportPresentationWithAnnotationsEnabled,
    isImportSharedNotesEnabled, offerRecordingForBreakouts, forceRecord, isLockSettingsEnabled]);

  return (
    <Styled.PanelContent>
      <PanelHeader
        panelId={PANELS.BREAKOUT}
        title={intl.formatMessage(intlMessages.breakoutTitle)}
        closeButtonLabel={intl.formatMessage(intlMessages.dismissLabel)}
      />
      <Styled.Separator />

      <CreateTimerPicker
        minBreakoutTime={MIN_BREAKOUT_TIME}
        onDurationChange={handleDurationChange}
        durationProblem={durationProblem}
      />

      <Styled.Separator />

      <Styled.ControlsRow>
        <Styled.RoomCountControl
          className="bbb-breakout-room-count"
          role="group"
          aria-labelledby="breakoutRoomCountLabel"
        >
          <span id="breakoutRoomCountLabel">{intl.formatMessage(intlMessages.numberOfRooms)}</span>
          <TooltipContainer title={intl.formatMessage(intlMessages.decreaseRooms)}>
            <Styled.RoomCountArrow
              onClick={decreaseRooms}
              disabled={numberOfRooms <= MIN_BREAKOUT_ROOMS}
              aria-label={intl.formatMessage(intlMessages.decreaseRooms)}
              data-test="decreaseRooms"
            >
              ‹
            </Styled.RoomCountArrow>
          </TooltipContainer>
          <Styled.RoomCountValue role="status">
            {roomPadNum(numberOfRooms)}
          </Styled.RoomCountValue>
          <TooltipContainer title={intl.formatMessage(intlMessages.increaseRooms)}>
            <Styled.RoomCountArrow
              onClick={increaseRooms}
              disabled={numberOfRooms >= MAX_BREAKOUT_ROOMS}
              aria-label={intl.formatMessage(intlMessages.increaseRooms)}
              data-test="increaseRooms"
            >
              ›
            </Styled.RoomCountArrow>
          </TooltipContainer>
        </Styled.RoomCountControl>
        {/* @ts-ignore */}
        <Styled.RandomAssignBtn
          color="primary"
          icon={assignmentState === 'allAssigned' ? 'undo' : 'random'}
          label={assignBtnProps.label}
          hideLabel
          tooltipLabel={assignBtnProps.tooltip}
          onClick={handleRandomAssign}
          data-test={assignBtnProps.dataTest}
        />
      </Styled.ControlsRow>

      <Styled.MoreOptionsToggle
        data-test="moreOptionsToggle"
        onClick={() => setMoreOptionsOpen(!moreOptionsOpen)}
        aria-label={intl.formatMessage(intlMessages.moreOptions)}
        aria-expanded={moreOptionsOpen}
        aria-controls="breakout-more-options"
      >
        <Styled.ExpandIcon $expanded={moreOptionsOpen}>
          <ExpandMoreIcon />
        </Styled.ExpandIcon>
        {intl.formatMessage(intlMessages.moreOptions)}
      </Styled.MoreOptionsToggle>
      <Styled.MoreOptionsContent id="breakout-more-options" $expanded={moreOptionsOpen}>
        {optionsConfig.filter((o) => o.allowed).map((opt) => {
          const switchId = (opt as { inputId?: string }).inputId ?? `opt-${opt.key}`;
          return (
            <Styled.OptionRow key={opt.key}>
              <BBBToggle
                id={switchId}
                checked={opt.checked}
                onChange={opt.onChange}
                disabled={(opt as { disabled?: boolean }).disabled}
                label={opt.label}
              />
            </Styled.OptionRow>
          );
        })}
      </Styled.MoreOptionsContent>

      <Styled.ScrollContent ref={scrollContainerRef} onDragOver={handleScrollDragOver}>
        {infoBannerVisible && (
          <Styled.InfoBanner>
            <Styled.InfoIcon>ℹ</Styled.InfoIcon>
            <Styled.InfoText>
              <strong>{intl.formatMessage(intlMessages.infoBannerTitle)}</strong>
              {intl.formatMessage(intlMessages.infoBannerText)}
              {' '}
              <Styled.InfoGotItBtn
                type="button"
                onClick={() => setInfoBannerVisible(false)}
                aria-label={intl.formatMessage(intlMessages.infoBannerGotIt)}
              >
                {intl.formatMessage(intlMessages.infoBannerGotIt)}
              </Styled.InfoGotItBtn>
            </Styled.InfoText>
            <Styled.InfoClose
              onClick={() => setInfoBannerVisible(false)}
              aria-label={intl.formatMessage(intlMessages.infoBannerClose)}
            >
              ✕
            </Styled.InfoClose>
          </Styled.InfoBanner>
        )}

        <RoomManagmentState
          numberOfRooms={numberOfRooms}
          users={users}
          RendererComponent={SidebarRoomAssignment}
          runningRooms={[]}
          setRoomsRef={setRoomsRef}
          setMoveRegisterRef={setMoveRegisterRef}
          setFormIsValid={setLeastOneUserIsValid}
          roomPresentations={roomPresentations}
          setRoomPresentations={setRoomPresentations}
          presentations={presentations}
          currentPresentation={currentPresentation}
          currentSlidePrefix={CURRENT_SLIDE_PREFIX}
          getRoomPresentation={getRoomPresentation}
          isUpdate={false}
          setNumberOfRooms={setNumberOfRooms}
          groups={groups}
          freeJoin={freeJoin}
          randomlyAssignFunction={(fn: () => void) => { randomlyAssignFunction.current = fn; }}
          randomlyAssignModeratorsFunction={(fn: () => void) => { randomlyAssignModeratorsFunction.current = fn; }}
          resetAssignmentsFunction={(fn: () => void) => { resetAssignmentsFunction.current = fn; }}
          onAssignmentStateChange={setAssignmentState}
          isMobile={false}
        />
      </Styled.ScrollContent>

      {(() => {
        const startButton = (
          <Styled.StartButtonWrapper>
            <BBButton
              variant="primary"
              className="bbb-action-button bbb-action-button--primary"
              disabled={!canStart}
              onClick={handleCreateRoom}
              label={intl.formatMessage(intlMessages.startLabel)}
              dataTest="createBreakoutRoomsButton"
              fullWidth
            />
          </Styled.StartButtonWrapper>
        );
        return tooltipText ? (
          <TooltipContainer title={tooltipText}>
            {startButton}
          </TooltipContainer>
        ) : startButton;
      })()}
    </Styled.PanelContent>
  );
};

export default SidebarCreateBreakout;
