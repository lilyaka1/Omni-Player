import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearRoomPlayback,
  getRoomPlaybackState,
  updateRoomPlayback,
} from './roomPlaybackStore.js';

test('local room listening can disconnect without pausing shared playback', () => {
  updateRoomPlayback({
    roomId: 7,
    track: { id: 12 },
    isPlaying: true,
    isListening: true,
  });
  updateRoomPlayback({ isListening: false });

  assert.equal(getRoomPlaybackState().isListening, false);
  assert.equal(getRoomPlaybackState().isPlaying, true);

  clearRoomPlayback(7);
  assert.equal(getRoomPlaybackState().isListening, true);
});
