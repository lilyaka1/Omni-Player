import assert from 'node:assert/strict';
import test from 'node:test';
import { notifyTrackAction } from './trackActions.js';
import { showToast, subscribeToToasts } from './toast.js';

test('track action notifications interpolate messages and deduplicate repeats', () => {
  const notifications = [];
  const unsubscribe = subscribeToToasts((notification) => notifications.push(notification));

  try {
    notifyTrackAction('playlistAdded', { name: 'Road trip' });
    notifyTrackAction('playlistAdded', { name: 'Road trip' });
    notifyTrackAction('playlistAdded', { name: 'Focus' });

    assert.equal(notifications.length, 2);
    assert.deepEqual(
      notifications.map(({ type, message }) => [type, message]),
      [
        ['success', 'Трек добавлен в плейлист «Road trip»'],
        ['success', 'Трек добавлен в плейлист «Focus»'],
      ],
    );
  } finally {
    unsubscribe();
  }
});

test('legacy toast calls normalize unknown types to info', () => {
  const notifications = [];
  const unsubscribe = subscribeToToasts((notification) => notifications.push(notification));

  try {
    showToast('Подключение установлено', '');
    assert.equal(notifications[0].type, 'info');
  } finally {
    unsubscribe();
  }
});
