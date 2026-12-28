/**
 * Utilities for parsing coordinates from WhatsApp messages / map links
 * and computing nearest Pune shuttle stop.
 */

function isValidCoord(lat, lng) {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Parse lat/lng from:
 * - Google Maps URLs: ?q=18.49,73.83 | /@18.49,73.83,15z | ll=18.49,73.83 | query=18.49,73.83
 * - geo:18.49,73.83
 * - Raw text containing "18.49, 73.83" or "18.49 73.83"
 */
function parseCoordinatesFromText(input) {
  if (!input || typeof input !== "string") return null;
  const text = input.trim();

  const patterns = [
    /[?&](?:q|ll|query|center|destination|saddr|daddr)=(-?\d{1,2}\.\d+)[,\s]+(-?\d{1,3}\.\d+)/i,
    /@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/i,
    /geo:(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/i,
    /(-?\d{1,2}\.\d{3,})\s*[,\s]\s*(-?\d{1,3}\.\d{3,})/
  ];

  for (const regex of patterns) {
    const match = text.match(regex);
    if (match) {
      const lat = parseFloat(match[1]);
      const lng = parseFloat(match[2]);
      if (isValidCoord(lat, lng)) {
        return { lat, lng };
      }
    }
  }

  return null;
}

/**
 * Haversine distance in kilometers between two coordinates.
 */
function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Find the closest shuttle stop to a given coordinate.
 */
function findNearestStop(lat, lng, stops) {
  if (!Array.isArray(stops) || stops.length === 0) return null;

  let nearest = null;
  let minDist = Infinity;

  for (const stop of stops) {
    const dist = haversineKm(lat, lng, stop.lat, stop.lng);
    if (dist < minDist) {
      minDist = dist;
      nearest = {
        id: stop.id,
        name: stop.name,
        distanceKm: Number(dist.toFixed(2))
      };
    }
  }

  return nearest;
}

module.exports = {
  isValidCoord,
  parseCoordinatesFromText,
  haversineKm,
  findNearestStop
};
