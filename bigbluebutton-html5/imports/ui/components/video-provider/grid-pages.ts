export interface GridPagesInput {
  // Tiles a page holds, privileged cameras included.
  tilesPerPage: number;
  // Other cameras a page may play; 0 means no cap.
  cameraCap: number;
  // Own and pinned cameras, shown on every page.
  privilegedCount: number;
  // Other camera tiles, in page order.
  cameraCount: number;
  // Audio-only candidates that are not already a camera tile.
  audioOnlyCount: number;
  maxAudioOnly: number;
  // Users without a camera, in name order.
  avatarCount: number;
}

export interface GridPage {
  cameraStart: number;
  cameraCount: number;
  audioOnlyCount: number;
  avatarOffset: number;
  avatarCount: number;
}

// Consecutive users without a camera, in name order.
export interface AvatarRange {
  offset: number;
  limit: number;
}

// The rows to fetch for a range: whole blocks of blockSize around it (from row 0 when fromStart),
// so clients whose ranges fall in the same blocks share one server query.
export const avatarFetchRange = (
  range: AvatarRange,
  blockSize: number,
  fromStart = false,
): AvatarRange => {
  if (range.limit <= 0) return { offset: 0, limit: 0 };
  const size = Math.max(blockSize, 1);
  const offset = fromStart ? 0 : Math.floor(range.offset / size) * size;
  const end = Math.ceil((range.offset + range.limit) / size) * size;
  return { offset, limit: end - offset };
};

// Splits the grid into pages that reach every user. A page shows the privileged cameras,
// then up to the camera cap of the others. Users without a camera fill the rest, up to
// tilesPerPage. As in camera paging, audio-only tiles take camera slots of the first
// page, keeping at least one for a camera.
export const planGridPages = (input: GridPagesInput) => {
  const {
    tilesPerPage, cameraCap, privilegedCount, cameraCount, audioOnlyCount, maxAudioOnly, avatarCount,
  } = input;
  const room = Math.max(tilesPerPage - privilegedCount, 1);
  const camerasPerPage = cameraCap > 0 ? Math.min(cameraCap, room) : room;
  const cameraSlotFloor = cameraCount > 0 ? 1 : 0;
  const audioOnly = Math.max(
    Math.min(audioOnlyCount, maxAudioOnly, camerasPerPage - cameraSlotFloor),
    0,
  );
  const firstPageCameras = Math.min(cameraCount, camerasPerPage - audioOnly);

  const camerasBefore = (page: number) => (page === 0
    ? 0
    : Math.min(cameraCount, firstPageCameras + (page - 1) * camerasPerPage));
  const avatarsBefore = (page: number) => (page === 0
    ? 0
    : Math.min(avatarCount, page * room - audioOnly - camerasBefore(page)));

  const cameraPageCount = cameraCount <= firstPageCameras
    ? 1
    : 1 + Math.ceil((cameraCount - firstPageCameras) / camerasPerPage);
  let pageCount = 1;
  while (camerasBefore(pageCount) < cameraCount || avatarsBefore(pageCount) < avatarCount) {
    pageCount += 1;
  }

  const pageAt = (page: number): GridPage => {
    const index = Math.min(Math.max(page, 0), pageCount - 1);
    const cameraStart = camerasBefore(index);
    const cameras = camerasBefore(index + 1) - cameraStart;
    const pageAudioOnly = index === 0 ? audioOnly : 0;
    const avatarOffset = avatarsBefore(index);
    return {
      cameraStart,
      cameraCount: cameras,
      audioOnlyCount: pageAudioOnly,
      avatarOffset,
      avatarCount: Math.max(Math.min(room - cameras - pageAudioOnly, avatarCount - avatarOffset), 0),
    };
  };

  return { pageCount, cameraPageCount, pageAt };
};

export default planGridPages;
