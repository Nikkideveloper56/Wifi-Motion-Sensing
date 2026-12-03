# WiFi motion sensing dashboard

Turns your laptop's WiFi signal fluctuations into live motion detection and a
scrolling spectral waveform — no special hardware, no monitor mode.

## How it works

1. `backend.py` polls your laptop's WiFi signal strength ~4 times/second
   (using the OS's own network tools — `netsh` on Windows, `airport` on
   macOS, `nmcli` on Linux).
2. It keeps a rolling buffer and computes:
   - a **motion score** = standard deviation of the last 8 readings
     (movement in the room disturbs WiFi multipath reflections, which
     shows up as small fluctuations in signal strength)
   - a **short-time FFT** of the buffer, turning the fluctuations into a
     frequency-domain "spectral waveform"
3. Both are streamed live over WebSocket (Flask-SocketIO) to
   `dashboard.html`, which plots the RSSI trace, motion score, and a
   scrolling spectrogram heatmap.

## Setup

```bash
cd project
pip install -r requirements.txt --break-system-packages   # or use a venv
python backend.py
```

Then open **http://localhost:5000** in your browser.

## OS-specific notes

- **Windows**: works out of the box, no admin rights needed. Uses
  `netsh wlan show interfaces` (signal shown as a 0–100% quality score).
- **macOS**: uses the `airport` utility. On some macOS versions you may
  need to grant your terminal app **Location Services** permission
  (System Settings → Privacy & Security → Location Services) for it to
  return WiFi info. If `airport` is missing entirely on your macOS
  version, tell me and I'll swap in a `wdutil`/`system_profiler` fallback.
- **Linux**: uses `nmcli`, which ships with NetworkManager on most
  distros. No root required.

## Tuning motion detection

Watch the "Motion score" panel while you sit still, then while you walk
around. Note the typical values in each case, then adjust
`MOTION_THRESHOLD` in `backend.py` to sit between them. Signal noise
varies a lot by router and environment, so this threshold is meant to be
tuned per-room.

## Where to go next

- **Better spatial resolution**: run this from two or three laptops/Pis
  around the house and compare motion scores to roughly localize where
  the movement is.
- **True CSI (richer spectral data)**: swap the capture layer for an
  ESP32 running the ESP32-CSI-Tool firmware (~$8 board). You'd get
  per-subcarrier amplitude/phase instead of one RSSI number — much finer
  spectral detail, closer to what research WiFi-sensing papers show.
- **Alerts**: add a simple webhook/notification (e.g. Pushover, ntfy.sh,
  or a Telegram bot) that fires when `motion` stays `true` for N seconds,
  for a real "occupancy alert" use case.
- **Logging**: write samples to a CSV or SQLite file so you can review
  motion history later, or train a simple classifier (still/walking/
  falling) on labeled windows of the buffer.
