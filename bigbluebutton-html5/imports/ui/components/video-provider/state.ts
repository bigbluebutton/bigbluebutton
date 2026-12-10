import { makeVar, useReactiveVar } from '@apollo/client';
import type { ConnectingStream, Stream } from './types';
import type { GridPagesInput } from './grid-pages';

interface State {
  isConnecting: boolean;
  isConnected: boolean;
  currentVideoPageIndex: number;
  numberOfPages: number;
  pageSize: number;
  paginationEnabled: boolean;
  // Who the pages reach: everyone the grid can show, or the active cameras.
  pageTotalKind: 'participants' | 'cameras' | null;
  pageTotal: number;
  // The page plan's inputs, so the Layout view can count pages for another value.
  gridPagesInput: Omit<GridPagesInput, 'tilesPerPage' | 'cameraCap'> | null;
  pagedStreamCount: number;
  pagedPrivilegedCount: number;
  userId: string | null;
}

const videoState = makeVar<State>({
  isConnecting: false,
  isConnected: false,
  currentVideoPageIndex: 0,
  numberOfPages: 0,
  pageSize: 0,
  paginationEnabled: false,
  pageTotalKind: null,
  pageTotal: 0,
  gridPagesInput: null,
  pagedStreamCount: 0,
  pagedPrivilegedCount: 0,
  userId: null,
});

const useVideoState = () => useReactiveVar(videoState);

const setVideoState = (state: Partial<State>) => {
  videoState({
    ...videoState(),
    ...state,
  });
};

const getVideoState = () => videoState();

const connectingStream = makeVar<ConnectingStream | null>(null);

const useConnectingStream = (streams?: Stream[]) => {
  const connecting = useReactiveVar(connectingStream);

  if (!connecting) return null;

  const hasStream = streams && streams.find((s) => s.stream === connecting.stream);

  if (hasStream) {
    return null;
  }

  return connecting;
};

const setConnectingStream = (stream: ConnectingStream | null) => {
  connectingStream(stream);
};

const getConnectingStream = () => connectingStream();

// Cameras this client asked to stop (ie not server-initiated)
const expectedStreamStops = new Set<string>();

const expectStreamStop = (stream: string) => {
  expectedStreamStops.add(stream);
};

const consumeExpectedStreamStop = (stream: string) => expectedStreamStops.delete(stream);

export {
  useVideoState,
  setVideoState,
  getVideoState,
  expectStreamStop,
  consumeExpectedStreamStop,
  useConnectingStream,
  getConnectingStream,
  setConnectingStream,
};

export default {
  useVideoState,
  setVideoState,
  getVideoState,
  useConnectingStream,
  getConnectingStream,
  setConnectingStream,
};
