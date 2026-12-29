import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({stdin:{contents:"export * from './src/world.ts'; export * from './src/physics.ts'; export * from './src/operations.ts'; export {Vector3} from 'three';",resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,platform:'node',format:'esm'});
const {SITES,sitePosition,groundInfo,createState,stepPhysics,GEAR_HEIGHT,Vector3}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
test('every contract landing site has solid, flat collision at its rendered deck elevation',()=>{
  for (const id of Object.keys(SITES)) {
    const p=sitePosition(id,32), g=groundInfo(p.x,p.z,32);
    assert.equal(g.height,p.y,id); assert.equal(g.slope,0,id); assert.ok(g.onPad,id);
  }
});
test('each operational destination supports a gentle physical touchdown',()=>{
  for (const id of Object.keys(SITES)){
    const p=sitePosition(id,10),s=createState(new Vector3(p.x,p.y+GEAR_HEIGHT+.1,p.z),0,0,90,.1);
    s.onGround=false;s.gearPos=1;s.vel.y=-.4;s.flightTime=10;
    for(let i=0;i<90&&!s.onGround&&!s.crashed;i++){
      const g=groundInfo(s.pos.x,s.pos.z,s.flightTime);
      stepPhysics(s,{throttle:.1,nacelleTarget:90,pitch:0,roll:0,yaw:0,gearDown:true},1/90,{groundHeight:g.height,slope:g.slope,onPad:g.onPad,wind:new Vector3()});
    }
    assert.ok(s.onGround,id+' did not land');assert.ok(!s.crashed,id+' crashed');
  }
});
test('moving vessel collision moves with the deck, water remains water',()=>{
  const p=sitePosition('ship',0),q=sitePosition('ship',100);
  assert.ok(groundInfo(q.x,q.z,100).onPad);
  assert.ok(!groundInfo(p.x,p.z,100).onPad);
  assert.ok(groundInfo(p.x,p.z,100).height<0);
});
