// The apply was sent, but the mode did not show in time: it can still land.
export default class RoomModeNotShownError extends Error {
  constructor() {
    super('the room did not show the mode');
    this.name = 'RoomModeNotShownError';
  }
}
