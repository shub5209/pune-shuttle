/**
 * Road-aware route & ETA engine for Pune Shuttle.
 * Uses real road coordinates (data/route.json) fetched from OSRM.
 */

const { haversineKm } = require("./locationParser");

// Realistic Pune city shuttle speed (km/h) for ETA calculations.
const DEFAULT_CITY_SPEED_KMH = 18;

/**
 * Compute cumulative distances (km) along a list of [lat, lng] coordinates.
 */
function buildCumulativeDistances(coords) {
  const cum = [0];
  for (let i = 1; i < coords.length; i++) {
    const [lat1, lng1] = coords[i - 1];
    const [lat2, lng2] = coords[i];
    cum.push(cum[i - 1] + haversineKm(lat1, lng1, lat2, lng2));
  }
  return cum;
}

/**
 * Find the closest waypoint index along the road polyline for a given lat/lng.
 */
function findNearestRouteIndex(lat, lng, coords) {
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < coords.length; i++) {
    const d = haversineKm(lat, lng, coords[i][0], coords[i][1]);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return { index: bestIdx, offRouteKm: Number(bestDist.toFixed(2)) };
}

/**
 * Compute road distance between two indices considering travel direction.
 * Direction: "forward" (0 -> N-1) or "backward" (N-1 -> 0).
 * If target is behind the bus, includes turnaround at the terminal stop.
 */
function computeDirectedDistanceKm(busIdx, targetIdx, direction, cumDist) {
  const total = cumDist[cumDist.length - 1];
  const busDist = cumDist[busIdx];
  const targetDist = cumDist[targetIdx];

  if (direction === "forward") {
    if (targetIdx >= busIdx) {
      return { km: targetDist - busDist, viaTurnaround: false };
    }
    // Go to end terminal (Swargate), then back to target
    return { km: total - busDist + (total - targetDist), viaTurnaround: true };
  } else {
    if (targetIdx <= busIdx) {
      return { km: busDist - targetDist, viaTurnaround: false };
    }
    // Go to start terminal (Ambedkar Chowk), then forward to target
    return { km: busDist + targetDist, viaTurnaround: true };
  }
}

/**
 * Build full ETA summary for every stop along the route.
 */
function buildStopEtas(busIdx, direction, stops, cumDist, speedKmh = DEFAULT_CITY_SPEED_KMH) {
  return stops.map((stop) => {
    const targetIdx = stop.routeIndex;
    const { km, viaTurnaround } = computeDirectedDistanceKm(busIdx, targetIdx, direction, cumDist);
    const roundedKm = Number(Math.max(0, km).toFixed(2));
    const minutes = Math.max(0, Math.round((roundedKm / speedKmh) * 60));

    let status = "upcoming";
    if (Math.abs(busIdx - targetIdx) <= 3 || roundedKm <= 0.12) {
      status = "arrived";
    } else if (
      (direction === "forward" && targetIdx < busIdx) ||
      (direction === "backward" && targetIdx > busIdx)
    ) {
      status = "passed";
    }

    return {
      id: stop.id,
      name: stop.name,
      subtitle: stop.subtitle,
      lat: stop.lat,
      lng: stop.lng,
      order: stop.order,
      routeIndex: targetIdx,
      distanceKm: roundedKm,
      etaMin: status === "arrived" ? 0 : Math.max(1, minutes),
      status,
      viaTurnaround
    };
  });
}

/**
 * Compute live status label based on road progress and direction.
 */
function describeBusStatus(busIdx, direction, stopEtas, stops) {
  const arrived = stopEtas.find((s) => s.status === "arrived");
  const destinationStop =
    direction === "forward" ? stops[stops.length - 1] : stops[0];

  if (arrived) {
    return {
      headline: `At ${arrived.name}`,
      detail: `Heading toward ${destinationStop.name}`,
      destination: destinationStop.name
    };
  }

  // Next stop directly ahead (not via turnaround)
  const upcomingAhead = stopEtas
    .filter((s) => s.status === "upcoming" && !s.viaTurnaround)
    .sort((a, b) => a.distanceKm - b.distanceKm);

  const nextStop = upcomingAhead[0] || stopEtas.sort((a, b) => a.distanceKm - b.distanceKm)[0];
  return {
    headline: `On the way to ${nextStop.name}`,
    detail: `~${nextStop.etaMin} min away (${nextStop.distanceKm} km by road)`,
    destination: destinationStop.name
  };
}

/**
 * Compute bearing angle in degrees between two coordinates (for bus icon rotation).
 */
function computeBearing(lat1, lng1, lat2, lng2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const toDeg = (r) => (r * 180) / Math.PI;
  const dLng = toRad(lng2 - lng1);
  const y = Math.sin(dLng) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

module.exports = {
  DEFAULT_CITY_SPEED_KMH,
  buildCumulativeDistances,
  findNearestRouteIndex,
  computeDirectedDistanceKm,
  buildStopEtas,
  describeBusStatus,
  computeBearing
};
