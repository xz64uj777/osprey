import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({stdin:{contents:"export * from './src/physics.ts'; export * from './src/operations.ts'; export {Vector3,Euler} from 'three';",resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,platform:'node',format:'esm'});
const {createState,stepPhysics,hoverTrimPower,GEAR_HEIGHT,G,Vector3,Euler,assistThrottle}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const dt=1/90;
const env={groundHeight:18.06,slope:0,wind:new Vector3(),onPad:true};
const start=(agl=100,speed=0,nacelle=90,power=hoverTrimPower(agl))=>createState(new Vector3(0,env.groundHeight+GEAR_HEIGHT+agl,0),0,speed,nacelle,power);
const controls=(s,overrides={})=>({throttle:s.throttle,nacelleTarget:s.nacelleAngle,pitch:0,roll:0,yaw:0,gearDown:true,...overrides});
function run(s,seconds,c,e=env){
  for(let i=0;i<Math.round(seconds/dt)&&!s.crashed;i++)stepPhysics(s,typeof c==='function'?c(s):c,dt,e);
  assert.ok(Number.isFinite(s.pos.length()+s.vel.length()+s.quat.length()));
  return s;
}
test('hover trim is stable, more power climbs, less power descends',()=>{
  const hover=start();run(hover,8,controls(hover));assert.ok(Math.abs(hover.agl-100)<3);assert.ok(!hover.crashed);
  const up=start(),down=start();run(up,5,controls(up,{throttle:.85}));run(down,5,controls(down,{throttle:.64}));
  assert.ok(up.vel.y>0);assert.ok(down.vel.y<0);
});
test('flight controls move and turn in the requested directions',()=>{
  const pitch=start(),roll=start(),yaw=start();
  run(pitch,5,controls(pitch,{pitch:.4}));run(roll,5,controls(roll,{roll:.4}));run(yaw,3,controls(yaw,{yaw:.5}));
  assert.ok(pitch.vel.z<0);assert.ok(roll.vel.x>0);assert.ok(yaw.heading>10&&yaw.heading<180);
  assert.ok(!pitch.crashed&&!roll.crashed&&!yaw.crashed);
});
test('VTOL departure and staged airplane conversion remain flyable',()=>{
  const takeoff=start(0,0,90,.1);takeoff.onGround=true;run(takeoff,6,controls(takeoff,{throttle:.9}));assert.ok(!takeoff.onGround&&!takeoff.crashed);assert.ok(takeoff.agl>10);
  const s=start(300,0,90,.82);
  run(s,8,controls(s,{pitch:.35,nacelleTarget:60,throttle:.95}));assert.equal(s.nacelleAngle,60);
  run(s,12,controls(s,{nacelleTarget:30,throttle:1}));assert.equal(s.nacelleAngle,30);
  run(s,20,controls(s,{nacelleTarget:0,throttle:.95,gearDown:false}));assert.equal(s.nacelleAngle,0);
  assert.ok(s.kias>100&&!s.crashed&&s.agl>200);assert.ok(Math.abs(s.vel.y)<3);
});
test('hover altitude assist settles within a meter over 30 seconds',()=>{
  const s=start(50);const target=s.pos.y;
  run(s,30,s=>controls(s,{throttle:assistThrottle(hoverTrimPower(s.agl),target,s.pos.y,s.vel.y)}));
  assert.ok(Math.abs(s.pos.y-target)<1);assert.ok(Math.abs(s.vel.y)<.2);
});
test('descending into shallow or deep water cannot create a parked aircraft',()=>{
  for(const depth of [-.1,-25]){
    const s=start(.3,0,90,.3);s.pos.y=2;s.vel.y=-.5;
    run(s,1,controls(s),{groundHeight:depth,slope:0,wind:new Vector3(),onPad:false});
    assert.ok(s.crashed&&/sea/i.test(s.crashReason), 'water depth '+depth+' was treated as dry ground');
  }
});
test('touchdown ground speed excludes wind and vertical sink',()=>{
  const s=start(.2,0,90,.1);s.vel.y=-.4;
  run(s,1,controls(s),{...env,wind:new Vector3(9,0,0)});
  assert.ok(s.onGround&&!s.crashed&&s.touchdown);assert.ok(s.touchdown.groundSpeed<1,'stationary landing was reported as moving');
});
test('G readout matches the world vertical acceleration in pitched flight',()=>{
  const s=start(300,60,30,.8);s.quat.setFromEuler(new Euler(.20,0,0));
  const vy=s.vel.y;stepPhysics(s,controls(s),dt,env);
  const expected=1+(s.vel.y-vy)/dt/G;assert.ok(Math.abs(s.gLoad-expected)<1e-6, 'readout '+s.gLoad+' expected '+expected);
});
