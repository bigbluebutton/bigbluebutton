import type {
  InternalRoomOptions,
  TrackPublishOptions,
  LogLevel,
} from 'livekit-client';

export interface MeetingClientSettings {
  public: Public
  private: Private
}

export interface Public {
  app: App
  externalVideoPlayer: ExternalVideoPlayer
  kurento: Kurento
  poll: Poll
  captions: Captions
  timer: Timer
  chat: Chat
  multiFunctionalMode: MultiFunctionalMode
  userReaction: UserReaction
  notes: Notes
  layout: Layout
  sidebarNavigation: SidebarNavigation
  sharedNotes: SharedNotes
  media: Media
  stats: Stats
  presentation: Presentation
  fileUpload: FileUpload
  user: User
  userList: UserList
  whiteboard: Whiteboard
  clientLog: ClientLog
  virtualBackgrounds: VirtualBackgrounds
}
export interface FileUpload {
  maxFileSizeKb: number
  maxConcurrentUploads: number
  uploadTimeoutMs: number
}
export interface Locales {
  locale: string
  name: string
}
export interface PreFlightRoomModes {
  enabled: boolean
}
export interface PreFlight {
  enabled: boolean
  roomModes: PreFlightRoomModes
}
export interface App {
  mobileFontSize: string
  desktopFontSize: string
  autoJoin: boolean
  preFlight: PreFlight
  listenOnlyMode: boolean
  forceListenOnly: boolean
  skipCheck: boolean
  skipCheckOnJoin: boolean
  enableDynamicAudioDeviceSelection: boolean
  skipEchoTestIfPreviousDevice: boolean
  clientTitle: string
  bbbServerVersion: string
  displayBbbServerVersion: boolean
  copyright: string
  html5ClientBuild: string
  helpLink: string
  delayForUnmountOfSharedNote: number
  bbbTabletApp: BbbTabletApp
  cdn: string
  basename: string
  bbbWebBase: string
  learningDashboardBase: string
  customStyleUrl: string | null
  darkTheme: DarkTheme
  askForConfirmationOnLeave: boolean
  wakeLock: WakeLock
  allowDefaultLogoutUrl: boolean
  skipMeetingEnded: boolean
  enableGuestLobbyMessage: boolean
  showGuestLobbyWaitingQueuePosition: boolean
  enableLimitOfViewersInWebcam: boolean
  enableMultipleCameras: boolean
  enableCameraAsContent: boolean
  enableWebcamSelectorButton: boolean
  enableTalkingIndicator: boolean
  enableCameraBrightness: boolean
  mirrorOwnWebcam: boolean
  viewersInWebcam: number
  allowLogout: boolean
  allowFullscreen: boolean
  preloadNextSlides: number
  warnAboutUnsavedContentOnMeetingEnd: boolean
  audioCaptions: AudioCaptions
  smartTriggers: SmartTriggers
  /** @deprecated superseded by smartTriggers.talkingWhileMuted */
  mutedAlert?: Partial<MutedAlert>
  appsGallery: AppsGallery
  remainingTimeThresholdInMinutes: number
  remainingTimeAlertThresholdArray: number[]
  enableDebugWindow: boolean
  breakouts: Breakouts
  showAllAvailableLocales: boolean
  showAudioFilters: boolean
  audioFilterStorage: 'session' | 'local'
  reactionsButton: ReactionsButton
  emojiRain: EmojiRain
  enableNetworkStats: boolean
  enableCopyNetworkStatsButton: boolean
  userSettingsStorage: 'local' | 'session'
  defaultSettings: DefaultSettings
  showShortcutsInTooltips: boolean
  shortcuts: Shortcuts
  branding: Branding
  connectionTimeout: number
  showHelpButton: boolean
  fallbackOnEmptyLocaleString: boolean
  maxMutationPayloadSize: number
  enableApolloDevTools: boolean
  terminateAndRetryConnection: number
  timeoutBeforeRedirectOnMeetingEnd: number | null
  showConnectionErrors: number[]
}

export interface BbbTabletApp {
  enabled: boolean
  iosAppStoreUrl: string
  iosAppUrlScheme: string
}

export interface DarkTheme {
  enabled: boolean
  autoDetectFromSystem: boolean
}

export interface WakeLock {
  enabled: boolean
}

export interface AudioCaptions {
  alwaysVisible: boolean
  enabled: boolean
  mobile: boolean
  provider: string
  speechProcessing: 'cloud' | 'local' | 'auto'
  showInSidebarNavigation: boolean
  language: Language
  // settings.yml ships `terms:` with no value, which reaches the client as an
  // explicit null — the defaults merge leaves it as-is, so read sites guard.
  terms: Record<string, string> | null
  /** @deprecated superseded by smartTriggers.speechNotTranscribed */
  microphoneAlert?: Partial<MicrophoneAlert>
}

export interface MicrophoneAlert {
  enabled: boolean
  helpLink: string
  threshold: number
  speakingThreshold: number
  duration: number
}

export interface Language {
  available: string[]
  forceLocale: boolean
  defaultSelectLocale: boolean
  locale: string
}

export interface MutedAlert {
  enabled: boolean
  threshold: number
  duration: number
}

export interface SmartTrigger {
  enabled: boolean
}

export interface TalkingWhileMutedSmartTrigger extends SmartTrigger {
  speechThresholdDb: number
  hideAfterMs: number
}

export interface SpeechNotTranscribedSmartTrigger extends SmartTrigger {
  speechThresholdDb: number
  afterSpeakingSeconds: number
  hideAfterMs: number
  helpLink: string
}

export interface SmartTriggers {
  enabled: boolean
  talkingWhileMuted: TalkingWhileMutedSmartTrigger
  speechNotTranscribed: SpeechNotTranscribedSmartTrigger
}

export interface AppsGallery {
  maxPinnedApps: number
}

export interface Breakouts {
  allowUserChooseRoomByDefault: boolean
  offerRecordingForBreakouts: boolean
  recordRoomByDefault: boolean
  captureWhiteboardByDefault: boolean
  captureSharedNotesByDefault: boolean
  sendInvitationToAssignedModeratorsByDefault: boolean
  inheritLockSettingsByDefault: boolean
  breakoutRoomMinimum: number
  breakoutRoomLimit: number
  allowPresentationManagementInBreakouts: boolean
  lockBreakoutRecordingSetting: boolean
}

export interface RaiseHandActionButton {
  enabled: boolean
  centered: boolean
}

export interface ReactionsButton {
  enabled: boolean
}

export interface EmojiRain {
  enabled: boolean
  numberOfEmojis: number
  emojiSize: number
}

export interface Transcription {
  partialUtterances: boolean
  minUtteranceLength: number
}

export interface DefaultSettings {
  application: Application
  audio: Audio
  dataSaving: DataSaving
  transcription: Transcription
}

export interface Application {
  animations: boolean
  chatAudioAlerts: boolean
  chatPushAlerts: boolean
  userJoinAudioAlerts: boolean
  userJoinPushAlerts: boolean
  userLeaveAudioAlerts: boolean
  userLeavePushAlerts: boolean
  raiseHandAudioAlerts: boolean
  raiseHandPushAlerts: boolean
  guestWaitingAudioAlerts: boolean
  guestWaitingPushAlerts: boolean
  muteUnmuteAudioAlerts: boolean
  wakeLock: boolean
  paginationEnabled: boolean
  whiteboardToolbarAutoHide: boolean
  recordingIndicatorAutoCollapse: boolean
  selfViewDisable: boolean
  pushToTalkEnabled: boolean
  autoCloseReactionsBar: boolean
  directLeaveButton: boolean
  darkTheme: boolean
  webcamBorderHighlightColor: number[]
  fallbackLocale: string
  overrideLocale: string | null
  audioWasmProcessing: boolean
}

export interface Audio {
  inputDeviceId: string
  outputDeviceId: string
  processingMode: 'voiceIsolation' | 'advanced' | 'standard' | 'original'
}

export interface DataSaving {
  viewParticipantsWebcams: boolean
  viewScreenshare: boolean
}

export interface Shortcuts {
  openOptions: ShortcutSetting
  toggleUserList: ShortcutSetting
  openLeaveMenu: ShortcutSetting
  toggleMute: ShortcutSetting
  joinAudio: ShortcutSetting
  leaveAudio: ShortcutSetting
  togglePublicChat: ShortcutSetting
  hidePrivateChat: ShortcutSetting
  closePrivateChat: ShortcutSetting
  raiseHand: ShortcutSetting
  openActions: ShortcutSetting
  openDebugWindow: ShortcutSetting
}

export interface ShortcutSetting {
  accesskey: string
}

export interface Branding {
  displayBrandingArea: boolean
}

export interface ExternalVideoPlayer {
  enabled: boolean
}

export interface Kurento {
  wsUrl: string
  cameraWsOptions: CameraWsOptions
  gUMTimeout: number
  signalCandidates: boolean
  restartIce: RestartIce
  traceLogs: boolean
  cameraTimeouts: CameraTimeouts
  screenshare: Screenshare
  cameraProfiles: CameraProfile[]
  enableScreensharing: boolean
  enableVideo: boolean
  enableVideoMenu: boolean
  enableVideoPin: boolean
  autoShareWebcam: boolean
  skipVideoPreview: boolean
  skipVideoPreviewOnFirstJoin: boolean
  skipVideoPreviewIfPreviousDevice: boolean
  cameraSortingModes: CameraSortingModes
  cameraQualityThresholds: CameraQualityThresholds
  pagination: Pagination
  paginationThresholds: PaginationThresholds
  videoMediaServer?: string
}

export interface RestartIce {
  audio: RestartIceOptions
  video: RestartIceOptions
  screenshare: RestartIceOptions
}

export interface RestartIceOptions {
  enabled: boolean
  retries: number
}

export interface CameraWsOptions {
  connectionTimeout: number
  maxRetries: number
  debug: boolean
  heartbeat: Heartbeat
}

export interface Heartbeat {
  interval: number
  delay: number
  reconnectOnFailure: boolean
}

export interface CameraTimeouts {
  baseTimeout: number
  maxTimeout: number
}

export interface Screenshare {
  showButtonForNonPresenters: boolean
  enableVolumeControl: boolean
  subscriberOffering: boolean
  bitrate: number
  mediaTimeouts: MediaTimeouts
  constraints: Constraints
}

export interface MediaTimeouts {
  maxConnectionAttempts: number
  baseTimeout: number
  baseReconnectionTimeout: number
  maxTimeout: number
  timeoutIncreaseFactor: number
}

export interface Constraints {
  video: Video
  audio: boolean
}

export interface Video {
  frameRate: FrameRate
  width: Width
  height: Height
}

export interface FrameRate {
  ideal: number
  max: number
}

export interface Width {
  max: number
}

export interface Height {
  max: number
}

export interface CameraProfile {
  id: string
  name: string
  bitrate: number
  hidden?: boolean
  default?: boolean
  constraints?: Constraints2
}

export interface Constraints2 {
  width?: ConstrainULong
  height?: ConstrainULong
  frameRate?: ConstrainDouble
}

export interface CameraSortingModes {
  defaultSorting: string
  paginationSorting: string
  showAudioOnlyOnFirstPage: boolean
  maxAudioOnlyUsers: number
  partitionPrivilegedStreams: boolean
}

export interface CameraQualityThresholds {
  enabled: boolean
  applyConstraints: boolean
  privilegedStreams: boolean
  debounceTime: number
  thresholds: Threshold[]
}

export interface Threshold {
  threshold: number
  profile: string
}

export interface Pagination {
  paginationToggleEnabled: boolean
  paginationToggleModeratorOnly?: boolean
  pageChangeDebounceTime: number
  desktopPageSizes: DesktopPageSizes
  mobilePageSizes: MobilePageSizes
  gridEnabled?: boolean
  desktopGridSizes: DesktopGridSizes
  mobileGridSizes: MobileGridSizes
}

export interface DesktopPageSizes {
  moderator: number
  viewer: number
}

export interface MobilePageSizes {
  moderator: number
  viewer: number
}

export interface DesktopGridSizes {
  moderator: number
  viewer: number
}

export interface MobileGridSizes {
  moderator: number
  viewer: number
}

export interface PaginationThresholds {
  enabled: boolean
  thresholds: Threshold2[]
}

export interface Threshold2 {
  users: number
  desktopPageSizes: DesktopPageSizes2
}

export interface DesktopPageSizes2 {
  moderator: number
  viewer: number
}

export interface Poll {
  enabled: boolean
  allowCustomResponseInput: boolean
  maxCustom: number
  maxTypedAnswerLength: number
  chatMessage: boolean
  quickPollConfirmationStep: boolean
  quiz: {
    enabled: boolean
    quickPollCorrectAnswerSuffix: string
  }
}

export interface Captions {
  background: string
  maxTextLength: number
  font: Font
  lines: number
  time: number
  locales: Locales[]
  lineLimit: number
  captionLimit: number
}

export interface Font {
  color: string
  family: string
  size: string
}

export interface TimerMusic {
  enabled: boolean
  volume: number
  track1: string
  track2: string
  track3: string
}

export interface Timer {
  enabled: boolean
  time: number
  music: TimerMusic
  maxHours: number
  presets: number[]
  quickAddButtons: number[]
  serverSyncTimeInterval: number
}

export interface Chat {
  enabled: boolean
  itemsPerPage: number
  enableSaveAndCopyPublicChat: boolean
  startClosed: boolean
  min_message_length: number
  max_message_length: number
  maxAttachmentsPerMessage: number
  imageAttachments: {
    enabled: boolean
  }
  type_system: string
  type_public: string
  type_private: string
  system_userid: string
  system_username: string
  public_id: string
  public_group_id: string
  public_userid: string
  public_username: string
  storage_key: string
  system_messages_keys: SystemMessagesKeys
  typingIndicator: TypingIndicator
  mentions: Mentions
  moderatorChatEmphasized: boolean
  privateMessageReadFeedback: MessageReadFeedback
  autoConvertEmoji: boolean
  emojiPicker: EmojiPicker
  disableEmojis: string[]
  markdownImageAllowed: boolean
  toolbar: string[]
  announcePresenterChangeInChat: boolean
}

export interface MultiFunctionalMode {
  enabled: boolean;
}

export interface SystemMessagesKeys {
  chat_clear: string
  chat_poll_result: string
  chat_exported_presentation: string
  chat_status_message: string
}

export interface TypingIndicator {
  enabled: boolean
  showNames: boolean
}

export interface Mentions {
  pickerLimit: number
  pickerDebounceMs: number
  maxWords: number
}

export interface MessageReadFeedback {
  enabled: boolean
}

export interface EmojiPicker {
  enable: boolean
}

export interface UserReaction {
  enabled: boolean
  expire: number
  reactions: Reaction[]
}

export interface Reaction {
  id: string
  native: string
}

export interface Notes {
  enabled: boolean
  id: string
  pinnable: boolean
}

export interface Layout {
  hidePresentationOnJoin: boolean
  showParticipantsOnLogin: boolean
  showSessionDetailsOnJoin: boolean
  showScreenshareQuickSwapButton: boolean
  showLeaveSessionLabel: boolean
  layoutViewEnabled?: boolean
  usersPerUserListPage: number
  syncCameraDockSizeAndPosition: boolean
}

export interface SidebarNavigationButtons {
  top: string[]
  center: string[]
  bottom: string[]
}

export interface SidebarNavigation {
  appsToLabelAsNew: string[]
  buttons: SidebarNavigationButtons
}

export interface SharedNotes {
  serverHostname: string
  maxDocumentChars: number
  maxLengthForContentUpdate: number
  staticFormattingToolbar: boolean
  importMarkdownEnabled: boolean
  exportMarkdownEnabled: boolean
}

export interface Media {
  audio: Audio2
  screenshare: Screenshare2,
  stunTurnServersFetchAddress: string
  cacheStunTurnServers: boolean
  fallbackStunServer: string
  forceRelay: boolean
  forceRelayOnFirefox: boolean
  mediaTag: string
  echoTestNumber: string
  listenOnlyCallTimeout: number
  transparentListenOnly: boolean
  fullAudioOffering: boolean
  listenOnlyOffering: boolean
  toggleMuteThrottleTime: number
  localEchoTest: LocalEchoTest
  // Commented out in settings.yml: absence means "do not set networkPriority
  // on sender encodings at all", so it must stay absent from the defaults.
  networkPriorities?: MediaNetworkPriorities
  muteAudioOutputWhenAway: boolean
  skipInitialCamEnumeration: boolean
  // Commented out in settings.yml: keyed by audio error code, absent unless
  // the deployment sets it.
  audioTroubleshootingLinks?: Record<string, string>
  screenshareTroubleshootingLinks: Record<string, string>
  livekit: LiveKitSettings
}

export interface LiveKitPresetConfig {
  width?: number
  height?: number
  maxBitrate?: number
  maxFramerate?: number
  priority?: RTCPriorityType
}

export interface LiveKitCameraSettings {
  publishOptions?: TrackPublishOptions
  presets?: LiveKitPresetConfig[]
}

export interface LiveKitScreenShareSettings {
  publishOptions?: TrackPublishOptions
  presets?: LiveKitPresetConfig[]
  constraints?: Constraints
}

export interface LiveKitAudioSettings {
  publishOptions?: TrackPublishOptions
  unpublishOnMute?: boolean
  unpublishAfterMuteMs?: number
  useLiveKitAudioState?: boolean
}

export type LastNAudioConfig = {
  enabled: boolean;
  audibleSize: number;
  standbySize: number;
  speechHoldMs: number;
  minAudibleMs: number;
  standbyGraceMs: number;
};

export type SelectiveSubscriptionConfig = {
  enabled: boolean;
  audioSubscriptionPoolSize: number;
  muteDebounceMs: number;
  lastN?: LastNAudioConfig;
};

export interface LiveKitSettings {
  url?: string
  selectiveSubscription?: SelectiveSubscriptionConfig
  logLevel?: LogLevel
  sdkLogBridge?: boolean
  roomOptions?: Partial<InternalRoomOptions>
  reconnectOnFatalFailures?: boolean
  negotiationProbe?: boolean
  forceRelay?: boolean
  forceRelayOnFirefox?: boolean
  audio?: LiveKitAudioSettings
  camera?: LiveKitCameraSettings
  screenshare?: LiveKitScreenShareSettings
}

export interface AudioWasmProcessingSettings {
  enabled: boolean
  provider?: 'bbba' | 'workadventureDtln'
  intensity?: number
  // See: https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackConstraints
  constraints?: Record<string, unknown>
}

export interface Audio2 {
  defaultFullAudioBridge: string
  defaultListenOnlyBridge: string
  retryThroughRelay: boolean
  allowAudioJoinCancel: boolean
  micActivitySampleInterval: number
  audioWasmProcessing?: AudioWasmProcessingSettings
  // See: https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackConstraints
  microphoneConstraints?: Record<string, unknown>
}

export interface Screenshare2 {
  showButtonForNonPresenters: boolean
  enableOnMobile: boolean
}

export interface LocalEchoTest {
  enabled: boolean
  initialHearingState: boolean
  useRtcLoopbackInChromium: boolean
  delay: Delay
}

export interface MediaNetworkPriorities {
  audio: RTCPriorityType
  webcam: RTCPriorityType
  screenshare: RTCPriorityType
}

export interface Delay {
  enabled: boolean
  delayTime: number
  maxDelayTime: number
}

export interface Stats {
  enabled: boolean
  interval: number
  probes: number
  timeout: number
  logMediaStats: LogMediaStats
  notification: Notification
  loss: StatsThresholds
  rtt: StatsThresholds
}

export interface StatsThresholds {
  warning: number
  danger: number
  critical: number
}

export interface LogMediaStats {
  enabled: boolean;
  additionalStatsTypes: StatsTypes;
}

export interface StatsTypes {
  common?: string[];
  audio?: string[];
  video?: string[];
  screenshare?: string[];
}

export interface Notification {
  warning: boolean
  error: boolean
}

export interface Presentation {
  allowDownloadOriginal: boolean
  allowDownloadWithAnnotations: boolean
  allowSnapshotOfCurrentSlide: boolean
  restoreOnUpdate: boolean
  uploadEndpoint: string
  fileUploadConstraintsHint: boolean
  insertPagesEnabled: boolean
  mirroredFromBBBCore: MirroredFromBbbcore
  uploadValidMimeTypes: UploadValidMimeType[]
}

export interface MirroredFromBbbcore {
  uploadSizeMax: number
  uploadPagesMax: number
}

export interface UploadValidMimeType {
  extension: string
  mime: string
}

export interface User {
  role_moderator: string
  role_viewer: string
  label: Label
}

interface Search {
  enabled: boolean
}

export interface UserList {
  searchBar: Search
}

export interface Label {
  presenter: boolean;
  moderator: boolean
  mobile: boolean
  guest: boolean
  sharingWebcam: boolean
  bot: boolean
}

export interface Whiteboard {
  annotationsQueueProcessInterval: number
  cursorInterval: number
  pointerDiameter: number
  maxStickyNoteLength: number
  maxNumberOfAnnotations: number
  maxNumberOfActiveUsers: number
  maxHistoryStackSize: number
  slideSwapDecodeTimeoutMs: number
  wheelZoomRequiresCtrl: boolean
  lockToolbarTools: boolean
  annotations: Annotations
  allowInfiniteWhiteboard: boolean
  allowInfiniteWhiteboardInBreakouts: boolean
  allowInfiniteWhiteboardPanForViewers: boolean
  locales: string[]
  styles: Styles
  toolbar: Toolbar
}

export interface Annotations {
  status: Status
}

export interface Status {
  start: string
  update: string
  end: string
}

export interface Styles {
  colorStyle: string
  dashStyle: string
  fillStyle: string
  fontStyle: string
  sizeStyle: string
  text: Text
}

export interface Text {
  family: string
}

export interface Toolbar {
  multiUserPenOnly: boolean
  initialSelectedTool: string
  presenterTools: string[]
  multiUserTools: string[]
}

export interface Color {
  label: string
  value: string
}

export interface Thickness {
  value: number
}

export interface FontSize {
  value: number
}

export interface ClientLog {
  console: Console
  external: External
}

export interface Console {
  enableRuntimeErrorLogging: boolean
  enabled: boolean
  level: string
}

export interface External {
  enabled: boolean
  level: string
  url: string
  method: string
  throttleInterval: number
  flushOnClose: boolean
  logTag: string
}

export interface VirtualBackgrounds {
  enabled: boolean
  enableVirtualBackgroundUpload: boolean
  storedOnBBB: boolean
  showThumbnails: boolean
  imagesPath: string
  thumbnailsPath: string
  fileNames: string[]
}

export interface Private {
  analytics: Analytics
  app: App2
}

export type Analytics = Record<string, never>

export interface App2 {
  host: string
  localesUrl: string
}

export interface Metrics {
  queueMetrics: boolean
  metricsDumpIntervalMs: number
  metricsFolderPath: string
  removeMeetingOnEnd: boolean
}

export interface Channels {
  toAkkaApps: string
  toThirdParty: string
}

export default MeetingClientSettings;
