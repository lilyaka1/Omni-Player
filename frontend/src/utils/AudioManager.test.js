import assert from 'node:assert/strict';
import test from 'node:test';

class FakeAudio {
  constructor() {
    this.listeners = new Map();
    this.paused = true;
    this._src = '';
  }

  addEventListener(name, callback) {
    const callbacks = this.listeners.get(name) || [];
    callbacks.push(callback);
    this.listeners.set(name, callbacks);
  }

  removeAttribute(name) {
    if (name === 'src') this._src = '';
  }

  load() {}

  pause() {
    this.paused = true;
    this.listeners.get('pause')?.forEach((callback) => callback());
  }

  set src(value) {
    this._src = value;
  }

  get src() {
    return this._src;
  }
}

test('room and library playback use one audio element and room cleanup preserves library playback', async () => {
  globalThis.Audio = FakeAudio;
  globalThis.localStorage = {
    getItem: () => null,
    setItem: () => {},
  };
  const { default: audioManager } = await import('./AudioManager.js?shared-playback-test');
  const audioElement = audioManager.audio;

  try {
    audioManager.loadRoomTrack({ id: 17, title: 'Room track' }, '/stream/room');
    assert.equal(audioManager.audio, audioElement);
    assert.equal(audioManager.playbackSource, 'room');
    assert.equal(audioElement.src, '/stream/room');

    audioManager.loadTrack({ id: 42, title: 'Library track', playUrl: '/audio/42' });
    assert.equal(audioManager.audio, audioElement);
    assert.equal(audioManager.playbackSource, 'library');
    assert.equal(audioElement.src, '/audio/42');
    assert.equal(audioManager.clearRoomTrack(), false);
    assert.equal(audioManager.currentTrack.id, 42);
  } finally {
    audioManager.destroy();
    delete globalThis.Audio;
    delete globalThis.localStorage;
  }
});
