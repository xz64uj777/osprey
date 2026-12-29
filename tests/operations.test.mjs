import test from 'node:test';
import assert from 'node:assert/strict';
import { MISSIONS, SITES, sitePosition, qualifiesLanding, advanceDwell, fuelAfter, rewardCareer, repairCareer, canFly, simFrameSeconds, assistThrottle } from '../src/operations.ts';
test('all playable operations have real landing destinations, not gates', () => {
  assert.equal(MISSIONS.filter(m => m.legs.length).length, 6);
  for (const m of MISSIONS) for (const leg of m.legs) assert.ok(SITES[leg.site]);
  assert.ok(!MISSIONS.some(m => /gate/i.test(m.title + m.desc)));
});
test('landing requires ground contact at the correct pad, slow speed, gear and VTOL', () => {
  const base={onGround:true, groundSpeed:2, gearPos:1, nacelleAngle:90, distance:5, radius:18};
  assert.ok(qualifiesLanding(base)); 
  for (const bad of [{onGround:false},{distance:19},{groundSpeed:15},{gearPos:0},{nacelleAngle:0}]) assert.ok(!qualifiesLanding({...base,...bad}));
});
test('ground handling requires continuous dwell and resets when moving away', () => {
  assert.equal(advanceDwell(2,1,true,3),3);
  assert.equal(advanceDwell(2,1,false,3),0);
});
test('ship moves and static destinations do not', () => {
  assert.notDeepEqual(sitePosition('ship', 0), sitePosition('ship', 20));
  assert.deepEqual(sitePosition('clinic', 0), sitePosition('clinic', 20));
});
test('fuel is consumed in powered flight and cannot become negative', () => {
  assert.ok(fuelAfter(100, 1, 60) < fuelAfter(100, 0.2, 60));
  assert.equal(fuelAfter(0.001, 1, 60), 0);
});
test('career rewards unlock later locations and paid repairs restore condition', () => {
  const initial={credits:0,condition:100,completed:[],sorties:0};
  assert.ok(!canFly('offshore',initial));
  const earned=rewardCareer(initial,'supply',true,120,100);
  assert.ok(canFly('offshore',earned)); assert.ok(earned.credits>0); assert.ok(earned.condition<100);
  const repaired=repairCareer(earned); assert.equal(repaired.condition,100);assert.ok(repaired.credits<earned.credits);
});
test('frame time is preserved at 10 FPS, capped only on long interruptions',()=>{
  assert.equal(simFrameSeconds(100),0.1);assert.equal(simFrameSeconds(5000),0.25);
});
test('altitude assistance increases power below target and reduces power above',()=>{
  assert.ok(assistThrottle(0.75,20,10,0)>0.75);assert.ok(assistThrottle(0.75,20,30,0)<0.75);
});
