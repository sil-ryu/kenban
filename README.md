# 鍵盤 Kenban

A piano trainer for learning J-pop, with Bluetooth/USB piano input and an AI teacher that reviews your progress.

- **Lessons:** find the keys, hand position, chords, J-pop chord progressions (王道進行, 小室進行, カノン進行, 丸サ進行), jamming.
- **Your songs:** open any MIDI file and practise it with falling notes, Wait-for-me mode, speed control and bar loops.
- **Piano connection:** Bluetooth MIDI (BLE-MIDI) or USB.
- **Progress:** every exercise is logged automatically (accuracy, time to find keys, timing, mix-ups). The **Analyze my progress** button asks Claude to review the last 30 days and give you a 7-day plan.

## Setup

You need Python 3.10+ and Chrome or Edge.

```bash
cd kenban
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env               # Windows: copy .env.example .env
```

Open `.env` and set `ANTHROPIC_API_KEY` (get one at https://console.anthropic.com). Also set `DJANGO_SECRET_KEY` to any long random string.

```bash
python manage.py migrate
python manage.py runserver
```

Then open **http://localhost:8000** in Chrome or Edge.

## Connecting your piano

**Bluetooth:** turn on your piano's Bluetooth MIDI, click **Bluetooth piano**, and pick it from the list. Don't pair it in your computer's Bluetooth settings first, and close other piano apps that might be connected to it. Works in Chrome/Edge on Windows, macOS, Linux and Android. Safari and iPhone/iPad don't support Web Bluetooth.

- If your piano isn't in the list, close the picker and click **Bluetooth piano** again. The second time it shows every nearby Bluetooth device, because some budget pianos (for example the jWIN JDP-8830) don't announce themselves as MIDI devices.
- On macOS, give Chrome Bluetooth permission in System Settings → Privacy & Security → Bluetooth.
- On macOS, if the piano already appears under Audio MIDI Setup → Bluetooth, use the **USB piano** button instead; it sees any MIDI device the system knows.
- Pianos without built-in Bluetooth MIDI work with a BLE-MIDI adapter (for example Yamaha UD-BT01 or CME WIDI).

**USB:** plug the piano in with a USB cable and click **USB piano**.

When a real piano is connected, the app doesn't play its own sound for your notes, so you hear your piano.

## Using it from a phone or tablet

Web Bluetooth only works on `localhost` or HTTPS. To use the app from another device on your network, serve it over HTTPS (for example with a tunnel such as `cloudflared` or `ngrok`) and add the address to `DJANGO_ALLOWED_HOSTS` and `DJANGO_CSRF_TRUSTED_ORIGINS` in `.env`.

## How progress tracking works

- Each stretch of one activity becomes a `PracticeSession`: correct and wrong notes, time to find keys, early/late timing in play-along mode, and which notes you confuse. MIDI files never leave your browser.
- A session ends when you switch activity, go idle for 90 seconds, or leave the page. If the server is down, sessions wait in the browser and are sent later.
- **Analyze my progress** sends a summary of these numbers (no audio, no song files, no personal details) to the Anthropic API and saves the report. Earlier reports are kept so the next analysis can check whether you followed its advice.
- Browse the raw data at **/admin** after running `python manage.py createsuperuser`.

## API

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/sessions/` | Save a practice session |
| GET | `/api/sessions/` | Last 50 sessions |
| GET | `/api/stats/?days=30&tz=-180` | Dashboard numbers (`tz` = JS `getTimezoneOffset()`) |
| POST | `/api/analyze/` | Generate an AI report |
| GET | `/api/reports/` | Last 10 reports |

## Project layout

```
kenban/            Django settings and URLs
practice/
  models.py        PracticeSession, AIReport
  views.py         Page + JSON API
  stats.py         Dashboard numbers and the summary sent to the AI
  ai.py            Claude call and teacher prompt
  templates/       The app page
  static/          app.js (lessons, MIDI, Bluetooth, tracking) and app.css
  tests.py         Run with: python manage.py test practice
```

## Notes

- This is set up to run on your own computer. Before putting it on the internet, add user accounts, set `DJANGO_DEBUG=0`, and serve static files properly (`python manage.py collectstatic`).
- To change the AI model, set `ANTHROPIC_MODEL` in `.env`.
