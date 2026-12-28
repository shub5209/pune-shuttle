# Pune Shuttle — Live Location Tracker

A lightweight, fast-to-deploy web app that shows a **static Pune map** covering **Rajaram Bridge**, **Ambedkar Chowk**, and **Swargate**, with a live-moving **bus marker** updated from **WhatsApp** locations (or live browser GPS).

## Architecture Overview

- **Language / Runtime:** Node.js + JavaScript (single language for both backend and frontend — fastest path to production).
- **Backend:** Express (`server.js`) with:
  - **Server-Sent Events (`GET /api/stream`)** for real-time bus movement pushed straight to viewers (simpler and more reliable behind proxies than WebSockets for one-way live tracking).
  - **WhatsApp Webhooks** out of the box:
    - `POST /api/webhook/whatsapp` (Twilio WhatsApp Sandbox / Business)
    - `GET` & `POST /api/webhook/whatsapp/meta` (Meta WhatsApp Cloud API)
  - **Direct Update API (`POST /api/location`)** supporting raw `lat`/`lng` or pasted WhatsApp / Google Maps links.
  - Lightweight JSON persistence (`data/location.json`) — zero database setup needed to go live.
- **Frontend:** Vanilla HTML/CSS/JS + **Leaflet.js** + OpenStreetMap tiles (free, no Google Maps API key or billing required).
  - Map is **locked to a static view** framing the 3 Pune stops by default (with an optional unlock toggle).
  - Anyone receiving the link can open `/` and immediately watch the bus move in real time.

## Stops Configured (`data/stops.json`)

| # | Stop | Latitude | Longitude |
|---|------|----------|-----------|
| 1 | Rajaram Bridge | `18.48758` | `73.82912` |
| 2 | Ambedkar Chowk | `18.48900` | `73.82200` |
| 3 | Swargate | `18.49960` | `73.85780` |

> Edit `data/stops.json` anytime to fine-tune the exact coordinates (for example, if you use a different Ambedkar Chowk junction in Pune).

## Run Locally

```bash
npm install
npm start
```

Open:
- Live Map (share this link with riders): `http://localhost:3000`
- Update / WhatsApp / GPS Page: `http://localhost:3000/update.html`

## Deploy in Minutes (Render / Railway)

1. Push this folder to a GitHub repository.
2. On **Render** (free tier): click **New → Blueprint**, select the repo (`render.yaml` is already included), and deploy.
   - Or on **Railway**: click **New Project → Deploy from GitHub** (`Procfile` is included).
3. Copy your live URL (e.g. `https://pune-shuttle-tracker.onrender.com`) and share it on WhatsApp!

### Optional Environment Variables
- `UPDATE_TOKEN`: Protects `POST /api/location` and reset trail endpoints with a secret token.
- `META_VERIFY_TOKEN`: Token verified by Meta when registering the WhatsApp Cloud API webhook (default: `pune-shuttle-verify`).

## Connect Traccar Client (Locked Phone Inside the Bus)

You have **two ways** to connect Traccar Client:

### Option A: Use `http://demo.traccar.org:5055` (Integrated Poller)
- Port `5055` is Traccar's **upload (OsmAnd) port** where Traccar Client sends GPS coordinates.
- To **read** those live positions back onto this website, set your free `demo.traccar.org` login in `.env` (or Render/Railway env vars):
  ```env
  TRACCAR_INGEST_URL=http://demo.traccar.org:5055
  TRACCAR_API_URL=http://demo.traccar.org
  TRACCAR_EMAIL=your-email@example.com
  TRACCAR_PASSWORD=your-password
  TRACCAR_DEVICE_ID=your-device-id
  ```
- The server automatically polls `http://demo.traccar.org/api/positions` every 5 seconds and moves the bus live.

### Option B: Direct to This App (No Login Needed)
1. Install **Traccar Client** on the phone placed inside the bus.
2. Configure the app:
   - **Server URL:** `https://<your-domain>/api/traccar`
   - **Device identifier:** e.g. `pune-bus-1` *(optional: set `TRACCAR_DEVICE_ID=pune-bus-1` on your server to lock updates to this phone only)*
   - **Frequency:** `10` seconds (or `5`–`15` seconds)
   - **Location accuracy:** High
3. Turn **Service status ON** and lock the phone — the website automatically switches from `DEMO GPS` to **`Traccar Live`**, showing real speed, direction, ETAs, and bus phone battery %.

*(Tip: On Android, disable battery optimization for Traccar Client so updates continue reliably with the screen locked.)*

## Connect WhatsApp Live Location

1. **Twilio WhatsApp Sandbox (Fastest):**
   - Set *WHEN A MESSAGE COMES IN* to `POST https://<your-domain>/api/webhook/whatsapp`.
   - Share a **Location pin** or a **Google Maps link** in WhatsApp to your Twilio sandbox number — the bus marker moves immediately.
2. **Meta WhatsApp Cloud API:**
   - Register callback URL `https://<your-domain>/api/webhook/whatsapp/meta` with verify token `META_VERIFY_TOKEN`.
3. **No API Setup Yet (Immediate Use):**
   - Open `/update.html` to paste any WhatsApp Google Maps link or tap **Start Live GPS Sharing** from the driver's phone.
