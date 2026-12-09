import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import './styles/style.css';
import './styles/base.css';
import './styles/room-player.css';
import './styles/equalizer.css';
import './styles/page-overrides.css';
import './styles/login.css';
import './styles/redesign.css';
import './styles/persistent-player.css';

class AppErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('OmniPlayer render failed:', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <main style={{ minHeight: '100vh', padding: 32, color: '#f0eff8', background: '#090a11', fontFamily: 'system-ui, sans-serif' }}>
          <h1>Не удалось отобразить страницу</h1>
          <p>Ошибка интерфейса:</p>
          <pre style={{ maxWidth: 900, padding: 16, overflow: 'auto', whiteSpace: 'pre-wrap', borderRadius: 12, background: '#171722' }}>{this.state.error.message}</pre>
          <button type="button" onClick={() => window.location.reload()} style={{ padding: '10px 16px', border: 0, borderRadius: 9, color: 'white', background: '#7452d6', cursor: 'pointer' }}>Перезагрузить страницу</button>
        </main>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <AppErrorBoundary>
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <App />
    </BrowserRouter>
  </AppErrorBoundary>
);
