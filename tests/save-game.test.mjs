import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FLIGHT_KEY,AUTOSAVE_SECONDS,readCheckpoint,writeCheckpoint,launchAction} from '../src/save-game.ts';

const steps={hover:2,supply:2,free:1};
function storage(initial={}) {
  const values=new Map(Object.entries(initial));
  return {getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),snapshot:()=>Object.fromEntries(values)};
}
const checkpoint=()=>({version:1,id:'supply',fuel:67,controls:{throttle:.78,nacelleTarget:90,gearDown:true},runtime:{id:'supply',step:1,condTimer:3.2,done:false},state:{flightTime:37,pos:[3,45,9],quat:[0,0,0,1],vel:[4,0,-5],omega:[0,0,0],crashed:false},holdAltitude:45,camMode:2,lastTouchdown:{time:22,sinkRate:40}});
test('page reload retains mission phase, position, fuel, controls and optional view/assist',()=>{
  const old=storage(),f=checkpoint();assert.ok(writeCheckpoint(old,f));
  assert.deepEqual(readCheckpoint(storage(old.snapshot()),steps),f);
});
test('older version-one saves still load without newly saved fields',()=>{
  const f=checkpoint();delete f.holdAltitude;delete f.camMode;delete f.lastTouchdown;
  assert.deepEqual(readCheckpoint(storage({[FLIGHT_KEY]:JSON.stringify(f)}),steps),f);
});
test('bad, completed and crashed flight saves are not offered for resume',()=>{
  for(const change of [f=>f.runtime.step=2,f=>f.state.crashed=true,f=>f.runtime.done=true,f=>f.state.quat=[0,0,0,0],f=>f.id='unknown']) {
    const f=checkpoint();change(f);assert.equal(readCheckpoint(storage({[FLIGHT_KEY]:JSON.stringify(f)}),steps),null);
  }
  assert.equal(readCheckpoint(storage({[FLIGHT_KEY]:'bad JSON'}),steps),null);
});
test('saved flight is the default; only an explicit new start replaces it',()=>{
  assert.equal(launchAction(true,false),'continue');assert.equal(launchAction(true,true),'new');assert.equal(launchAction(false,false),'new');
});
test('autosaves are frequent, startup/exit save hooks are wired, restores do not overwrite first',()=>{
  assert.ok(AUTOSAVE_SECONDS<=5);
  const source=readFileSync(new URL('../src/main.ts',import.meta.url),'utf8');
  assert.match(source,/window\.addEventListener\('pagehide',\s*\(\)\s*=>\s*\{\s*saveFlight\(\);/);
  assert.match(source,/function startMission\(id: MissionId, checkpoint = true\)/);
  assert.match(source,/if \(checkpoint\) saveFlight\(\);/);
  assert.match(source,/startMission\(f\.id, false\)/);
  assert.match(source,/launchAction\(!!saved, newRequested\)/);
  assert.doesNotMatch(source,/clearFlight\(\);startMission\(selectedMission\)/);
});
test('failed storage writes report failure rather than pretending to save',()=>{
  assert.equal(writeCheckpoint({setItem(){throw new Error('disabled');}},checkpoint()),false);
});
