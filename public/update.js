/* Driver / WhatsApp Location Update Page */

const whatsappForm = document.getElementById("whatsappForm");
const whatsappTextEl = document.getElementById("whatsappText");
const sharedByEl = document.getElementById("sharedBy");
const updateTokenEl = document.getElementById("updateToken");
const whatsappFeedback = document.getElementById("whatsappFeedback");

const startGpsBtn = document.getElementById("startGpsBtn");
const stopGpsBtn = document.getElementById("stopGpsBtn");
const gpsFeedback = document.getElementById("gpsFeedback");

const quickStopsEl = document.getElementById("quickStops");
const resetTrailBtn = document.getElementById("resetTrailBtn");
const quickFeedback = document.getElementById("quickFeedback");

const twilioWebhookUrl = document.getElementById("twilioWebhookUrl");
const metaWebhookUrl = document.getElementById("metaWebhookUrl");

let gpsWatchId = null;

// Display full webhook URLs for current host
twilioWebhookUrl.textContent = `${window.location.origin}/api/webhook/whatsapp`;
metaWebhookUrl.textContent = `${window.location.origin}/api/webhook/whatsapp/meta`;

function showFeedback(el, message, ok) {
  el.textContent = message;
  el.className = `feedback show ${ok ? "ok" : "err"}`;
}

function getHeaders() {
  const headers = { "Content-Type": "application/json" };
  const token = updateTokenEl.value.trim();
  if (token) headers["x-update-token"] = token;
  return headers;
}

async function sendUpdate(payload, feedbackEl) {
  try {
    const res = await fetch("/api/location", {
      method: "POST",
      headers: getHeaders(),
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) {
      showFeedback(feedbackEl, data.error || "Failed to update location", false);
      return false;
    }
    const stopName = data.current?.nearestStop?.name || `${data.current.lat}, ${data.current.lng}`;
    showFeedback(feedbackEl, `Updated! Shuttle is now near ${stopName}.`, true);
    return true;
  } catch (err) {
    showFeedback(feedbackEl, "Network error while updating location.", false);
    return false;
  }
}

whatsappForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const whatsappText = whatsappTextEl.value.trim();
  if (!whatsappText) return;
  await sendUpdate(
    {
      whatsappText,
      sharedBy: sharedByEl.value.trim() || "WhatsApp",
      source: "whatsapp"
    },
    whatsappFeedback
  );
});

startGpsBtn.addEventListener("click", () => {
  if (!navigator.geolocation) {
    showFeedback(gpsFeedback, "Geolocation is not supported in this browser.", false);
    return;
  }

  startGpsBtn.disabled = true;
  stopGpsBtn.disabled = false;
  showFeedback(gpsFeedback, "Waiting for GPS signal...", true);

  gpsWatchId = navigator.geolocation.watchPosition(
    (pos) => {
      const { latitude, longitude, accuracy } = pos.coords;
      sendUpdate(
        {
          lat: latitude,
          lng: longitude,
          source: "gps",
          sharedBy: sharedByEl.value.trim() || "Live GPS",
          label: `Live GPS (±${Math.round(accuracy)}m)`
        },
        gpsFeedback
      );
    },
    (err) => {
      showFeedback(gpsFeedback, `GPS error: ${err.message}`, false);
      startGpsBtn.disabled = false;
      stopGpsBtn.disabled = true;
    },
    {
      enableHighAccuracy: true,
      maximumAge: 3000,
      timeout: 15000
    }
  );
});

stopGpsBtn.addEventListener("click", () => {
  if (gpsWatchId !== null) {
    navigator.geolocation.clearWatch(gpsWatchId);
    gpsWatchId = null;
  }
  startGpsBtn.disabled = false;
  stopGpsBtn.disabled = true;
  showFeedback(gpsFeedback, "Live GPS sharing stopped.", true);
});

resetTrailBtn.addEventListener("click", async () => {
  try {
    const res = await fetch("/api/location/reset-trail", {
      method: "POST",
      headers: getHeaders()
    });
    if (res.ok) {
      showFeedback(quickFeedback, "Route trail cleared.", true);
    } else {
      showFeedback(quickFeedback, "Unable to clear trail (check token).", false);
    }
  } catch {
    showFeedback(quickFeedback, "Network error clearing trail.", false);
  }
});

async function loadQuickStops() {
  try {
    const res = await fetch("/api/stops");
    const data = await res.json();
    const stops = data.stops || [];

    quickStopsEl.innerHTML = stops
      .map(
        (s) =>
          `<button class="btn" type="button" data-lat="${s.lat}" data-lng="${s.lng}" data-name="${s.name}">${s.order}. ${s.name}</button>`
      )
      .join("");

    quickStopsEl.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        sendUpdate(
          {
            lat: Number(btn.dataset.lat),
            lng: Number(btn.dataset.lng),
            source: "manual",
            sharedBy: sharedByEl.value.trim() || "Quick Test",
            label: `At ${btn.dataset.name}`
          },
          quickFeedback
        );
      });
    });
  } catch (err) {
    console.warn("Could not load stops:", err);
  }
}

loadQuickStops();
