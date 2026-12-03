"""
WiFi Sensing — backend
Polls your laptop's WiFi signal strength, computes a rolling motion score
and a short-time FFT ("spectral waveform"), and streams both to the
browser dashboard over WebSocket.

Works on Windows, macOS, and Linux without monitor mode or admin rights.
Run:  python backend.py
Then open: http://localhost:5000
"""

import platform
import re
import subprocess
import threading
import time
from collections import deque

import numpy as np
from flask import Flask
from flask_socketio import SocketIO

# ---------------- Configuration ----------------
SAMPLE_INTERVAL = 0.25       # seconds between RSSI samples (~4 Hz)
BUFFER_SECONDS = 30          # how much history to keep in memory
BUFFER_LEN = int(BUFFER_SECONDS / SAMPLE_INTERVAL)
MOTION_WINDOW = 8            # samples used for the rolling std "motion score"
MOTION_THRESHOLD = 1.5       # tune this after watching a few minutes of live data
FFT_EVERY_N_SAMPLES = 4      # recompute the spectrum every N new samples
FFT_WINDOW_SAMPLES = 64      # how many recent samples feed each FFT

OS_NAME = platform.system()  # 'Windows', 'Darwin' (mac), or 'Linux'


_last_error_printed = None  # avoid spamming the same error every 0.25s


def _log_once(msg):
    global _last_error_printed
    if msg != _last_error_printed:
        print(f"[backend] {msg}")
        _last_error_printed = msg


def get_rssi():
    """
    Return current WiFi signal strength as a float, or None if unavailable.
    - Windows: signal quality as a percent (0-100)
    - macOS / Linux: RSSI in dBm (typically -30 to -90)
    The absolute scale doesn't matter for motion detection — only the
    fluctuations over time do.
    Any parsing/command failure is logged to the terminal (throttled) so
    it's visible instead of silently producing an empty dashboard.
    """
    try:
        if OS_NAME == "Windows":
            out = subprocess.check_output(
                ["netsh", "wlan", "show", "interfaces"],
                stderr=subprocess.DEVNULL, text=True, timeout=2,
            )
            m = re.search(r"Signal\s*:\s*(\d+)%", out)
            if not m:
                _log_once(
                    "Couldn't find 'Signal' in 'netsh wlan show interfaces' output. "
                    "Raw output was:\n" + out[:500]
                )
                return None
            return float(m.group(1))

        elif OS_NAME == "Darwin":  # macOS
            airport = (
                "/System/Library/PrivateFrameworks/Apple80211.framework/"
                "Versions/Current/Resources/airport"
            )
            try:
                out = subprocess.check_output(
                    [airport, "-I"], stderr=subprocess.DEVNULL, text=True, timeout=2,
                )
            except FileNotFoundError:
                _log_once(
                    "The 'airport' utility isn't present on this Mac (removed on "
                    "macOS Sonoma and later). We need a different command for your "
                    "macOS version — tell Claude your macOS version."
                )
                return None
            m = re.search(r"agrCtlRSSI:\s*(-?\d+)", out)
            if not m:
                _log_once(
                    "Couldn't find 'agrCtlRSSI' in airport output — this often means "
                    "Terminal needs Location Services permission. Go to System "
                    "Settings > Privacy & Security > Location Services and enable it "
                    "for your terminal app. Raw output was:\n" + out[:500]
                )
                return None
            return float(m.group(1))

        elif OS_NAME == "Linux":
            out = subprocess.check_output(
                ["nmcli", "-t", "-f", "active,signal", "dev", "wifi"],
                stderr=subprocess.DEVNULL, text=True, timeout=2,
            )
            for line in out.splitlines():
                if line.startswith("yes:"):
                    return float(line.split(":")[1])
            _log_once(
                "No WiFi interface marked 'active' in nmcli output. Raw output was:\n"
                + out[:500]
            )
            return None
    except FileNotFoundError as e:
        _log_once(f"Command not found ({e}). Is the required network tool installed?")
        return None
    except Exception as e:
        _log_once(f"Unexpected error reading signal: {e!r}")
        return None
    return None


# ---------------- Shared state ----------------
rssi_buffer = deque(maxlen=BUFFER_LEN)
lock = threading.Lock()

app = Flask(__name__, static_folder=".", static_url_path="")
socketio = SocketIO(app, cors_allowed_origins="*", async_mode="threading")


def compute_spectrum(values, n_points=FFT_WINDOW_SAMPLES):
    """Short-time FFT over the most recent samples -> normalized magnitude bins."""
    arr = np.array(values[-n_points:], dtype=float)
    if len(arr) < 8:
        return {"bins": []}
    arr = arr - np.mean(arr)
    window = np.hanning(len(arr))
    fft_vals = np.fft.rfft(arr * window)
    mags = np.abs(fft_vals)
    if mags.max() > 0:
        mags = mags / mags.max()
    return {"bins": mags.tolist()}


def sampling_loop():
    sample_count = 0
    print(f"[backend] Detected OS: {OS_NAME}. Starting sampling loop...")
    while True:
        val = get_rssi()
        ts = time.time()

        with lock:
            if val is not None:
                rssi_buffer.append(val)
            values = list(rssi_buffer)

        motion_score = None
        if len(values) >= MOTION_WINDOW:
            motion_score = float(np.std(values[-MOTION_WINDOW:]))

        socketio.emit("sample", {
            "t": ts,
            "rssi": val,
            "motion_score": motion_score,
            "motion": bool(motion_score is not None and motion_score > MOTION_THRESHOLD),
        })

        sample_count += 1
        if sample_count % FFT_EVERY_N_SAMPLES == 0 and len(values) >= 16:
            socketio.emit("spectrum", compute_spectrum(values))

        time.sleep(SAMPLE_INTERVAL)


@app.route("/")
def index():
    return app.send_static_file("dashboard.html")


if __name__ == "__main__":
    print(f"[backend] Detected OS: {OS_NAME}")
    print("[backend] Running a one-time signal check...")
    test_val = get_rssi()
    if test_val is None:
        print(
            "[backend] WARNING: couldn't read WiFi signal strength (see details "
            "above, if any). The dashboard will run but stay empty until this is "
            "fixed. Sampling will keep retrying every 0.25s."
        )
    else:
        print(f"[backend] Signal check OK: {test_val}")

    t = threading.Thread(target=sampling_loop, daemon=True)
    t.start()
    print("[backend] Dashboard running at http://localhost:5000")
    socketio.run(app, host="0.0.0.0", port=5000)
