/* Pune Shuttle — Live Road Map, Mock GPS & Rider ETA Tracker */

const busIconSvg = `
  <div class="bus-marker-wrap">
    <div class="bus-pulse"></div>
    <div class="bus-badge" aria-label="Shuttle Bus">
      <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M8 6v6" /><path d="M15 6v6" /><path d="M2 12h19.6" />
        <path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3" />
        <circle cx="7" cy="18" r="2" /><path d="M9 18h5" /><circle cx="16" cy="18" r="2" />
      </svg>
    </div>
  </div>
`;

const youMarkerHtml = `
  <div class="you-marker-wrap">
    <div class="you-pulse"></div>
    <div class="you-dot" aria-label="Your Location"></div>
  </div>
`;

let map = null;
let routeBounds = null;
let routeCoords = [];
let stops = [];
let busMarker = null;
let youMarker = null;
let traveledLine = null;
let guidanceLine = null;
let mapLocked = true;
let followBus = false;
let hasAutoFocusedOffRoute = false;
let hasCenteredOnRider = false;

let latestState = null;
let riderLocation = null; // { lat, lng, label, isMockStop }
let riderWatchId = null;
let busWatchId = null;
let etaFetchTimer = null;

// UI refs
const liveBadge = document.getElementById("liveBadge");
const liveBadgeText = document.getElementById("liveBadgeText");
const directionChip = document.getElementById("directionChip");
const routeDistChip = document.getElementById("routeDistChip");
const toggleLockBtn = document.getElementById("toggleLockBtn");
const fitRouteBtn = document.getElementById("fitRouteBtn");
const followBusBtn = document.getElementById("followBusBtn");
const stopBusShareBtn = document.getElementById("stopBusShareBtn");
const locateBusOffscreenBtn = document.getElementById("locateBusOffscreenBtn");
const locateBusOffscreenText = document.getElementById("locateBusOffscreenText");
const mapSkeleton = document.getElementById("mapSkeleton");
const appShell = document.getElementById("appShell");

const hudHeadline = document.getElementById("hudHeadline");
const hudDetail = document.getElementById("hudDetail");
const hudNextEta = document.getElementById("hudNextEta");
const hudSpeed = document.getElementById("hudSpeed");
const hudUpdated = document.getElementById("hudUpdated");

const riderModeTag = document.getElementById("riderModeTag");
const riderEtaBig = document.getElementById("riderEtaBig");
const riderDistText = document.getElementById("riderDistText");
const riderEtaDesc = document.getElementById("riderEtaDesc");
const waitingStopChips = document.getElementById("waitingStopChips");

const timelineDirLabel = document.getElementById("timelineDirLabel");
const routeTimeline = document.getElementById("routeTimeline");

const shareLocationBtn = document.getElementById("shareLocationBtn");
const shareWhatsappBtn = document.getElementById("shareWhatsappBtn");
const locationModal = document.getElementById("locationModal");
const optMyLocation = document.getElementById("optMyLocation");
const optBusLocation = document.getElementById("optBusLocation");
const closeModalBtn = document.getElementById("closeModalBtn");
const toastEl = document.getElementById("toast");

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => toastEl.classList.remove("show"), 2600);
}

function timeAgo(iso) {
  if (!iso) return "—";
  const sec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 5) return "Now";
  if (sec < 60) return `${sec}s ago`;
  return `${Math.floor(sec / 60)}m ago`;
}

function formatEta(minutes) {
  if (minutes <= 0) return "Now";
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function setBadge(mode, source) {
  liveBadge.className = "pill";
  if (mode === "live") {
    liveBadge.classList.add("pill-live");
    liveBadgeText.textContent =
      source === "traccar"
        ? "Traccar Live"
        : source === "owntracks"
          ? "OwnTracks Live"
          : "Live GPS";
  } else if (mode === "waiting" || mode === "offline") {
    liveBadge.classList.add("pill-offline");
    liveBadgeText.textContent = "Offline";
  } else {
    liveBadge.classList.add("pill-demo");
    liveBadgeText.textContent = "Demo GPS";
  }
}

function applyMapLock(locked) {
  mapLocked = locked;
  if (!map) return;

  if (locked) {
    map.dragging.disable();
    map.scrollWheelZoom.disable();
    map.doubleClickZoom.disable();
    map.boxZoom.disable();
    map.keyboard.disable();
    map.touchZoom.disable();
    toggleLockBtn.textContent = "Map Locked";
    fitRoute();
  } else {
    map.dragging.enable();
    map.scrollWheelZoom.enable();
    map.doubleClickZoom.enable();
    map.boxZoom.enable();
    map.keyboard.enable();
    map.touchZoom.enable();
    toggleLockBtn.textContent = "Lock Map";
  }
}

function fitRoute() {
  if (!map || !routeBounds) return;
  map.fitBounds(routeBounds.pad(0.18), { paddingBottomRight: [0, 68], animate: false });
}

function initMap(routePayload) {
  stops = routePayload.stops || [];
  routeCoords = routePayload.coordinates || [];

  routeDistChip.textContent = `Official Road • ${routePayload.distanceKm} km`;

  map = L.map("map", {
    zoomControl: false,
    attributionControl: true
  });

  // Clean, readable light basemap (OpenStreetMap)
  // minZoom 5 allows showing real bus locations anywhere (e.g. Nashik, Pune, etc.)
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 18,
    minZoom: 5,
    attribution: "&copy; OpenStreetMap"
  }).addTo(map);

  routeBounds = L.latLngBounds(routeCoords);

  // Outer white casing so the official road path pops clearly over the map
  L.polyline(routeCoords, {
    color: "#ffffff",
    weight: 10,
    opacity: 0.92,
    lineJoin: "round",
    lineCap: "round"
  }).addTo(map);

  // Official Pune road path
  L.polyline(routeCoords, {
    color: "#2563eb",
    weight: 5.5,
    opacity: 0.88,
    lineJoin: "round",
    lineCap: "round"
  }).addTo(map);

  // Traveled progress line (orange highlight behind the bus)
  traveledLine = L.polyline([], {
    color: "#f97316",
    weight: 5.5,
    opacity: 0.95,
    lineJoin: "round",
    lineCap: "round"
  }).addTo(map);

  // Stop markers with permanent labels
  stops.forEach((stop, i) => {
    const icon = L.divIcon({
      className: "",
      html: `<div class="stop-pin" id="pin-${stop.id}">${i + 1}</div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14]
    });

    L.marker([stop.lat, stop.lng], { icon, zIndexOffset: 200 })
      .addTo(map)
      .bindTooltip(stop.name, {
        permanent: true,
        direction: "top",
        offset: [0, -16],
        className: "stop-tooltip"
      });
  });

  // Live Shuttle Bus Marker
  const busIcon = L.divIcon({
    className: "bus-marker-container",
    html: busIconSvg,
    iconSize: [52, 52],
    iconAnchor: [26, 26]
  });

  const startCoord = routeCoords[0] || [18.489, 73.822];
  busMarker = L.marker(startCoord, { icon: busIcon, zIndexOffset: 1000 }).addTo(map);

  renderWaitingChips();
  applyMapLock(true);

  map.on("moveend zoomend", updateOffscreenBusButton);
}

function renderWaitingChips() {
  waitingStopChips.innerHTML = stops
    .map(
      (s) =>
        `<button class="wait-chip" type="button" data-id="${s.id}" data-lat="${s.lat}" data-lng="${s.lng}" data-name="${s.name}">At ${s.name}</button>`
    )
    .join("");

  waitingStopChips.querySelectorAll(".wait-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      setRiderLocation(
        Number(btn.dataset.lat),
        Number(btn.dataset.lng),
        btn.dataset.name,
        true
      );
      waitingStopChips.querySelectorAll(".wait-chip").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
    });
  });
}

function setRiderLocation(lat, lng, label, isStopPreset = false) {
  riderLocation = { lat, lng, label, isStopPreset };

  // ONLY drop a "You are here" marker on the map when the user ACTUALLY shared their real GPS!
  if (isStopPreset) {
    if (youMarker) {
      map.removeLayer(youMarker);
      youMarker = null;
    }
    if (guidanceLine) {
      map.removeLayer(guidanceLine);
      guidanceLine = null;
    }
    riderModeTag.textContent = `Checking: ${label}`;
    riderModeTag.style.background = "rgba(148, 163, 184, 0.25)";
    riderModeTag.style.color = "#e2e8f0";
  } else {
    const youIcon = L.divIcon({
      className: "",
      html: youMarkerHtml,
      iconSize: [36, 36],
      iconAnchor: [18, 18]
    });

    if (!youMarker) {
      youMarker = L.marker([lat, lng], { icon: youIcon, zIndexOffset: 900 })
        .addTo(map)
        .bindTooltip("You are here", {
          permanent: true,
          direction: "bottom",
          offset: [0, 12],
          className: "stop-tooltip"
        });
    } else {
      youMarker.setLatLng([lat, lng]);
    }

    riderModeTag.textContent = "Your Live GPS";
    riderModeTag.style.background = "rgba(14, 165, 233, 0.28)";
    riderModeTag.style.color = "#bae6fd";
  }

  refreshRiderEta();
  if (latestState) renderTimeline(latestState.stopEtas, latestState.current);
}

async function refreshRiderEta() {
  if (!riderLocation) return;
  try {
    const res = await fetch(`/api/eta?lat=${riderLocation.lat}&lng=${riderLocation.lng}`);
    if (!res.ok) return;
    const data = await res.json();

    if (data.riderOutsideRoute && data.guidance) {
      const g = data.guidance;
      const modeWord = g.travelMode === "walk" ? "walk" : "drive";
      const distLabel = g.distanceKm < 1 ? `${Math.round(g.distanceKm * 1000)} m` : `${g.distanceKm} km`;
      const offlineNote = data.busOffline ? " (Shuttle is currently offline.)" : "";

      riderEtaBig.textContent = `~${formatEta(g.etaMin)} ${modeWord}`;
      riderEtaBig.className = "eta-big";
      riderEtaBig.style.color = "#fbbf24";
      riderDistText.textContent = `${distLabel} to stop`;
      riderModeTag.textContent = "Reach Nearest Stop";
      riderModeTag.style.background = "rgba(251, 191, 36, 0.22)";
      riderModeTag.style.color = "#fde68a";

      riderEtaDesc.innerHTML =
        `You are outside the shuttle route. Head to <strong>${g.targetStop.name}</strong> (~${formatEta(g.etaMin)} ${modeWord} • ${distLabel}) to catch the bus.${offlineNote}
        <a class="directions-btn" href="${g.googleMapsUrl}" target="_blank" rel="noopener">Get Directions to ${g.targetStop.name} →</a>`;

      // Draw a subtle dashed sky-blue line from rider's location to the nearest route stop
      if (map && riderLocation && !riderLocation.isStopPreset) {
        const linePts = [
          [riderLocation.lat, riderLocation.lng],
          [g.targetStop.lat, g.targetStop.lng]
        ];
        if (!guidanceLine) {
          guidanceLine = L.polyline(linePts, {
            color: "#0ea5e9",
            weight: 3.5,
            opacity: 0.85,
            dashArray: "7, 9"
          }).addTo(map);
        } else {
          guidanceLine.setLatLngs(linePts);
        }
      }
      return;
    }

    if (data.busOffline) {
      if (guidanceLine) {
        map.removeLayer(guidanceLine);
        guidanceLine = null;
      }
      riderEtaBig.textContent = "Bus Offline";
      riderEtaBig.className = "eta-big";
      riderEtaBig.style.color = "#94a3b8";
      riderDistText.textContent = "";
      riderEtaDesc.innerHTML =
        `The shuttle is not currently sharing a live location. Check back when the bus starts its trip.`;
      return;
    }

    // Clear guidance line when rider is back on the route
    if (guidanceLine) {
      map.removeLayer(guidanceLine);
      guidanceLine = null;
    }

    riderEtaBig.style.color = "";
    if (data.etaMin === 0) {
      riderEtaBig.textContent = "Arriving now";
      riderEtaBig.className = "eta-big arriving";
    } else {
      riderEtaBig.textContent = `~${formatEta(data.etaMin)}`;
      riderEtaBig.className = "eta-big";
    }

    const unitLabel = data.offRoute ? "away" : "by road";
    riderDistText.textContent = `${data.roadDistanceKm} km ${unitLabel}`;

    const turnaroundNote = data.viaTurnaround
      ? ` (bus will turn around at ${data.bus.destination} first)`
      : "";
    const nearestName = riderLocation.label || data.rider?.nearestStop?.name || "your location";

    riderEtaDesc.innerHTML = `Bus is currently <strong>${data.bus.headline}</strong> and will reach <strong>${nearestName}</strong> in <strong>${
      data.etaMin === 0 ? "under a minute" : `~${formatEta(data.etaMin)}`
    }</strong>${turnaroundNote}.`;
  } catch (err) {
    console.warn("ETA lookup failed:", err);
  }
}

function renderTimeline(stopEtas, current) {
  const isOffline = Boolean(current?.waitingForGps || current?.isOffline);
  const sourceStops = Array.isArray(stopEtas) && stopEtas.length > 0 ? stopEtas : stops;
  if (!Array.isArray(sourceStops) || sourceStops.length === 0) return;

  const isForward = current.direction !== "backward";
  timelineDirLabel.textContent = isOffline
    ? "Offline"
    : isForward
      ? "→ Swargate"
      : "→ Ambedkar Chowk";

  const ordered = isForward ? [...sourceStops] : [...sourceStops].reverse();

  routeTimeline.innerHTML = ordered
    .map((stop, idx) => {
      const isSelectedCheck =
        riderLocation &&
        riderLocation.isStopPreset &&
        riderLocation.label === stop.name;

      let itemStatus = isOffline ? "upcoming" : stop.status;
      let etaHtml = "";
      if (isOffline) {
        etaHtml = `<div class="tl-min" style="color:var(--muted);">—</div><div class="tl-km">Offline</div>`;
      } else if (stop.status === "arrived") {
        etaHtml = `<div class="tl-min">At stop</div><div class="tl-km">Now</div>`;
      } else if (stop.status === "passed") {
        etaHtml = `<div class="tl-min">Passed</div><div class="tl-km">~${formatEta(stop.etaMin)} return</div>`;
      } else {
        etaHtml = `<div class="tl-min">~${formatEta(stop.etaMin)}</div><div class="tl-km">${stop.distanceKm} km</div>`;
      }

      return `
        <div class="timeline-item ${itemStatus}">
          <div class="timeline-node">${!isOffline && stop.status === "arrived" ? "🚌" : idx + 1}</div>
          <div>
            <div class="tl-name">
              ${stop.name}
              ${isSelectedCheck ? `<span class="you-tag">Checking</span>` : ""}
            </div>
            <div class="tl-sub">${stop.subtitle || ""}</div>
          </div>
          <div class="tl-eta">${etaHtml}</div>
        </div>
      `;
    })
    .join("");

  // Highlight active stop pin on map (only when real/mock GPS is active)
  sourceStops.forEach((s) => {
    const el = document.getElementById(`pin-${s.id}`);
    if (el) el.classList.toggle("active", !isOffline && s.status === "arrived");
  });
}

function updateOffscreenBusButton() {
  if (!map || !latestState?.current || latestState.current.waitingForGps) {
    locateBusOffscreenBtn.hidden = true;
    return;
  }
  const { lat, lng, offRouteKm } = latestState.current;
  const visible = map.getBounds().pad(-0.08).contains([lat, lng]);
  if (visible) {
    locateBusOffscreenBtn.hidden = true;
  } else {
    const extra = offRouteKm && offRouteKm > 2 ? ` (${offRouteKm} km away)` : "";
    locateBusOffscreenText.textContent = `Bus is off-screen${extra} — Locate Bus`;
    locateBusOffscreenBtn.hidden = false;
  }
}

function focusOnBus(lat, lng, zoom = 15) {
  if (!map) return;
  if (mapLocked) applyMapLock(false);
  map.setView([lat, lng], Math.max(map.getZoom(), zoom), { animate: true });
  setTimeout(updateOffscreenBusButton, 350);
}

function applyState(state) {
  if (!state || !state.current) return;
  latestState = state;
  const { current, stopEtas } = state;

  if (current.waitingForGps || current.isOffline) {
    setBadge("offline", current.source);
    // Immediately clear any stale ETA minutes whenever the bus is offline
    riderEtaBig.textContent = "Bus Offline";
    riderEtaBig.className = "eta-big";
    riderEtaBig.style.color = "#94a3b8";
    riderDistText.textContent = "";
    riderEtaDesc.innerHTML =
      "The shuttle is currently offline. Live arrival time will appear once the bus starts its trip.";
  } else {
    setBadge(current.isMock ? "demo" : "live", current.source);
  }

  if (busMarker) {
    if (current.waitingForGps) {
      // Do NOT show a fake bus parked at Ambedkar Chowk while waiting for real GPS
      busMarker.setOpacity(0);
    } else {
      busMarker.setOpacity(1);
      busMarker.setLatLng([current.lat, current.lng]);
    }
  }

  // IMPORTANT: If a real bus GPS update arrives outside the Pune route (e.g. Nashik),
  // automatically unlock & center the map on the real bus so it is never hidden off-screen!
  const isOffRoute = !current.waitingForGps && !current.isMock && (current.offRouteKm || 0) > 2;
  if (isOffRoute && (!hasAutoFocusedOffRoute || followBus)) {
    hasAutoFocusedOffRoute = true;
    followBus = true;
    followBusBtn.textContent = "Following Bus";
    focusOnBus(current.lat, current.lng, 15);
  } else if (followBus && !current.waitingForGps) {
    map.panTo([current.lat, current.lng], { animate: true });
  }

  // Highlight traveled road segment only when bus is on the Pune route
  if (traveledLine && routeCoords.length > 1) {
    if (isOffRoute || current.waitingForGps) {
      traveledLine.setLatLngs([]);
    } else {
      const idx = Math.max(0, Math.min(routeCoords.length - 1, current.routeIndex || 0));
      const slice =
        current.direction === "forward"
          ? routeCoords.slice(0, idx + 1)
          : routeCoords.slice(idx);
      traveledLine.setLatLngs(slice);
    }
  }

  directionChip.textContent = isOffRoute
    ? "Live GPS Active"
    : `→ ${current.destination}`;
  hudHeadline.textContent = current.headline;
  const battSuffix =
    typeof current.batteryPct === "number" ? ` • Bus Battery ${current.batteryPct}%` : "";
  hudDetail.textContent = `${current.detail}${battSuffix}`;
  hudSpeed.textContent = `${Math.round(current.speedKmh || 0)} km/h`;
  hudUpdated.textContent = current.waitingForGps ? "—" : timeAgo(current.updatedAt);

  // Next stop ETA directly ahead
  const nextStop = (stopEtas || [])
    .filter((s) => s.status === "upcoming" && !s.viaTurnaround)
    .sort((a, b) => a.distanceKm - b.distanceKm)[0];

  if (current.waitingForGps || isOffRoute) {
    hudNextEta.textContent = isOffRoute ? `${Math.round(current.offRouteKm)} km` : "—";
  } else if ((stopEtas || []).some((s) => s.status === "arrived")) {
    hudNextEta.textContent = "Arrived";
  } else if (nextStop) {
    hudNextEta.textContent = `~${formatEta(nextStop.etaMin)}`;
  } else {
    hudNextEta.textContent = "—";
  }

  renderTimeline(stopEtas, current);
  updateOffscreenBusButton();

  // Refresh waiting rider ETA smoothly only when bus is online
  if (riderLocation && !current.waitingForGps && !current.isOffline) {
    clearTimeout(etaFetchTimer);
    etaFetchTimer = setTimeout(refreshRiderEta, 200);
  }
}

function connectStream() {
  const es = new EventSource("/api/stream");
  es.onmessage = (event) => {
    try {
      applyState(JSON.parse(event.data));
    } catch (err) {
      console.warn("Invalid SSE payload:", err);
    }
  };
  es.onerror = () => setBadge("offline");
}

// ---------- User Actions: ONLY "Share Location" & "Share on WhatsApp" ----------

function openModal() {
  locationModal.classList.add("open");
}

function closeModal() {
  locationModal.classList.remove("open");
}

shareLocationBtn.addEventListener("click", openModal);
closeModalBtn.addEventListener("click", closeModal);
locationModal.addEventListener("click", (e) => {
  if (e.target === locationModal) closeModal();
});

// Option 1: Share Rider's Current / Live Location (waiting commuter)
optMyLocation.addEventListener("click", () => {
  closeModal();
  if (!navigator.geolocation) {
    showToast("GPS not available — pick a waiting stop below.");
    return;
  }

  if (riderWatchId !== null) navigator.geolocation.clearWatch(riderWatchId);
  hasCenteredOnRider = false;
  showToast("Finding your live location...");

  riderWatchId = navigator.geolocation.watchPosition(
    (pos) => {
      const { latitude, longitude } = pos.coords;
      waitingStopChips.querySelectorAll(".wait-chip").forEach((b) => b.classList.remove("active"));
      setRiderLocation(latitude, longitude, "your location", false);
      if (!hasCenteredOnRider && map) {
        hasCenteredOnRider = true;
        followBus = false;
        followBusBtn.textContent = "Follow Bus";
        if (mapLocked) applyMapLock(false);
        map.setView([latitude, longitude], 15, { animate: true });
        showToast("Showing your live location");
      }
    },
    (err) => {
      showToast(`Location denied (${err.message}). Pick a waiting stop below.`);
    },
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 12000 }
  );
});

// Option 2: Companion sitting inside the bus shares live GPS (Android Chrome & iOS Safari)
optBusLocation.addEventListener("click", () => {
  closeModal();
  if (!navigator.geolocation) {
    showToast("GPS not supported in this browser.");
    return;
  }

  if (busWatchId !== null) navigator.geolocation.clearWatch(busWatchId);
  followBus = true;
  followBusBtn.textContent = "Following Bus";
  stopBusShareBtn.style.display = "inline-flex";
  showToast("Sharing your live GPS as the Bus — map will center on you!");

  busWatchId = navigator.geolocation.watchPosition(
    async (pos) => {
      const speedKmh =
        typeof pos.coords.speed === "number" && pos.coords.speed >= 0
          ? pos.coords.speed * 3.6
          : 0;
      try {
        const res = await fetch("/api/location", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            speedKmh,
            bearing: typeof pos.coords.heading === "number" ? pos.coords.heading : null,
            source: "live-gps",
            sharedBy: "Bus Live GPS"
          })
        });
        if (res.ok) {
          focusOnBus(pos.coords.latitude, pos.coords.longitude, 15);
        }
      } catch (e) {
        console.warn("Bus GPS upload failed:", e);
      }
    },
    (err) => {
      showToast(`Bus GPS error: ${err.message}`);
      stopBusShareBtn.style.display = "none";
    },
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 }
  );
});

stopBusShareBtn.addEventListener("click", async () => {
  if (busWatchId !== null) {
    navigator.geolocation.clearWatch(busWatchId);
    busWatchId = null;
  }
  stopBusShareBtn.style.display = "none";
  try {
    await fetch("/api/location/stop", { method: "POST" });
  } catch {}
  showToast("Live bus GPS stopped — bus is now hidden for privacy.");
});

// Share on WhatsApp
shareWhatsappBtn.addEventListener("click", () => {
  const url = window.location.origin;
  const info = latestState?.current
    ? `${latestState.current.headline} (${latestState.current.detail}).`
    : "";
  const msg = `Track the Pune Shuttle live here: ${url} ${info}`.trim();
  window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, "_blank", "noopener");
});

// Map controls
function jumpToBus() {
  if (!latestState?.current || latestState.current.waitingForGps) {
    showToast("No live bus GPS received yet.");
    return;
  }
  followBus = true;
  followBusBtn.textContent = "Following Bus";
  focusOnBus(latestState.current.lat, latestState.current.lng, 15);
}
followBusBtn.addEventListener("click", jumpToBus);
locateBusOffscreenBtn.addEventListener("click", jumpToBus);
toggleLockBtn.addEventListener("click", () => applyMapLock(!mapLocked));
fitRouteBtn.addEventListener("click", () => {
  followBus = false;
  followBusBtn.textContent = "Follow Bus";
  fitRoute();
});

// Keep relative time fresh
setInterval(() => {
  if (latestState?.current?.updatedAt) {
    hudUpdated.textContent = timeAgo(latestState.current.updatedAt);
  }
}, 5000);

// Boot
async function boot() {
  try {
    const [routeRes, locRes] = await Promise.all([
      fetch("/api/route"),
      fetch("/api/location")
    ]);
    const routePayload = await routeRes.json();
    const locPayload = await locRes.json();

    initMap(routePayload);
    applyState(locPayload);
    if (mapSkeleton) mapSkeleton.classList.add("hidden");
    if (appShell) appShell.classList.remove("is-loading");
    connectStream();
  } catch (err) {
    console.error("Boot error:", err);
    if (mapSkeleton) mapSkeleton.classList.add("hidden");
    if (appShell) appShell.classList.remove("is-loading");
    setBadge("offline");
    hudHeadline.textContent = "Unable to connect";
  }
}

boot();
