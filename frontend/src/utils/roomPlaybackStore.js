const listeners = new Set();

let state = {
  roomId: null,
  track: null,
  isPlaying: false,
  currentTime: 0,
  duration: 0,
  volume: 0.8,
  isListening: true,
  controls: null,
  activation: 0,
};

function emitChange() {
  listeners.forEach((listener) => listener());
}

export function getRoomPlaybackState() {
  return state;
}

export function subscribeToRoomPlayback(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function updateRoomPlayback(nextState) {
  const trackChanged = nextState.roomId !== state.roomId
    || nextState.track?.id !== state.track?.id;
  const startedPlaying = !state.isPlaying && Boolean(nextState.isPlaying);

  state = {
    ...state,
    ...nextState,
    activation: state.activation + (trackChanged || startedPlaying ? 1 : 0),
  };
  emitChange();
}

export function clearRoomPlayback(roomId) {
  if (roomId != null && state.roomId !== roomId) return;

  state = {
    roomId: null,
    track: null,
    isPlaying: false,
    currentTime: 0,
    duration: 0,
    volume: 0.8,
    isListening: true,
    controls: null,
    activation: state.activation,
  };
  emitChange();
}
