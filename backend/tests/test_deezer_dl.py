import asyncio
import json
import os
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
    assert Path(Settings(_env_file=None).DOWNLOADS_DIR) == PROJECT_ROOT / "downloads"


def test_parse_deezer_track_url():
    source, track_id = parse_url("https://www.deezer.com/us/track/3135556")
    assert source.value == "deezer"
    assert track_id == "3135556"


def fake_gofi(tmp_path, monkeypatch, *, returncode=0, stderr=""):
    audit = tmp_path / "cli-audit.json"
    executable = tmp_path / "d-fi"
    executable.write_text(
        "#!" + sys.executable + "\n"
        "import json, os, pathlib, sys\n"
        f"pathlib.Path({str(audit)!r}).write_text(json.dumps({{'argv': sys.argv[1:], 'arl': os.getenv('DEEZER_ARL')}}))\n"
        f"pathlib.Path('Artist/Album/01 - Track.mp3').parent.mkdir(parents=True, exist_ok=True)\n"
        f"pathlib.Path('Artist/Album/01 - Track.mp3').write_bytes(b'mock-audio')\n"
        f"print({stderr!r}, file=sys.stderr)\n"
        f"sys.exit({returncode})\n",
        encoding="utf-8",
    )
    executable.chmod(0o755)
    monkeypatch.setenv("PATH", f"{tmp_path}{os.pathsep}{os.environ.get('PATH', '')}")
    monkeypatch.setattr(settings, "DEEZER_ARL", "mock-arl-secret")
    monkeypatch.setattr(settings, "DEEZER_QUALITY", "320")
    monkeypatch.setattr(settings, "DEEZER_DL_TIMEOUT_SECONDS", 10)
    return audit


def test_gofi_download_registers_content_addressed_audio_asset(db_session, monkeypatch, tmp_path):
    audit = fake_gofi(tmp_path, monkeypatch)
    result = asyncio.run(TrackService(db_session)._download_deezer_audio(
        "https://www.deezer.com/track/3135556", str(tmp_path / "library")
    ))

    assert result["local_path"].endswith(".mp3")
    assert Path(result["local_path"]).read_bytes() == b"mock-audio"
    args = json.loads(audit.read_text())
    assert args["arl"] == "mock-arl-secret"
    assert "mock-arl-secret" not in args["argv"]
    assert args["argv"][:6] == ["--quality", "320", "--url", "https://www.deezer.com/track/3135556", "--headless", "--config-file"]
    assert db_session.query(MediaAsset).filter_by(id=result["media_asset_id"]).one()


def test_gofi_requires_arl_without_starting_cli(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "DEEZER_ARL", None)
    monkeypatch.delenv("DEEZER_ARL", raising=False)
    with pytest.raises(RuntimeError, match="DEEZER_ARL"):
        asyncio.run(TrackService(None)._download_deezer_audio(
            "https://www.deezer.com/track/3135556", str(tmp_path / "library")
        ))


def test_gofi_auth_failure_is_actionable(monkeypatch, tmp_path):
    fake_gofi(tmp_path, monkeypatch, returncode=1, stderr="invalid ARL cookie")
    with pytest.raises(RuntimeError, match="Check DEEZER_ARL"):
        asyncio.run(TrackService(None)._download_deezer_audio(
            "https://www.deezer.com/track/3135556", str(tmp_path / "library")
        ))


def test_existing_deezer_track_retries_failed_download(db_session, monkeypatch, tmp_path):
    url = "https://www.deezer.com/track/3135556"
    track = Track(
        source="deezer", source_track_id="3135556", source_page_url=url,
        title="Demo", artist="Artist", stream_url="",
        stream_url_expires_at=datetime.utcnow() + timedelta(hours=24),
        processing_status="processing",
    )
    db_session.add(track)
    db_session.commit()
    monkeypatch.setattr(settings, "DEEZER_ARL", None)
    monkeypatch.delenv("DEEZER_ARL", raising=False)
    with pytest.raises(RuntimeError, match="DEEZER_ARL"):
        asyncio.run(TrackService(db_session).add_track_to_library(1, url, str(tmp_path / "library")))
