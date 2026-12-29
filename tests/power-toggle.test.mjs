import test from 'node:test';
import assert from 'node:assert/strict';
import { toggleDirection, stepThrottle, normalizeSensitivity, sensitivityGain } from '../src/power-toggle.ts';

test('rocker is neutral in center and uses the upper/lower direction', () => {
  assert.equal(toggleDirection(0.1), 1);
  assert.equal(toggleDirection(0.5), 0);
  assert.equal(toggleDirection(0.9), -1);
});
test('releasing the rocker preserves the last selected engine power', () => {
  const power = stepThrottle(0.5, 1, 0.5);
  assert.ok(power > 0.5);
  assert.equal(stepThrottle(power, 0, 10), power);
  assert.ok(stepThrottle(power, -1, 0.25) < power);
});
test('self-centering throttle cannot exceed engine command limits', () => {
  assert.equal(stepThrottle(0.99, 1, 1), 1);
  assert.equal(stepThrottle(0.01, -1, 1), 0);
});

test('sensitivity is continuous, bounded and compatible with old settings', () => {
  assert.equal(normalizeSensitivity('low', 73, 147), 73);
  assert.equal(normalizeSensitivity('high', 73, 147), 147);
  assert.equal(normalizeSensitivity('standard'), 100);
  assert.equal(normalizeSensitivity(250), 200);
  assert.equal(normalizeSensitivity(20), 50);
  assert.equal(sensitivityGain(135), 1.35);
});
