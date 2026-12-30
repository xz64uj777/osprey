import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bindHeldButton } from '../src/held-button.ts';

function fixture() {
  const events = new Map(), classes = new Set(), captures = new Set(), changes = [];
  let enabled = true;
  const button = {
    classList: {add: c => classes.add(c), remove: c => classes.delete(c)},
    addEventListener: (type, fn) => events.set(type, fn),
    setPointerCapture: id => captures.add(id),
    hasPointerCapture: id => captures.has(id),
    releasePointerCapture: id => captures.delete(id),
  };
  const reset = bindHeldButton(button, () => enabled, value => changes.push(value));
  const fire = (type, pointerId=1, button=0) => events.get(type)?.({pointerId, button, preventDefault() {}});
  return {fire, reset, changes, classes, captures, disable: () => {enabled=false;}};
}
test('yaw is held from pointerdown until matching release, never toggled by click', () => {
  const f = fixture();
  f.fire('pointerdown'); assert.deepEqual(f.changes, [true]); assert.ok(f.classes.has('on'));
  f.fire('pointerup', 2); assert.deepEqual(f.changes, [true]);
  f.fire('pointerup'); f.fire('click'); assert.deepEqual(f.changes, [true,false]); assert.equal(f.classes.size,0);
});
test('cancel, lost capture, and pause reset release yaw; unrelated touches do not', () => {
  for (const ending of ['pointercancel','lostpointercapture','reset']) {
    const f=fixture(); f.fire('pointerdown'); f.fire('pointerdown',2); 
    if (ending==='reset') f.reset(); else f.fire(ending);
    assert.deepEqual(f.changes,[true,false]); assert.equal(f.captures.size,0);
    f.fire('pointerup'); assert.deepEqual(f.changes,[true,false]);
  }
});
test('yaw ignores presses outside flight and secondary mouse buttons', () => {
  const f=fixture(); f.fire('pointerdown',1,2); f.disable(); f.fire('pointerdown'); assert.deepEqual(f.changes,[]);
});
test('flight HUD contains no tilt calibration or bubble; Options retains calibration', () => {
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  const hud=html.split('id="hud"')[1].split('id="pauseOverlay"')[0];
  assert.doesNotMatch(hud,/id="(?:tiltZero|tiltPad|tiltDot|pauseZero)"/);
  assert.match(html.split('id="pauseOverlay"')[1],/id="pauseZero"/);
  assert.doesNotMatch(hud,/Tap the same bar again|aria-pressed="false" aria-label="Yaw/);
});
