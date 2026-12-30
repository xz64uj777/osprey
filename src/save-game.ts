/** Browser-local game checkpoint. Keeps existing version-1 saves compatible. */
export const FLIGHT_KEY = 'osprey-flight-v1';
export const AUTOSAVE_SECONDS = 5;
type SaveStorage = Pick<Storage,'getItem'|'setItem'>;
const record = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object';
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export function readCheckpoint(storage: Pick<Storage,'getItem'>, missionSteps: Record<string, number>): any {
  try {
    const f=JSON.parse(storage.getItem(FLIGHT_KEY)||'null');
    if(!record(f)||f.version!==1||typeof f.id!=='string'||!Object.hasOwn(missionSteps,f.id)||!finite(f.fuel)||!record(f.state)||!record(f.runtime)||!record(f.controls))return null;
    if(f.state.crashed||f.runtime.done||f.runtime.id!==f.id||!finite(f.state.flightTime)||f.state.flightTime<0||
      !Number.isInteger(f.runtime.step)||f.runtime.step<0||f.runtime.step>=missionSteps[f.id]||
      !finite(f.controls.throttle)||!finite(f.controls.nacelleTarget)||typeof f.controls.gearDown!=='boolean')return null;
    if(!['pos','quat','vel','omega'].every(k=>Array.isArray(f.state[k])&&f.state[k].length===(k==='quat'?4:3)&&f.state[k].every(finite)))return null;
    if(Math.hypot(...f.state.quat)<1e-8)return null;
    return f;
  }catch{return null;}
}
export function writeCheckpoint(storage: Pick<Storage,'setItem'>, checkpoint: object): boolean {
  try {storage.setItem(FLIGHT_KEY,JSON.stringify(checkpoint));return true;}catch{return false;}
}
export function launchAction(hasCheckpoint:boolean, newRequested:boolean):'continue'|'new' {
  return hasCheckpoint&&!newRequested?'continue':'new';
}
