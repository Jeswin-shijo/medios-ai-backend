/** Straight-line distance in km between two points (haversine). */
export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Roads are longer than the straight line; this factor is a fair city average. */
export const ROAD_FACTOR = 1.35;
/** An ambulance's usual city speed when the phone has not reported a useful one. */
export const DEFAULT_KMH = 30;

/**
 * Road distance and minutes to a destination. A moving vehicle's own speed (above 10 km/h) is used, kept between
 * 20 and 70 km/h so one odd reading does not swing the estimate.
 */
export function estimate(from: { lat: number; lng: number }, to: { lat: number; lng: number }, speedKmh?: number | null) {
  const roadKm = haversineKm(from, to) * ROAD_FACTOR;
  const kmh = speedKmh && speedKmh > 10 ? Math.min(70, Math.max(20, speedKmh)) : DEFAULT_KMH;
  return { distanceKm: Math.round(roadKm * 10) / 10, etaMinutes: Math.max(1, Math.round((roadKm / kmh) * 60)) };
}

export const validLat = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= -90 && v <= 90;
export const validLng = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= -180 && v <= 180;
