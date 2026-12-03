export function createMediaSessionActionHandlers({
  play,
  pause,
  previous,
  next,
  seek,
  getCurrentTime,
}) {
  return {
    play,
    pause,
    previoustrack: previous,
    nexttrack: next,
    seekto: ({ seekTime } = {}) => {
      if (Number.isFinite(seekTime)) seek(seekTime);
    },
    seekbackward: ({ seekOffset = 10 } = {}) => {
      seek(Math.max(0, getCurrentTime() - Math.max(0, seekOffset)));
    },
    seekforward: ({ seekOffset = 10 } = {}) => {
      seek(getCurrentTime() + Math.max(0, seekOffset));
    },
  };
}

export function registerMediaSessionActions(mediaSession, handlers) {
  if (!mediaSession?.setActionHandler) return () => {};

  const registeredActions = [];
  Object.entries(handlers).forEach(([action, handler]) => {
    try {
      mediaSession.setActionHandler(action, handler);
      registeredActions.push(action);
    } catch (error) {
      if (error?.name !== 'NotSupportedError') {
        console.warn(`Unable to register Media Session action "${action}"`, error);
      }
    }
  });

  return () => {
    registeredActions.forEach((action) => {
      try {
        mediaSession.setActionHandler(action, null);
      } catch (error) {
        if (error?.name !== 'NotSupportedError') {
          console.warn(`Unable to clear Media Session action "${action}"`, error);
        }
      }
    });
  };
}
