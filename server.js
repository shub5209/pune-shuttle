const fs = require("fs");
const path = require("path");
const express = require("express");
const {
  isValidCoord,
  parseCoordinatesFromText,
  findNearestStop
} = require("./lib/locationParser");
const {
  DEFAULT_CITY_SPEED_KMH,
  buildCumulativeDistances,
  findNearestRouteIndex,
  computeDirectedDistanceKm,
  buildStopEtas,
  describeBusStatus,
  computeBearing
} = require("./lib/routeEngine");

const app = express();
const PORT = process.env.PORT || 3000;
const UPDATE_TOKEN = process.env.UPDATE_TOKEN || "";
const META_VERIFY_TOKEN = process.env.META_VERIFY_TOKEN || "pune-shuttle-verify";
// Optional: lock Traccar updates to a specific Device ID set in Traccar Client app.
const TRACCAR_DEVICE_ID = process.env.TRACCAR_DEVICE_ID || "96917609";

// Traccar server integration (defaulted to user's demo.traccar.org server)
// Note: port 5055 is the OsmAnd upload/ingest port (where Traccar Client sends GPS).
// To READ positions back from demo.traccar.org, the REST API runs on port 80
// (http://demo.traccar.org/api/positions) and requires Traccar account credentials.
const TRACCAR_INGEST_URL = process.env.TRACCAR_INGEST_URL || "http://demo.traccar.org:5055";
const TRACCAR_API_URL = (process.env.TRACCAR_API_URL || "http://demo.traccar.org").replace(/\/+$/, "");
const TRACCAR_EMAIL = process.env.TRACCAR_EMAIL || "";
const TRACCAR_PASSWORD = process.env.TRACCAR_PASSWORD || "";
const TRACCAR_POLL_MS = Number(process.env.TRACCAR_POLL_MS) || 5000;

// =========================================================================
// MOCK LIVE GPS MODE — OFF by default so real live locations (from browser
// GPS on Android/iOS or Traccar Client) are shown accurately anywhere.
// Set env MOCK_GPS=true only if you want demo simulation on the Pune route.
// =========================================================================
const USE_MOCK_GPS = process.env.MOCK_GPS === "true";
const MOCK_TICK_MS = 1800;
const AVG_SPEED_KMH = Number(process.env.AVG_SPEED_KMH) || DEFAULT_CITY_SPEED_KMH;
// Driver privacy: if no GPS update arrives for this long (default 3 min),
// automatically mark the bus Offline and hide its live pin so the driver's
// location is never exposed when tracking stops or on non-working days.
const OFFLINE_TIMEOUT_MS = Number(process.env.OFFLINE_TIMEOUT_MS) || 3 * 60 * 1000;

const DATA_DIR = path.join(__dirname, "data");
const STOPS_FILE = path.join(DATA_DIR, "stops.json");
const ROUTE_FILE = path.join(DATA_DIR, "route.json");
const STATE_FILE = path.join(DATA_DIR, "location.json");
const MAX_HISTORY = 40;

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "public")));

// Load stops & real road route geometry (fetched via OSRM)
function loadJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    console.error(`Failed to load ${path.basename(filePath)}:`, err.message);
    return fallback;
  }
}

const rawStops = loadJson(STOPS_FILE, []);
const routeData = loadJson(ROUTE_FILE, {
  distanceKm: 6.45,
  durationMin: 21.5,
  coordinates: rawStops.map((s) => [s.lat, s.lng])
});

const routeCoords = routeData.coordinates || [];
const cumDist = buildCumulativeDistances(routeCoords);

// Attach each stop to its nearest waypoint index along the real road polyline
const stops = rawStops.map((stop) => {
  const { index } = findNearestRouteIndex(stop.lat, stop.lng, routeCoords);
  return { ...stop, routeIndex: index };
});

// Lightweight reverse-geocoding cache (Nominatim) so users see readable place names
// like "Near College Road, Nashik" instead of raw lat/lng coordinates.
const geocodeCache = new Map();
let lastResolvedPlace = null;

async function reverseGeocode(lat, lng) {
  const key = `${lat.toFixed(3)},${lng.toFixed(3)}`;
  if (geocodeCache.has(key)) return geocodeCache.get(key);

  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=16`,
      { headers: { "User-Agent": "PuneShuttleTracker/1.0" } }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const addr = data.address || {};
    const area =
      addr.neighbourhood ||
      addr.suburb ||
      addr.road ||
      addr.village ||
      addr.town ||
      "";
    const city = addr.city || addr.town || addr.county || addr.state_district || "";
    const label = [area, city].filter(Boolean).join(", ") || (data.display_name || "").split(",").slice(0, 2).join(", ").trim();
    if (label) {
      geocodeCache.set(key, label);
      return label;
    }
  } catch (err) {
    console.warn("Reverse geocode skipped:", err.message);
  }
  return null;
}

function formatDurationShort(minutes) {
  if (minutes <= 0) return "Now";
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}
// Save & load last real bus location so refreshes / new viewers see it immediately
function savePersistedState(nextState) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(nextState, null, 2));
  } catch (err) {
    console.warn("Could not save location.json:", err.message);
  }
}

function loadPersistedState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
      if (parsed && parsed.current && isValidCoord(parsed.current.lat, parsed.current.lng)) {
        return parsed;
      }
    }
  } catch (err) {
    console.warn("Could not load location.json:", err.message);
  }
  return null;
}

// Live shuttle state
let mockActive = USE_MOCK_GPS;
let routeIdx = 0;
let direction = "forward"; // "forward" (Ambedkar Chowk -> Swargate) | "backward"
const savedState = !mockActive ? loadPersistedState() : null;
let state = savedState || buildStatePayload({
  lat: routeCoords[0]?.[0] ?? 18.489,
  lng: routeCoords[0]?.[1] ?? 73.822,
  routeIndex: 0,
  direction: "forward",
  bearing: 90,
  speedKmh: mockActive ? AVG_SPEED_KMH : 0,
  source: mockActive ? "mock-gps" : "waiting",
  sharedBy: mockActive ? "Mock Bus GPS (Demo)" : "Waiting for live GPS",
  isMock: mockActive,
  waitingForGps: !mockActive,
  history: []
});

function buildStatePayload({
  lat,
  lng,
  routeIndex,
  direction: dir,
  bearing,
  speedKmh,
  batteryPct,
  deviceId,
  source,
  sharedBy,
  isMock,
  waitingForGps,
  offRouteKm,
  history
}) {
  const now = new Date().toISOString();
  const nearestStop = findNearestStop(lat, lng, stops);
  const stopEtas = buildStopEtas(routeIndex, dir, stops, cumDist, AVG_SPEED_KMH);
  const routeCheck =
    typeof offRouteKm === "number" ? offRouteKm : findNearestRouteIndex(lat, lng, routeCoords).offRouteKm;

  let status = describeBusStatus(routeIndex, dir, stopEtas, stops);
  if (waitingForGps) {
    status = {
      headline: "Bus is not live right now",
      detail: "Live location appears automatically when the shuttle starts",
      destination: stops[stops.length - 1]?.name || "Swargate"
    };
  } else if (source === "offline") {
    status = {
      headline: "Shuttle Offline",
      detail: "Driver stopped sharing or exited the tracking app",
      destination: stops[stops.length - 1]?.name || "Swargate"
    };
  } else if (routeCheck > 2) {
    const estMin = Math.max(1, Math.round((routeCheck / AVG_SPEED_KMH) * 60));
    const placeText = lastResolvedPlace ? `Near ${lastResolvedPlace}` : "Shuttle Live";
    status = {
      headline: placeText,
      detail: `~${formatDurationShort(estMin)} from Pune route (${Math.round(routeCheck)} km)`,
      destination: stops[stops.length - 1]?.name || "Swargate"
    };
  }

  return {
    current: {
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      routeIndex,
      direction: dir,
      bearing: Math.round(bearing || 0),
      speedKmh: Number((speedKmh ?? 0).toFixed(1)),
      batteryPct: typeof batteryPct === "number" ? Math.round(batteryPct) : null,
      deviceId: deviceId || null,
      source,
      sharedBy,
      isMock: Boolean(isMock),
      waitingForGps: Boolean(waitingForGps),
      isOffline: Boolean(waitingForGps || source === "offline"),
      offRouteKm: Number(routeCheck.toFixed(2)),
      headline: status.headline,
      detail: status.detail,
      destination: status.destination,
      nearestStop,
      updatedAt: now
    },
    stopEtas,
    history
  };
}

// Connected Server-Sent Events (SSE) clients
const sseClients = new Set();

function broadcastState() {
  const payload = `data: ${JSON.stringify(state)}\n\n`;
  for (const res of sseClients) {
    res.write(payload);
  }
}

function checkAuth(req) {
  if (!UPDATE_TOKEN) return true;
  const headerToken = req.headers["x-update-token"];
  const bearer = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const queryToken = req.query.token;
  return (
    headerToken === UPDATE_TOKEN ||
    bearer === UPDATE_TOKEN ||
    queryToken === UPDATE_TOKEN
  );
}

/**
 * Update the bus location from a real source (WhatsApp webhook or live GPS).
 * Automatically pauses Mock GPS mode once real coordinates arrive.
 */
function updateRealBusLocation({ lat, lng, source, sharedBy, speedKmh, bearing, batteryPct, deviceId }) {
  // Real bus data takes over from mock GPS immediately
  mockActive = false;

  const prevLat = state.current.lat;
  const prevLng = state.current.lng;
  const prevIdx = state.current.routeIndex;

  const { index: nextIdx, offRouteKm } = findNearestRouteIndex(lat, lng, routeCoords);
  if (nextIdx > prevIdx) direction = "forward";
  else if (nextIdx < prevIdx) direction = "backward";

  routeIdx = nextIdx;
  const computedBearing =
    typeof bearing === "number" && Number.isFinite(bearing)
      ? bearing
      : computeBearing(prevLat, prevLng, lat, lng);
  const nextHistory = [
    ...state.history.slice(-(MAX_HISTORY - 1)),
    { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) }
  ];

  state = buildStatePayload({
    lat,
    lng,
    routeIndex: nextIdx,
    direction,
    bearing: computedBearing,
    speedKmh: typeof speedKmh === "number" && Number.isFinite(speedKmh) ? speedKmh : 0,
    batteryPct: typeof batteryPct === "number" && Number.isFinite(batteryPct) ? batteryPct : null,
    deviceId: deviceId || null,
    source: source || "live-gps",
    sharedBy: (sharedBy || "Bus Phone").slice(0, 60),
    isMock: false,
    waitingForGps: false,
    offRouteKm,
    history: nextHistory
  });

  savePersistedState(state);
  broadcastState();

  // Resolve a readable place name asynchronously when outside the Pune corridor
  if (offRouteKm > 2) {
    reverseGeocode(lat, lng).then((place) => {
      if (!place || place === lastResolvedPlace) return;
      lastResolvedPlace = place;
      state.current.headline = `Near ${place}`;
      savePersistedState(state);
      broadcastState();
    });
  } else {
    lastResolvedPlace = null;
  }

  return state.current;
}

// =========================================================================
// MOCK LIVE GPS LOOP — Moves shuttle smoothly along real Pune road path
// TODO: Replace this mock loop with your actual bus companion's live
//       location feed (WhatsApp webhook or dedicated phone GPS stream).
// =========================================================================
let mockTimer = null;
function startMockGpsLoop() {
  if (mockTimer || routeCoords.length < 2) return;
  mockTimer = setInterval(() => {
    if (!mockActive) return;

    const step = direction === "forward" ? 2 : -2;
    let nextIdx = routeIdx + step;

    if (nextIdx >= routeCoords.length - 1) {
      nextIdx = routeCoords.length - 1;
      direction = "backward";
    } else if (nextIdx <= 0) {
      nextIdx = 0;
      direction = "forward";
    }

    const [prevLat, prevLng] = routeCoords[routeIdx];
    const [lat, lng] = routeCoords[nextIdx];
    const bearing = computeBearing(prevLat, prevLng, lat, lng);
    routeIdx = nextIdx;

    const nextHistory = [
      ...state.history.slice(-(MAX_HISTORY - 1)),
      { lat, lng }
    ];

    state = buildStatePayload({
      lat,
      lng,
      routeIndex: routeIdx,
      direction,
      bearing,
      speedKmh: AVG_SPEED_KMH,
      source: "mock-gps",
      sharedBy: "Mock Bus GPS (Demo)",
      isMock: true,
      history: nextHistory
    });

    broadcastState();
  }, MOCK_TICK_MS);
}

if (USE_MOCK_GPS) {
  startMockGpsLoop();
}

// ---------- API Routes ----------

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    clients: sseClients.size,
    stops: stops.length,
    routePoints: routeCoords.length,
    mockGps: mockActive
  });
});

app.get("/api/route", (_req, res) => {
  res.json({
    distanceKm: Number((cumDist[cumDist.length - 1] || 0).toFixed(2)),
    avgSpeedKmh: AVG_SPEED_KMH,
    estimatedFullTripMin: Math.round(((cumDist[cumDist.length - 1] || 0) / AVG_SPEED_KMH) * 60),
    stops,
    coordinates: routeCoords
  });
});

app.get("/api/stops", (_req, res) => {
  res.json({ stops });
});

app.get("/api/location", (_req, res) => {
  res.json(state);
});

// Driver privacy helper: immediately hide the bus location for all viewers
function markBusOffline(reason = "Driver stopped sharing live location") {
  mockActive = false;
  lastResolvedPlace = null;
  state = {
    current: {
      lat: routeCoords[0]?.[0] ?? 18.489,
      lng: routeCoords[0]?.[1] ?? 73.822,
      routeIndex: 0,
      direction: "forward",
      bearing: 0,
      speedKmh: 0,
      batteryPct: null,
      deviceId: null,
      source: "offline",
      sharedBy: "Offline",
      isMock: false,
      waitingForGps: true,
      isOffline: true,
      offRouteKm: 0,
      headline: "Shuttle Offline",
      detail: reason,
      destination: stops[stops.length - 1]?.name || "Swargate",
      nearestStop: null,
      updatedAt: new Date().toISOString()
    },
    stopEtas: [],
    history: []
  };
  try {
    if (fs.existsSync(STATE_FILE)) fs.unlinkSync(STATE_FILE);
  } catch {}
  broadcastState();
}

// Auto-offline watchdog: runs every 15s and hides the bus if the driver
// exited OwnTracks / Traccar Client or stopped sending updates for > 3 min.
setInterval(() => {
  if (mockActive || state.current.waitingForGps || state.current.isOffline) return;
  const ageMs = Date.now() - new Date(state.current.updatedAt).getTime();
  if (ageMs > OFFLINE_TIMEOUT_MS) {
    console.log(`Bus auto-marked offline after ${Math.round(ageMs / 1000)}s without GPS.`);
    markBusOffline("No signal from bus — location hidden for privacy");
  }
}, 15000);

// Compute ETA from current bus position to ANY rider's location or checked stop
app.get("/api/eta", (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  if (!isValidCoord(lat, lng)) {
    return res.status(400).json({ error: "Valid lat and lng query params required." });
  }

  const { haversineKm } = require("./lib/locationParser");
  const { index: riderIdx, offRouteKm } = findNearestRouteIndex(lat, lng, routeCoords);
  const nearestStop = findNearestStop(lat, lng, stops);
  const busIsOffline = Boolean(state.current.waitingForGps || state.current.isOffline);

  // If the RIDER is outside the Pune shuttle corridor (> 1.5 km from route),
  // ALWAYS guide them to the nearest stop with distance, travel time & directions
  // (even if the bus is currently offline)!
  if (offRouteKm > 1.5) {
    const targetStop =
      stops.find((s) => s.id === nearestStop?.id) || stops[0];
    const distToStopKm = Number(
      haversineKm(lat, lng, targetStop.lat, targetStop.lng).toFixed(2)
    );
    const isWalkable = distToStopKm <= 2.5;
    const travelMode = isWalkable ? "walk" : "drive";
    const speedForMode = isWalkable ? 5 : 25; // 5 km/h walk, 25 km/h city drive/auto
    const etaToStopMin = Math.max(1, Math.round((distToStopKm / speedForMode) * 60));
    const googleMapsMode = isWalkable ? "walking" : "driving";
    const googleMapsUrl =
      `https://www.google.com/maps/dir/?api=1` +
      `&origin=${lat},${lng}` +
      `&destination=${targetStop.lat},${targetStop.lng}` +
      `&travelmode=${googleMapsMode}`;

    return res.json({
      busOffline: busIsOffline,
      offRoute: true,
      riderOutsideRoute: true,
      rider: { lat, lng, nearestRouteIndex: riderIdx, offRouteKm, nearestStop },
      bus: {
        lat: state.current.lat,
        lng: state.current.lng,
        headline: state.current.headline,
        detail: state.current.detail,
        direction: state.current.direction,
        destination: state.current.destination
      },
      guidance: {
        targetStop: {
          id: targetStop.id,
          name: targetStop.name,
          lat: targetStop.lat,
          lng: targetStop.lng
        },
        distanceKm: distToStopKm,
        travelMode,
        etaMin: etaToStopMin,
        googleMapsUrl
      },
      etaMin: null,
      roadDistanceKm: distToStopKm,
      viaTurnaround: false
    });
  }

  // Never falsely report "Arriving now" when the bus is offline or waiting for GPS
  if (busIsOffline) {
    return res.json({
      busOffline: true,
      etaMin: null,
      roadDistanceKm: null,
      viaTurnaround: false,
      rider: { lat, lng, nearestStop },
      bus: { headline: state.current.headline, detail: state.current.detail }
    });
  }

  // If the bus is actually off the Pune corridor (e.g. in another city),
  // compute real straight/road distance from bus to target — NEVER snap to Ambedkar Chowk!
  const isOffRoute = !state.current.isMock && (state.current.offRouteKm || 0) > 2;
  if (isOffRoute) {
    const directKm = Number(
      haversineKm(state.current.lat, state.current.lng, lat, lng).toFixed(2)
    );
    const etaMin = directKm <= 0.15 ? 0 : Math.max(1, Math.round((directKm / AVG_SPEED_KMH) * 60));
    return res.json({
      busOffline: false,
      offRoute: true,
      rider: { lat, lng, nearestStop },
      bus: {
        lat: state.current.lat,
        lng: state.current.lng,
        headline: state.current.headline,
        direction: state.current.direction,
        destination: state.current.destination
      },
      etaMin,
      roadDistanceKm: directKm,
      viaTurnaround: false
    });
  }

  const { km, viaTurnaround } = computeDirectedDistanceKm(
    state.current.routeIndex,
    riderIdx,
    state.current.direction,
    cumDist
  );
  const roadKm = Number(Math.max(0, km).toFixed(2));
  const actualDirectKm = haversineKm(state.current.lat, state.current.lng, lat, lng);
  const isActuallyAtSpot = actualDirectKm <= 0.15 && roadKm <= 0.18;
  const etaMin = isActuallyAtSpot ? 0 : Math.max(1, Math.round((roadKm / AVG_SPEED_KMH) * 60));

  return res.json({
    busOffline: false,
    offRoute: false,
    riderOutsideRoute: false,
    rider: { lat, lng, nearestRouteIndex: riderIdx, offRouteKm, nearestStop },
    bus: {
      lat: state.current.lat,
      lng: state.current.lng,
      headline: state.current.headline,
      direction: state.current.direction,
      destination: state.current.destination
    },
    etaMin,
    roadDistanceKm: roadKm,
    viaTurnaround
  });
});

// Explicit stop endpoint: driver taps "Stop Bus GPS" -> hides bus for all viewers immediately
app.post("/api/location/stop", (_req, res) => {
  markBusOffline("Driver ended live bus sharing");
  res.json({ ok: true, offline: true });
});

// Real-time SSE stream for watchers
app.get("/api/stream", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  res.write(`data: ${JSON.stringify(state)}\n\n`);
  sseClients.add(res);

  const ping = setInterval(() => {
    res.write(": ping\n\n");
  }, 25000);

  req.on("close", () => {
    clearInterval(ping);
    sseClients.delete(res);
  });
});

// Update endpoint for live bus GPS (or WhatsApp companion)
// TODO: Point your bus companion's location sharing script / app here.
app.post("/api/location", (req, res) => {
  if (!checkAuth(req)) {
    return res.status(401).json({ error: "Unauthorized: invalid update token" });
  }

  let lat = req.body.lat !== undefined ? Number(req.body.lat) : NaN;
  let lng = req.body.lng !== undefined ? Number(req.body.lng) : NaN;
  const whatsappText = req.body.whatsappText || req.body.text || "";

  if (!isValidCoord(lat, lng) && whatsappText) {
    const parsed = parseCoordinatesFromText(whatsappText);
    if (parsed) {
      lat = parsed.lat;
      lng = parsed.lng;
    }
  }

  if (!isValidCoord(lat, lng)) {
    return res.status(400).json({ error: "Valid lat/lng coordinates required." });
  }

  const current = updateRealBusLocation({
    lat,
    lng,
    speedKmh: req.body.speedKmh !== undefined ? Number(req.body.speedKmh) : null,
    bearing: req.body.bearing !== undefined ? Number(req.body.bearing) : null,
    source: req.body.source || "live-gps",
    sharedBy: req.body.sharedBy || "Bus Companion"
  });

  return res.json({ ok: true, current });
});

// Re-enable mock GPS simulation
app.post("/api/mock/resume", (_req, res) => {
  mockActive = true;
  startMockGpsLoop();
  res.json({ ok: true, mockGps: true });
});

// Keep the last 10 incoming Traccar requests (for instant live debugging via /api/traccar/debug)
const recentTraccarLogs = [];
function logTraccarHit(entry) {
  recentTraccarLogs.unshift({ at: new Date().toISOString(), ...entry });
  if (recentTraccarLogs.length > 10) recentTraccarLogs.pop();
}

// ---------- Traccar Client Endpoint (OsmAnd Protocol + Modern JSON) ----------
// Accepts:
//   - GET  /api/traccar?id=...&lat=...&lon=...
//   - POST /api/traccar (OsmAnd form OR modern Traccar JSON)
//   - POST / (in case Traccar Client posts to root URL)
function handleTraccarUpdate(req, res) {
  const q = { ...(req.query || {}), ...(req.body && typeof req.body === "object" ? req.body : {}) };

  let lat = NaN;
  let lng = NaN;
  let speedKmh = null;
  let bearing = null;
  let batteryPct = null;
  let deviceId = String(q.id || q.device_id || q.deviceid || "").trim();

  // Format A: Modern Traccar Client JSON ({ device_id, location: { coords, battery } })
  if (q.location && q.location.coords) {
    const c = q.location.coords;
    lat = Number(c.latitude);
    lng = Number(c.longitude);
    if (c.speed !== undefined && Number(c.speed) >= 0) {
      speedKmh = Number(c.speed) * 3.6;
    }
    if (c.heading !== undefined && Number(c.heading) >= 0) {
      bearing = Number(c.heading);
    }
    if (q.location.battery && q.location.battery.level !== undefined) {
      const lvl = Number(q.location.battery.level);
      batteryPct = lvl <= 1 ? lvl * 100 : lvl;
    }
  } else {
    // Format B: Classic OsmAnd protocol (?id=...&lat=...&lon=...&speed=knots&bearing=...&batt=...)
    lat = Number(q.lat ?? q.latitude);
    lng = Number(q.lon ?? q.lng ?? q.longitude);
    if (q.speed !== undefined && Number(q.speed) >= 0) {
      speedKmh = Number(q.speed) * 1.852;
    }
    if (q.bearing !== undefined && Number(q.bearing) >= 0) {
      bearing = Number(q.bearing);
    }
    if (q.batt !== undefined && q.batt !== "") {
      batteryPct = Number(q.batt);
    }
  }

  const logEntry = {
    method: req.method,
    path: req.path,
    deviceId: deviceId || "(empty)",
    keys: Object.keys(q),
    validCoord: isValidCoord(lat, lng)
  };

  if (TRACCAR_DEVICE_ID && deviceId !== TRACCAR_DEVICE_ID) {
    logTraccarHit({ ...logEntry, result: "403_device_mismatch", expected: TRACCAR_DEVICE_ID });
    return res.status(403).send("Forbidden: unexpected device ID");
  }

  if (!isValidCoord(lat, lng)) {
    logTraccarHit({ ...logEntry, result: "400_invalid_coord" });
    return res.status(400).send("Bad Request: missing valid lat/lon");
  }

  updateRealBusLocation({
    lat,
    lng,
    speedKmh,
    bearing,
    batteryPct,
    deviceId: deviceId || "traccar-bus",
    source: "traccar",
    sharedBy: deviceId ? `Traccar (${deviceId})` : "Traccar Client"
  });

  logTraccarHit({ ...logEntry, result: "200_ok", lat: Number(lat.toFixed(5)), lng: Number(lng.toFixed(5)) });
  return res.status(200).send("OK");
}

app.get("/api/traccar", handleTraccarUpdate);
app.post("/api/traccar", handleTraccarUpdate);
app.post("/", handleTraccarUpdate);

// Debug endpoint: inspect last 10 Traccar / OwnTracks requests received by the server
app.get("/api/traccar/debug", (_req, res) => {
  res.json({
    expectedDeviceId: TRACCAR_DEVICE_ID || null,
    waitingForGps: Boolean(state.current.waitingForGps),
    count: recentTraccarLogs.length,
    recent: recentTraccarLogs
  });
});

// ---------- OwnTracks HTTP Mode Endpoint (Android & iOS, Locked Screen) ----------
// In OwnTracks app:
//   Mode: HTTP
//   URL:  https://pune-shuttle-tracker.onrender.com/api/owntracks
//   (No username/password required unless you add auth later)
app.post("/api/owntracks", (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const msgType = body._type || "";

  if (msgType !== "location") {
    // OwnTracks expects HTTP 200 with JSON array [] for non-location events
    return res.status(200).json([]);
  }

  const lat = Number(body.lat);
  const lng = Number(body.lon);
  const speedKmh =
    typeof body.vel === "number" && Number.isFinite(body.vel) && body.vel >= 0
      ? body.vel // OwnTracks vel is already in km/h
      : null;
  const bearing =
    typeof body.cog === "number" && Number.isFinite(body.cog) && body.cog >= 0
      ? body.cog
      : null;
  const batteryPct =
    typeof body.batt === "number" && Number.isFinite(body.batt)
      ? body.batt
      : null;
  const trackerId = String(body.tid || body.topic || "OT").trim();

  if (!isValidCoord(lat, lng)) {
    logTraccarHit({
      method: "POST",
      path: "/api/owntracks",
      deviceId: trackerId,
      keys: Object.keys(body),
      validCoord: false,
      result: "400_invalid_coord"
    });
    return res.status(400).json([]);
  }

  updateRealBusLocation({
    lat,
    lng,
    speedKmh,
    bearing,
    batteryPct,
    deviceId: trackerId,
    source: "owntracks",
    sharedBy: `OwnTracks (${trackerId})`
  });

  logTraccarHit({
    method: "POST",
    path: "/api/owntracks",
    deviceId: trackerId,
    keys: Object.keys(body),
    validCoord: true,
    result: "200_ok",
    lat: Number(lat.toFixed(5)),
    lng: Number(lng.toFixed(5))
  });

  // OwnTracks HTTP mode expects HTTP 200 with JSON array []
  return res.status(200).json([]);
});

// Public config info (never exposes credentials)
app.get("/api/traccar/config", (_req, res) => {
  res.json({
    ingestUrl: TRACCAR_INGEST_URL,
    apiUrl: TRACCAR_API_URL,
    deviceId: TRACCAR_DEVICE_ID || null,
    pollingEnabled: Boolean(TRACCAR_EMAIL && TRACCAR_PASSWORD),
    pollIntervalMs: TRACCAR_POLL_MS
  });
});

// Optional: Poll Traccar server REST API (e.g. http://demo.traccar.org/api/positions)
// Active automatically when TRACCAR_EMAIL & TRACCAR_PASSWORD are set in environment.
let traccarPollTimer = null;
async function pollTraccarServer() {
  if (!TRACCAR_EMAIL || !TRACCAR_PASSWORD) return;
  try {
    const auth = Buffer.from(`${TRACCAR_EMAIL}:${TRACCAR_PASSWORD}`).toString("base64");
    const headers = { Authorization: `Basic ${auth}`, Accept: "application/json" };

    // Resolve numeric device ID from uniqueId if TRACCAR_DEVICE_ID is set
    let deviceParam = "";
    if (TRACCAR_DEVICE_ID) {
      const devRes = await fetch(
        `${TRACCAR_API_URL}/api/devices?uniqueId=${encodeURIComponent(TRACCAR_DEVICE_ID)}`,
        { headers }
      );
      if (devRes.ok) {
        const devices = await devRes.json();
        if (Array.isArray(devices) && devices[0]?.id !== undefined) {
          deviceParam = `?deviceId=${encodeURIComponent(devices[0].id)}`;
        }
      }
    }

    const posRes = await fetch(`${TRACCAR_API_URL}/api/positions${deviceParam}`, { headers });
    if (!posRes.ok) {
      console.warn("Traccar API poll HTTP", posRes.status);
      return;
    }

    const positions = await posRes.json();
    const latest = Array.isArray(positions) ? positions[positions.length - 1] : null;
    if (!latest || !isValidCoord(Number(latest.latitude), Number(latest.longitude))) return;

    const speedKmh =
      typeof latest.speed === "number" && Number.isFinite(latest.speed)
        ? latest.speed * 1.852 // Traccar API speed is in knots
        : null;
    const batteryPct =
      latest.attributes && typeof latest.attributes.batteryLevel === "number"
        ? latest.attributes.batteryLevel
        : null;

    updateRealBusLocation({
      lat: Number(latest.latitude),
      lng: Number(latest.longitude),
      speedKmh,
      bearing: typeof latest.course === "number" ? latest.course : null,
      batteryPct,
      deviceId: TRACCAR_DEVICE_ID || String(latest.deviceId || "traccar-bus"),
      source: "traccar",
      sharedBy: `Traccar (${TRACCAR_DEVICE_ID || latest.deviceId})`
    });
  } catch (err) {
    console.warn("Traccar poll error:", err.message);
  }
}

if (TRACCAR_EMAIL && TRACCAR_PASSWORD) {
  console.log(`Traccar polling enabled for ${TRACCAR_API_URL} every ${TRACCAR_POLL_MS}ms`);
  pollTraccarServer();
  traccarPollTimer = setInterval(pollTraccarServer, TRACCAR_POLL_MS);
}

// ---------- WhatsApp Webhook (Twilio Sandbox / Business) ----------
// Ready for automatic live location updates from the person inside the bus.
app.post("/api/webhook/whatsapp", (req, res) => {
  const { Latitude, Longitude, Body, ProfileName, From } = req.body || {};

  let coords = null;
  if (Latitude !== undefined && Longitude !== undefined) {
    const lat = parseFloat(Latitude);
    const lng = parseFloat(Longitude);
    if (isValidCoord(lat, lng)) coords = { lat, lng };
  }
  if (!coords && Body) coords = parseCoordinatesFromText(Body);

  res.type("text/xml");
  if (!coords) {
    return res.send(
      `<Response><Message>Pune Shuttle: Please share your Live Location pin to update the bus.</Message></Response>`
    );
  }

  const current = updateRealBusLocation({
    lat: coords.lat,
    lng: coords.lng,
    source: "whatsapp",
    sharedBy: ProfileName || From || "Bus Companion"
  });

  return res.send(
    `<Response><Message>Shuttle updated: ${current.headline} (${current.detail})</Message></Response>`
  );
});

// ---------- WhatsApp Webhook (Meta Cloud API) ----------
app.get("/api/webhook/whatsapp/meta", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  if (mode === "subscribe" && token === META_VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

app.post("/api/webhook/whatsapp/meta", (req, res) => {
  const entries = req.body?.entry || [];
  let updated = false;

  for (const entry of entries) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      const senderName = value.contacts?.[0]?.profile?.name || "Bus Companion";
      for (const msg of value.messages || []) {
        if (msg.type === "location" && msg.location) {
          const lat = parseFloat(msg.location.latitude);
          const lng = parseFloat(msg.location.longitude);
          if (isValidCoord(lat, lng)) {
            updateRealBusLocation({ lat, lng, source: "whatsapp", sharedBy: senderName });
            updated = true;
          }
        } else if (msg.type === "text" && msg.text?.body) {
          const parsed = parseCoordinatesFromText(msg.text.body);
          if (parsed) {
            updateRealBusLocation({ lat: parsed.lat, lng: parsed.lng, source: "whatsapp", sharedBy: senderName });
            updated = true;
          }
        }
      }
    }
  }

  res.status(200).json({ received: true, updated });
});

app.listen(PORT, () => {
  console.log(`Pune Shuttle Tracker running on http://localhost:${PORT} (mockGPS=${mockActive})`);
});
