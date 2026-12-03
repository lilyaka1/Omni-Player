<div align="center">

# 🎧 Omni Player

**Совместное прослушивание музыки в реальном времени**

[![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=white)](https://react.dev)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-15-4169E1?logo=postgresql&logoColor=white)](https://postgresql.org)
[![Docker](https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=white)](https://docker.com)
[![License](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

[🚀 Демо](#запуск-проекта) • [📖 Документация](#документация-api) • [🧪 Тесты](backend/tests)

</div>

---

## ✨ О проекте

**Omni Player** — веб-приложение для организации совместного прослушивания музыки. Создавайте комнаты, приглашайте друзей, управляйте общей очередью треков и наслаждайтесь синхронным воспроизведением с встроенным чатом.

### 🔥 Ключевые возможности

| Функция                            | Описание                                                                                                                      |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 🎵**Загрузка треков** | Личная библиотека + поиск по нескольким музыкальным источникам                                                          |
| 🎤**Lyrics / LRC** | Общие тексты LRCLIB и личные LRC-переопределения с подсветкой по позиции воспроизведения |
| 🏠**Комнаты**                | Публичные и приватные (с паролем) комнаты для совместного прослушивания |
| ⏯️**Синхронизация**  | WebSocket-синхронизация воспроизведения с задержкой < 1 сек                                  |
| 🎚️**Постоянный плеер** | Мини-плеер личной медиатеки и комнаты сохраняет управление при переходах по приложению; Media Session поддерживает системные команды и метаданные |
| 💬**Чат**                        | Текстовый чат в реальном времени с модерацией                                                  |
| 📱**Адаптивный UI**       | Современный интерфейс на React + TailwindCSS                                                                    |

---

## 🏗️ Архитектура

```
┌─────────────┐     ┌─────────────┐     ┌─────────────┐
│   React     │◄────┤   FastAPI   │◄────┤  PostgreSQL │
│   SPA       │ WS  │   Backend   │     │    + SQLAlchemy
└─────────────┘     └─────────────┘     └─────────────┘
                          │
                    ┌─────┴─────┐
                    │  WebSocket │
                    │  Gateway   │
                    └─────────────┘
```

**Стек технологий:**

- **Backend:** `FastAPI` • `Python 3.11+` • `SQLAlchemy` • `Alembic`
- **Frontend:** `React 18` • `Vite` • `TailwindCSS`
- **База данных:** `PostgreSQL 15`
- **Инфраструктура:** `Docker` • `Docker Compose`
- **Медиа:** `FFmpeg` • `yt-dlp` • `HLS Streaming`

---

## 🚀 Запуск проекта

### Быстрый старт (Docker Compose)

```bash
# Клонировать репозиторий
git clone https://github.com/lilyaka1/Omni-Player.git
cd Omni-Player

# Запуск всего стека
cp backend/.env.example backend/.env
# Заполнить SPOTIFY_CLIENT_ID и SPOTIFY_CLIENT_SECRET в backend/.env для spotDL
docker compose up --build
```

- 🌐 **Frontend:** http://localhost:5173
- 🎤 **Lyrics:** панель с поиском общего текста LRCLIB и личными LRC доступна в медиатеке: http://localhost:5173/player
- 🔧 **Backend API:** http://localhost:3000
- 📚 **API Docs:** http://localhost:3000/docs

### Локальная разработка

```bash
# === Backend ===
cd backend
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt

# Настройка БД (PostgreSQL)
cp .env.example .env
python init_db.py

# Запуск
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000

# === Frontend ===
cd ../frontend
npm install
npm run dev
```

### Lyrics / LRC

В медиатеке (`/player`) откройте **Lyrics**: при первом запросе приложение ищет синхронизированный текст в [LRCLIB](https://lrclib.net/docs), сохраняет общий результат в `track_lyrics` и использует кэш при следующих запросах. LRCLIB предоставляет бесплатный API без обязательного ключа; клиент указывает приложение в `User-Agent` и соблюдает ограничения запросов. Бесплатность API сама по себе не означает лицензию на тексты песен.

Можно загрузить собственный `.lrc` для трека из вашей библиотеки. Личный текст имеет приоритет над общим LRCLIB; удаление личного LRC возвращает общий текст, если он найден. Название, исполнитель, альбом, жанр, год и обложка также хранятся отдельно для каждой пары «пользователь — трек»; исходная запись трека и данные других пользователей не меняются. Если личное поле не задано, показывается исходное значение трека. Удаление трека из библиотеки удаляет его личные переопределения.

LRC принимается в UTF-8, размер файла — до 1 МБ. Строки синхронизируются с позицией воспроизведения, нажатие на строку перематывает трек. Парсер `frontend/src/utils/lrc.js` поддерживает метаданные, смещение времени и несколько временных меток в одной строке. Если LRCLIB не находит синхронизированный текст, его можно загрузить вручную.

В существующей БД таблицы `user_track_override` и `track_lyrics` создаются запуском `python init_db.py` из каталога `backend`. Скрипт создаёт отсутствующие таблицы, но не изменяет существующие. Для Docker после настройки `backend/.env` создайте таблицы до запуска API:

```bash
docker compose up -d db
docker compose run --build --rm backend python init_db.py
docker compose up --build
```

### Поиск треков для комнат

Поиск для очереди находится на странице **Live** (`/live?room_id=<id>`), а не в самой комнате. В результатах остаются только SoundCloud-треки, для которых сервер подтвердил полный progressive-аудиопоток; при добавлении в очередь проверка выполняется повторно. Это техническая проверка доступности, а не проверка лицензии или прав на скачивание.

Мини-плеер доступен при переходе между страницами без перезагрузки приложения. Комнатное аудио и WebSocket остаются активными после ухода со страницы комнаты. Media Session позволяет управлять текущим источником с клавиатуры мультимедиа и системных панелей; поддержка PiP определяется через browser API, но отдельный интерфейс PiP пока не предусмотрен.

Тесты frontend (LRC, Media Session и определение поддержки PiP): `npm test` из каталога `frontend`. API-тесты персональных метаданных и LRC: `pytest backend/tests/test_user_track_overrides.py`; проверки доступности треков для комнат: `pytest backend/tests/test_room_track_availability.py` из корня проекта.

---

## 🧪 Тестирование

```bash
# Запуск всех тестов
make test

# Покрытие кода
make test-coverage

# Только auth тесты
make test-auth

# Только API тесты
make test-api
```

---

## 📡 Роутеры API

| Модуль | Путь          | Описание                                      |
| ------------ | ----------------- | ----------------------------------------------------- |
| 🔐 Auth      | `/api/auth`     | JWT авторизация и регистрация  |
| 🏠 Rooms     | `/api/rooms`    | Управление комнатами               |
| 🎵 Tracks    | `/api/tracks`   | Загрузка и поиск треков           |
| ▶️ Player  | `/api/player`   | Управление воспроизведением |
| 👤 Profiles  | `/api/profiles` | Профили пользователей             |
| 📡 WebSocket | `/ws`           | Real-time коммуникации                    |
| 🎬 Stream    | `/api/stream`   | HLS аудио стриминг                       |

---

## 📖 Документация API

После запуска backend:

- **Swagger UI:** http://localhost:3000/docs
- **ReDoc:** http://localhost:3000/redoc

---

## 🛠️ Makefile команды

```bash
make help          # Справка по командам
make venv          # Создать виртуальное окружение
make install-dev   # Установить dev-зависимости
make test          # Запуск всех тестов
make test-coverage # Тесты с покрытием
make ingest-once   # Запуск ingest worker (разово)
make ingest-loop   # Запуск ingest worker (цикл)
make clean         # Очистка окружения
```

---

## 📁 Структура проекта

```
Omni-Player/
├── 📂 backend/                 # FastAPI backend
│   ├── app/
│   │   ├── main.py            # Точка входа
│   │   ├── domains/           # Auth, Rooms, Tracks, Profiles
│   │   ├── playback/          # Синхронизация, контроллер
│   │   ├── room/              # Менеджер, очередь, HLS
│   │   ├── websocket/         # WebSocket handlers
│   │   ├── stream/            # HLS стриминг
│   ├── tests/                 # 15+ тестовых модулей
│   └── requirements.txt
│
├── 📂 frontend/               # React SPA
│   ├── src/
│   │   ├── pages/             # Home, Room, Library, Live, Profile
│   │   ├── components/        # Player, Queue, Chat, Search
│   │   ├── styles/            # Tailwind + кастомные CSS
│   │   └── utils/             # AudioManager, Auth, WebSocket
│   └── package.json
│
├── 📂 scripts/                # Dev скрипты
├── docker-compose.yml         # Полный стек
├── Makefile                   # Dev команды
└── README.md                  # Вы здесь ✨
```

---

## 🗃️ База данных

**Ключевые сущности:**

- `users` — пользователи (JWT, роли)
- `rooms` — комнаты (владелец, пароль, состояние)
- `tracks` — метаданные треков (источник, длительность)
- `queue_items` — очередь воспроизведения
- `messages` — чат комнаты

---

## 🔮 Roadmap

- [ ] Плавающая калибровка пинга для точной синхронизации
- [ ] Балансировка нагрузки и кластеризация WebSocket
- [ ] Социальные функции: профили, рекомендации, подписки
- [ ] Мобильное приложение (React Native)
- [ ] Интеграция с Spotify/Apple Music API

---

## 📄 Лицензия

Распространяется под лицензией MIT. См. [LICENSE](LICENSE) для подробностей.

---

<div align="center">

**Made with ❤️ for music lovers**

[⭐ Star this repo](https://github.com/lilyaka1/Omni-Player) if you like it!

</div>
