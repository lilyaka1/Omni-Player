import assert from 'node:assert/strict';
import test from 'node:test';

test('queue additions are idempotent by track ID', async () => {
  globalThis.localStorage = {
    getItem: () => null,
    setItem: () => {},
  };
  const { default: queue } = await import('./QueueStore.js');

  try {
    queue.clearQueue();
    queue.addTrack({ id: 42, title: 'First' });
    queue.addTrack({ id: '42', title: 'Duplicate' });
    queue.addTracks([
      { id: 42, title: 'Existing duplicate' },
      { id: 43, title: 'Second' },
      { id: '43', title: 'Within-batch duplicate' },
    ]);

    assert.deepEqual(queue.getQueue().map((track) => track.id), [42, 43]);
  } finally {
    queue.clearQueue();
    delete globalThis.localStorage;
  }
});
