import * as assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { estimate, haversineKm } from './geo';

describe('ambulance distance and ETA', () => {
  // Chennai Central to T. Nagar: about 6.5 km in a straight line.
  const central = { lat: 13.0827, lng: 80.2707 };
  const tNagar = { lat: 13.0418, lng: 80.2341 };

  test('straight-line distance is right to within a few hundred metres', () => {
    const km = haversineKm(central, tNagar);
    assert.ok(km > 5.9 && km < 6.4, `got ${km}`);
  });

  test('a parked or slow ambulance uses the city speed (30 km/h) on road distance', () => {
    const e = estimate(central, tNagar, 0);
    assert.ok(e.distanceKm > 7.9 && e.distanceKm < 8.7, `got ${e.distanceKm}`);
    assert.equal(e.etaMinutes, Math.round((e.distanceKm / 30) * 60));
  });

  test('a moving ambulance uses its speed, kept between 20 and 70 km/h', () => {
    assert.ok(estimate(central, tNagar, 60).etaMinutes < estimate(central, tNagar, 0).etaMinutes);
    assert.equal(estimate(central, tNagar, 200).etaMinutes, estimate(central, tNagar, 70).etaMinutes);
  });

  test('at the door the ETA is at least a minute', () => {
    assert.equal(estimate(central, central, 0).etaMinutes, 1);
  });
});
