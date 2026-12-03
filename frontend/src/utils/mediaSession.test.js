import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createMediaSessionActionHandlers,
  registerMediaSessionActions,
} from './mediaSession.js';

test('Media Session seekto accepts position zero', () => {
  const positions = [];
  const handlers = createMediaSessionActionHandlers({
    play() {},
    pause() {},
    previous() {},
    next() {},
    seek: (position) => positions.push(position),
    getCurrentTime: () => 20,
  });

  handlers.seekto({ seekTime: 0 });

  assert.deepEqual(positions, [0]);
});

test('Media Session registration ignores unsupported actions and removes registered handlers', () => {
  const handlersByAction = new Map();
  const mediaSession = {
    setActionHandler(action, handler) {
      if (action === 'unsupported') {
        const error = new Error('Unsupported action');
        error.name = 'NotSupportedError';
        throw error;
      }
      handlersByAction.set(action, handler);
    },
  };
  const cleanup = registerMediaSessionActions(mediaSession, {
    play() {},
    unsupported() {},
  });

  assert.equal(handlersByAction.has('play'), true);
  assert.equal(handlersByAction.has('unsupported'), false);

  cleanup();

  assert.equal(handlersByAction.get('play'), null);
});
