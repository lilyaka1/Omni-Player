import asyncio
import sys
from datetime import datetime, timedelta
from pathlib import Path

import pytest

from app.database.models import MediaAsset, Track
from app.core.config import PROJECT_ROOT, Settings
from app.services.track_service import TrackService, parse_url, settings


def test_downloads_dir_defaults_to_project_root(monkeypatch, tmp_path):
    monkeypatch.delenv("DOWNLOADS_DIR", raising=False)
    monkeypatch.chdir(tmp_path)

    configured = Settings(_env_file=None)

    assert Path(configured.DOWNLOADS_DIR) == PROJECT_ROOT / "downloads"


def test_parse_deezer_track_url():
    source, track_id = parse_url("https://www.deezer.com/us/track/3135556")
    assert source.value == "deezer"
    assert track_id == "3135556"


def test_deezer_dl_download_registers_audio_asset(db_session, monkeypatch, tmp_path):
    """Exercise the Deezer DL adapter without requiring a real Deezer account."""
    downloader = tmp_path / "fake_deezer_dl.py"
    downloader.write_text(
        "import pathlib, sys\n"
        "output_dir = pathlib.Path(sys.argv[1])\n"
        "assert sys.argv[2].endswith('/track/3135556')\n"
        "(output_dir / 'deezer-test.mp3').write_bytes(b'not-real-audio')\n"
    )
    monkeypatch.setattr(
        settings,
        "DEEZER_DL_COMMAND",
        f"{sys.executable} {downloader} {{output_dir}} {{url}}",
    )
    monkeypatch.setattr(settings, "DEEZER_DL_TIMEOUT_SECONDS", 10)

    service = TrackService(db_session)
    result = asyncio.run(
        service._download_deezer_audio(
            "https://www.deezer.com/track/3135556", str(tmp_path / "downloads")
        )
    )

    assert result is not None
    assert result["local_path"].endswith("deezer-test.mp3")
    assert (tmp_path / "downloads" / "deezer-test.mp3").exists()
    assert db_session.query(MediaAsset).filter_by(id=result["media_asset_id"]).one()


def test_existing_deezer_track_retries_failed_download(db_session, monkeypatch, tmp_path):
    url = "https://www.deezer.com/track/3135556"
    track = Track(
        source="deezer",
        source_track_id="3135556",
        source_page_url=url,
        title="Demo",
        artist="Artist",
        stream_url="",
        stream_url_expires_at=datetime.utcnow() + timedelta(hours=24),
        processing_status="processing",
    )
    db_session.add(track)
    db_session.commit()

    monkeypatch.setattr(settings, "DEEZER_DL_COMMAND", "missing-deezer-dl-command")
    service = TrackService(db_session)

    with pytest.raises(RuntimeError, match="Deezer DL is not installed or is not on PATH"):
        asyncio.run(service.add_track_to_library(1, url, str(tmp_path / "downloads")))
