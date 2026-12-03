import { useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { initGlobalGlass } from './utils/glass';
import { initGlobalTheme } from './utils/theme';
import HomePage from './pages/HomePage';
import LibraryPage from './pages/LibraryPage';
import LivePage from './pages/LivePage';
import ProfilePage from './pages/ProfilePage';
import PlaylistPage from './pages/PlaylistPage';
import RoomPage from './pages/RoomPage';
import LoginPage from './pages/LoginPage';
import PersistentMiniPlayer from './components/PersistentMiniPlayer';
import ToastNotifications from './components/ToastNotifications';

export default function App() {
  const { pathname, search } = useLocation();
  const requestedRoomId = new URLSearchParams(search).get('room_id');
  const isRoomRoute = pathname === '/user' || pathname === '/room';
  const [persistentRoomId, setPersistentRoomId] = useState(() => (
    isRoomRoute ? requestedRoomId : null
  ));

  useEffect(() => {
    const cleanupTheme = initGlobalTheme();
    const cleanupGlass = initGlobalGlass();

    return () => {
      cleanupTheme?.();
      cleanupGlass?.();
    };
  }, []);

  useEffect(() => {
    if (isRoomRoute && requestedRoomId) setPersistentRoomId(requestedRoomId);
  }, [isRoomRoute, requestedRoomId]);

  const activeRoomId = isRoomRoute && requestedRoomId
    ? requestedRoomId
    : persistentRoomId;
  const renderRoomPage = Boolean(activeRoomId) || isRoomRoute;

  return (
    <>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/login.html" element={<LoginPage />} />
        <Route path="/player" element={<LibraryPage />} />
        <Route path="/player.html" element={<LibraryPage />} />
        <Route path="/karaoke" element={<Navigate to="/player" replace />} />
        <Route path="/live" element={<LivePage />} />
        <Route path="/live.html" element={<LivePage />} />
        <Route path="/profile" element={<ProfilePage />} />
        <Route path="/playlists/:playlistId" element={<PlaylistPage />} />
        <Route path="/user.html" element={<ProfilePage />} />
        <Route path="/user" element={<div />} />
        <Route path="/room" element={<div />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      {renderRoomPage && (
        <RoomPage
          roomId={activeRoomId}
          isActive={isRoomRoute}
          onEndSession={() => setPersistentRoomId(null)}
        />
      )}
      <PersistentMiniPlayer />
      <ToastNotifications />
    </>
  );
}
