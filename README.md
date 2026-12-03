<div align="center">

# 🎧 Omni Player

**Совместное прослушивание музыки в реальном времени**

[![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=white)](https://react.dev)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-15-4169E1?logo=postgresql&logoColor=white)](https://postgresql.org)
[![Docker](https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=white)](https://docker.com)
[![License](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

[Запуск](#запуск-в-docker) · [Возможности](#возможности) · [Тесты](#тестирование) · [API](#api-и-документация)

</div>

---

## О проекте

**Omni Player** — веб-приложение на React и FastAPI для личной музыкальной библиотеки и совместного прослушивания в комнатах. Состояние комнат и воспроизведение синхронизируются через WebSocket.

## Возможности

- **Библиотека:** поиск и загрузка треков, избранное, плейлисты и редактирование личных метаданных.
- **Тексты песен:** общий синхронизированный текст из LRCLIB и личный `.lrc`, который имеет приоритет; удаление личного текста возвращает общий, если он найден.
- **Музыкальные комнаты:** публичные и приватные комнаты, чат и общая очередь треков.
- **Поиск для комнаты:** находится на странице Live (`/live?room_id=<id>`). В очередь предлагаются только треки SoundCloud с подтверждённым progressive-аудиопотоком; доступность проверяется повторно при добавлении. Это техническая проверка потока, а не проверка лицензии или прав.
- **Постоянный мини-плеер:** личное воспроизведение продолжается при переходах по приложению. В комнате кнопка в мини-плеере отключает или подключает только локальный источник звука и не ставит общую комнату на паузу. Управление общим воспроизведением комнаты доступно на странице Live.
- **Уведомления:** единые закрываемые уведомления об успешных действиях, предупреждениях и ошибках.
- **Системное управление:** Media Session передаёт поддерживаемые команды и метаданные системным панелям и мультимедийным клавишам. Отдельного интерфейса Picture-in-Picture нет.

## Стек

- **Backend:** Python 3.10, FastAPI, SQLAlchemy
- **Frontend:** React 18, Vite 5, CSS
- **Хранилище:** PostgreSQL 15
- **Разработка и запуск:** Docker Compose

## Запуск в Docker

Нужны Docker и Docker Compose.

```bash
git clone https://github.com/lilyaka1/Omni-Player.git
cd Omni-Player
cp backend/.env.example backend/.env
```

Перед запуском задайте собственный `SECRET_KEY` в `backend/.env`. Для поиска через spotDL заполните `SPOTIFY_CLIENT_ID` и `SPOTIFY_CLIENT_SECRET`; без них приложение может работать, но этот источник поиска будет недоступен.

Создайте таблицы и запустите приложение:

```bash
docker compose up -d db
docker compose run --build --rm backend python init_db.py
docker compose up --build
```

После запуска:

| Сервис | Адрес |
| --- | --- |
| Frontend | <http://localhost:5173> |
| Backend health | <http://localhost:3000/health> |
| API docs | <http://localhost:3000/docs> |
| ReDoc | <http://localhost:3000/redoc> |

Чтобы остановить сервисы, нажмите `Ctrl+C` или выполните `docker compose down`. Данные PostgreSQL хранятся в Docker volume `postgres_data`.

## Локальная разработка

Для локального запуска frontend и backend используйте PostgreSQL из Compose и установите backend URL в `backend/.env` на адрес, доступный с хоста:

```env
DATABASE_URL=postgresql+psycopg://user:password@localhost:5434/omni_player
```

```bash
# Терминал 1: база данных и backend
docker compose up -d db
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python init_db.py
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

```bash
# Терминал 2: frontend
cd frontend
npm ci
VITE_API_TARGET=http://localhost:8000 npm run dev
```

Frontend будет доступен на <http://localhost:5173>, backend — на <http://localhost:8000>.

## Тексты и личные метаданные

В медиатеке (`/player`) можно открыть Lyrics: приложение ищет синхронизированный текст в [LRCLIB](https://lrclib.net/docs) и сохраняет общий результат в `track_lyrics`. API не требует ключа; отсутствие платы за API не означает лицензию на тексты песен.

Для трека из библиотеки можно загрузить личный `.lrc` (UTF-8, до 1 МБ). Также отдельно для пользователя хранятся название, исполнитель, альбом, жанр, год и обложка. Пока личное поле не задано, показывается исходное значение трека. Удаление личного LRC или переопределения метаданных возвращает исходное/общее значение; удаление трека из библиотеки удаляет его личные переопределения.

При первом создании БД таблицы создаются командой `python init_db.py` из `backend` (или командой Docker из инструкции выше). Скрипт создаёт отсутствующие таблицы, не изменяя существующие.

## Тестирование

Frontend-тесты и production-сборка:

```bash
cd frontend
npm ci
npm test
npm run build
```

Backend-тесты из корня репозитория:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements-dev.txt
PYTHONPATH=backend python -m pytest backend/tests/ -v --tb=short
```

Backend-тесты используют отдельную SQLite-базу в `/tmp` и не должны подключаться к рабочей базе из переменных окружения.

## API и документация

После запуска backend документация Swagger доступна на `/docs`, ReDoc — на `/redoc`.

| Область | Префикс |
| --- | --- |
| Авторизация | `/auth` |
| Комнаты | `/rooms` |
| Поиск треков и аудиопотоки | `/stream` |
| Управление плеером | `/api/player` |
| Профили | `/api/profiles` |
| WebSocket | `/ws` |

## Структура проекта

```text
backend/
├── app/
│   ├── domains/       # Авторизация, комнаты, треки и профили
│   ├── playback/      # Синхронизация и логика воспроизведения
│   ├── stream/        # Аудиопотоки и состояние очереди
│   └── websocket/     # Комнатные WebSocket-события
└── tests/

frontend/
└── src/
    ├── components/    # Плеер, поиск, очередь, тексты и уведомления
    ├── hooks/
    ├── pages/
    └── utils/         # AudioManager, Media Session, LRC, очередь и действия

docker-compose.yml
Makefile
```

## Лицензия

Распространяется под лицензией MIT. Подробности — в файле [LICENSE](LICENSE).
