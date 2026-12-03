import { showToast } from './toast.js';

export const TRACK_ACTION_MESSAGES = Object.freeze({
  playlistAdded: { type: 'success', message: 'Трек добавлен в плейлист «{name}»' },
  playlistDuplicate: { type: 'info', message: 'Этот трек уже есть в плейлисте' },
  playlistNotFound: { type: 'error', message: 'Плейлист не найден' },
  playlistForbidden: { type: 'error', message: 'Нет прав на изменение плейлиста' },
  playlistError: { type: 'error', message: 'Не удалось изменить плейлист' },
  favoriteAdded: { type: 'success', message: 'Трек добавлен в избранное' },
  favoriteAlreadyAdded: { type: 'info', message: 'Трек уже находится в избранном' },
  favoriteRemoved: { type: 'success', message: 'Трек удалён из избранного' },
  favoriteError: { type: 'error', message: 'Не удалось изменить избранное' },
  queueAdded: { type: 'success', message: 'Трек добавлен в очередь' },
  queueDuplicate: { type: 'info', message: 'Трек уже находится в очереди' },
  queueRemoved: { type: 'success', message: 'Трек удалён из очереди' },
  queueCleared: { type: 'success', message: 'Очередь очищена' },
  queueEmpty: { type: 'info', message: 'Очередь пуста' },
  queueNextAlready: { type: 'info', message: 'Этот трек уже следующий' },
  queueMovedFirst: { type: 'success', message: 'Трек перемещён в начало очереди' },
  queueUpdatedByOther: { type: 'info', message: 'Очередь обновлена другим участником' },
  playbackStarted: { type: 'success', message: 'Воспроизведение началось' },
  playbackAlreadyPlaying: { type: 'info', message: 'Этот трек уже воспроизводится' },
  playbackPaused: { type: 'info', message: 'Воспроизведение приостановлено' },
  playbackResumed: { type: 'success', message: 'Воспроизведение продолжено' },
  playbackUnavailable: { type: 'warning', message: 'Трек недоступен для воспроизведения' },
  playbackNotFound: { type: 'error', message: 'Трек не найден' },
  playbackLoadError: { type: 'error', message: 'Не удалось загрузить трек' },
  playbackOffline: { type: 'error', message: 'Нет подключения к серверу' },
  trackReady: { type: 'success', message: 'Трек «{title}» готов к воспроизведению' },
  playbackEmptyPlaylist: { type: 'warning', message: 'В плейлисте нет треков для воспроизведения' },
  playbackLoading: { type: 'info', message: 'Трек уже загружается' },
  playlistCreated: { type: 'success', message: 'Плейлист создан' },
  playlistNameExists: { type: 'warning', message: 'Плейлист с таким названием уже существует' },
  playlistNameEmpty: { type: 'warning', message: 'Введите название плейлиста' },
  playlistDeleted: { type: 'success', message: 'Плейлист удалён' },
  playlistSaved: { type: 'success', message: 'Изменения сохранены' },
  roomAlreadyJoined: { type: 'info', message: 'Вы уже находитесь в этой комнате' },
  roomNotFound: { type: 'error', message: 'Комната не найдена' },
  roomFull: { type: 'warning', message: 'Комната заполнена' },
  roomForbidden: { type: 'warning', message: 'У вас нет прав на управление комнатой' },
  roomDisconnected: { type: 'warning', message: 'Соединение с комнатой потеряно, переподключаемся…' },
  roomReconnected: { type: 'success', message: 'Соединение с комнатой восстановлено' },
  roomLeft: { type: 'info', message: 'Вы покинули комнату' },
  roomTrackChanged: { type: 'info', message: 'Ведущий переключил трек' },
  roomQueueUpdated: { type: 'info', message: 'Очередь комнаты обновлена' },
  roomClosed: { type: 'error', message: 'Комната закрыта' },
});

export function notifyTrackAction(action, values = {}) {
  const entry = TRACK_ACTION_MESSAGES[action];
  if (!entry) {
    throw new Error(`Unknown track action notification: ${action}`);
  }

  const message = entry.message.replace(/\{(\w+)\}/g, (_, key) => (
    String(values[key] ?? '')
  ));
  return showToast(message, entry.type, `${action}:${message}`);
}
