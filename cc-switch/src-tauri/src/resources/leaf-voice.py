#!/usr/bin/env python3
"""leaf-voice: offline speech-to-text for Leaf's voice input (stdlib only).

  leaf-voice status              JSON: is voice input ready (recorder, whisper-cli, model)
  leaf-voice setup               download the Whisper model once (progress lines, then JSON), verified by SHA-1
  leaf-voice record WAV          record the microphone (16 kHz mono) until SIGINT/SIGTERM
  leaf-voice transcribe WAV      JSON {"text": ...}: transcribe on this computer with whisper.cpp

Everything runs locally: audio never leaves the machine. The model (Whisper "base", multilingual, 142 MB; set
LEAF_VOICE_MODEL=tiny|base|small|base.en|... to change) is stored in ~/.local/share/leaf/models.
"""
from __future__ import annotations

import hashlib
import http.client
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

# whisper.cpp v1.9.5 models/README.md: name -> (size in MiB, SHA-1)
MODELS = {
    "tiny": (75, "bd577a113a864445d4c299885e0cb97d4ba92b5f"),
    "tiny.en": (75, "c78c86eb1a8faa21b369bcd33207cc90d64ae9df"),
    "base": (142, "465707469ff3a37a2b9b8d8f89f2f99de7299dac"),
    "base.en": (142, "137c40403d78fd54d454da0f9bd998f78703390c"),
    "small": (466, "55356645c2b361a969dfd0ef2c5a50d530afd8d5"),
    "small.en": (466, "db8a495a91d927739e50b3fc1cc4c6b8f6c2d022"),
}
DEFAULT_MODEL = "base"
URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-{name}.bin"
RATE = 16000
# whisper marks non-speech like this; it is not text the user said
NOISE = re.compile(r"\[(?:BLANK_AUDIO|MUSIC|NOISE|SOUND|SILENCE|INAUDIBLE)[^\]]*\]|\((?:music|noise|silence|inaudible|"
                   r"laughs?|applause|sighs?|coughs?)[^)]*\)|♪+", re.IGNORECASE)


class VoiceError(RuntimeError):
    pass


def model_name() -> str:
    name = (os.environ.get("LEAF_VOICE_MODEL") or DEFAULT_MODEL).strip()
    if name not in MODELS:
        raise VoiceError(f"unknown model {name!r} (one of {', '.join(MODELS)})")
    return name


def model_dir() -> Path:
    base = os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local/share")
    return Path(base) / "leaf" / "models"


def model_path(name: str | None = None) -> Path:
    return model_dir() / f"ggml-{name or model_name()}.bin"


def recorder(out: str, which=shutil.which) -> list[str] | None:
    """The command that records 16 kHz mono 16-bit WAV to `out` (PipeWire first, then PulseAudio, then ALSA)."""
    if which("pw-record"):
        return ["pw-record", "--rate", str(RATE), "--channels", "1", "--format", "s16", out]
    if which("parecord"):
        return ["parecord", f"--rate={RATE}", "--channels=1", "--format=s16le", "--file-format=wav", out]
    if which("arecord"):
        return ["arecord", "-q", "-f", "S16_LE", "-r", str(RATE), "-c", "1", "-t", "wav", out]
    return None


def whisper(which=shutil.which) -> str | None:
    return which("whisper-cli")


def status(which=shutil.which) -> dict:
    name = model_name()
    path = model_path(name)
    rec = recorder("/dev/null", which)
    wcli = whisper(which)
    have_model = path.is_file() and path.stat().st_size > 1_000_000
    missing = []
    if not rec:
        missing.append("a recorder (pipewire, pulseaudio or alsa-utils)")
    if not wcli:
        missing.append("whisper-cli (package whisper-cpp)")
    return {
        "ready": bool(rec and wcli and have_model),
        "model": name,
        "model_path": str(path),
        "model_present": have_model,
        "model_size_mb": MODELS[name][0],
        "recorder": rec[0] if rec else None,
        "whisper": wcli,
        "missing": missing,
    }


def sha1(path: Path) -> str:
    h = hashlib.sha1()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def setup(progress=print, opener=urllib.request.urlopen) -> dict:
    """Download the model to a temp file next to it, verify its SHA-1, then move it into place."""
    name = model_name()
    dest = model_path(name)
    want = MODELS[name][1]
    if dest.is_file() and sha1(dest) == want:
        return {"model_path": str(dest), "downloaded": False}
    dest.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".ggml-{name}.", suffix=".part", dir=dest.parent)
    tmp = Path(tmp_name)
    try:
        req = urllib.request.Request(URL.format(name=name), headers={"User-Agent": "leaf-voice"})
        with os.fdopen(fd, "wb") as out, opener(req, timeout=60) as resp:
            total = int(resp.headers.get("Content-Length") or 0) or MODELS[name][0] * 1024 * 1024
            got, last = 0, -1
            while True:
                chunk = resp.read(1 << 20)
                if not chunk:
                    break
                out.write(chunk)
                got += len(chunk)
                pct = min(100, got * 100 // total)
                if pct != last:
                    progress(f"progress {pct}")
                    last = pct
        if sha1(tmp) != want:
            raise VoiceError("the downloaded model is damaged (checksum mismatch); try again")
        tmp.replace(dest)
    finally:
        tmp.unlink(missing_ok=True)
    return {"model_path": str(dest), "downloaded": True}


def clean(text: str) -> str:
    """whisper-cli output -> what the user said: one line, no non-speech markers, tidy spaces."""
    text = NOISE.sub(" ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def transcribe(wav: str, run=subprocess.run, which=shutil.which) -> str:
    wcli = whisper(which)
    if not wcli:
        raise VoiceError("whisper-cli is not installed (package whisper-cpp)")
    path = model_path()
    if not path.is_file():
        raise VoiceError("the speech model is not downloaded yet (leaf-voice setup)")
    if not Path(wav).is_file() or Path(wav).stat().st_size < 4096:
        return ""                                  # nothing recorded (a tap, or no microphone signal)
    threads = str(max(1, min(8, os.cpu_count() or 4)))
    lang = os.environ.get("LEAF_VOICE_LANG") or ("en" if model_name().endswith(".en") else "auto")
    r = run([wcli, "-m", str(path), "-f", wav, "-l", lang, "-t", threads, "-nt", "-np"],
            capture_output=True, text=True, timeout=300)
    if r.returncode != 0:
        tail = (r.stderr or "").strip().splitlines()[-3:]
        raise VoiceError("transcription failed: " + (" ".join(tail) or f"whisper-cli exited {r.returncode}"))
    return clean(r.stdout)


def record(wav: str) -> int:
    """Run the recorder in the foreground; SIGINT/SIGTERM stop it cleanly so the WAV header is finalised."""
    cmd = recorder(wav)
    if not cmd:
        raise VoiceError("no audio recorder found (install pipewire, pulseaudio or alsa-utils)")
    proc: subprocess.Popen[bytes] | None = None

    def stop(_sig, _frame):
        if proc is not None and proc.poll() is None:
            proc.send_signal(signal.SIGINT)

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    proc = subprocess.Popen(cmd)
    try:
        return proc.wait(timeout=600)              # a forgotten recording ends after 10 minutes
    except subprocess.TimeoutExpired:
        proc.send_signal(signal.SIGINT)
        try:
            return proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            return proc.wait()


def main(argv: list[str]) -> int:
    cmd = argv[0] if argv else "status"
    try:
        if cmd == "status":
            print(json.dumps(status()))
        elif cmd == "setup":
            print(json.dumps(setup(progress=lambda line: print(line, flush=True))))
        elif cmd == "record" and len(argv) == 2:
            return record(argv[1])
        elif cmd == "transcribe" and len(argv) == 2:
            print(json.dumps({"text": transcribe(argv[1])}))
        else:
            print(__doc__.strip(), file=sys.stderr)
            return 2
    except (VoiceError, OSError, subprocess.SubprocessError, http.client.HTTPException) as e:
        print(json.dumps({"error": str(e)}))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
