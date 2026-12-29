// Fictional game operations; game units and rules, not flight-training guidance.
export const SITES = {
  base: { label: 'PAD 01 · BASE', x: 0, z: 0, y: 18.06, radius: 17, type: 'base' },
  depot: { label: 'COASTAL DEPOT', x: 1670, z: -560, y: 48, radius: 24, type: 'land' },
  clinic: { label: 'FIELD CLINIC', x: -1680, z: -1050, y: 80, radius: 24, type: 'land' },
  ridge: { label: 'RIDGE OUTPOST', x: -3600, z: -2900, y: 385, radius: 24, type: 'land' },
  platform: { label: 'OFFSHORE PLATFORM', x: 2200, z: 2400, y: 19, radius: 22, type: 'ocean' },
  island: { label: 'ISLAND STATION', x: -2800, z: 2580, y: 11, radius: 25, type: 'island' },
  ship: { label: 'RESEARCH VESSEL', x: 700, z: 3450, y: 10, radius: 22, type: 'ship' },
} as const;
export type SiteId = keyof typeof SITES;
export type MissionId = 'supply' | 'medevac' | 'offshore' | 'mountain' | 'night' | 'ship' | 'hover' | 'free';
export type Leg = {site: SiteId; action: string; done: string; hold: number};
export interface MissionDef { id: MissionId; code: string; tag: string; title: string; desc: string; legs: Leg[]; reward: number; unlock: number; night?: boolean; }
const leg=(site:SiteId,action:string,done:string,hold=5):Leg=>({site,action,done,hold});
export const MISSIONS: MissionDef[] = [
 {id:'supply',code:'01',tag:'CARGO',title:'COASTAL SUPPLY',desc:'Deliver relief crates to the coastal depot, then return to base.',legs:[leg('depot','Unload relief crates','SUPPLIES DELIVERED'),leg('base','Park at base','CREW HOME')],reward:450,unlock:0},
 {id:'medevac',code:'02',tag:'RESCUE',title:'FIELD MEDEVAC',desc:'Collect a patient at the field clinic and return to base.',legs:[leg('clinic','Board patient and medic','PATIENT ON BOARD',7),leg('base','Transfer patient to medical crew','PATIENT TRANSFERRED',7)],reward:650,unlock:0},
 {id:'offshore',code:'03',tag:'CREW TRANSFER',title:'OFFSHORE SHIFT',desc:'Take replacement crew to a platform at sea, collect returning crew, then head home.',legs:[leg('platform','Exchange platform crew','CREW EXCHANGED',8),leg('base','Disembark returning crew','CREW HOME')],reward:800,unlock:1},
 {id:'mountain',code:'04',tag:'RESCUE',title:'RIDGE EVACUATION',desc:'Reach a high mountain outpost, collect stranded hikers and deliver them to the clinic.',legs:[leg('ridge','Board stranded hikers','HIKERS ON BOARD',8),leg('clinic','Transfer hikers to medical staff','HIKERS SAFE',7)],reward:1000,unlock:1},
 {id:'night',code:'05',tag:'NIGHT FLIGHT',title:'ISLAND LIFELINE',desc:'Fly over water at night to deliver emergency supplies to the island station, then return.',legs:[leg('island','Unload emergency supplies','ISLAND RESUPPLIED',7),leg('base','Park at base','CREW HOME')],reward:1100,unlock:2,night:true},
 {id:'ship',code:'06',tag:'DECK LANDING',title:'VESSEL RECOVERY',desc:'Land on a moving research vessel, collect its injured crew member and return to the clinic.',legs:[leg('ship','Board injured crew member','PATIENT ON BOARD',8),leg('clinic','Transfer patient','PATIENT SAFE',7)],reward:1250,unlock:2},
 {id:'hover',code:'P1',tag:'PRACTICE',title:'HOVER PRACTICE',desc:'Hold over Pad 01 for 15 seconds and touch down gently.',legs:[],reward:0,unlock:0},
 {id:'free',code:'P2',tag:'SANDBOX',title:'FREE FLIGHT',desc:'Explore the coast and practice landings.',legs:[],reward:0,unlock:0},
];
export function sitePosition(id: SiteId, seconds: number) {
  const s=SITES[id]; return {x:s.x+(id==='ship'?150*Math.sin(seconds/100):0),z:s.z+(id==='ship'?90*Math.sin(seconds/135):0),y:s.y};
}
export function qualifiesLanding(s: {onGround:boolean;groundSpeed:number;gearPos:number;nacelleAngle:number;distance:number;radius:number}):boolean {
  return s.onGround && s.groundSpeed <= 8 && s.gearPos >= .9 && s.nacelleAngle >= 75 && s.distance <= s.radius;
}
export function advanceDwell(previous:number, dt:number, valid:boolean, required:number) { return valid ? Math.min(required, previous + dt) : 0; }
export function fuelAfter(fuel:number,power:number,dt:number) { return Math.max(0, fuel - (0.012 + Math.max(0,Math.min(1,power))*0.085)*dt); }
export interface Career {credits:number;condition:number;completed:MissionId[];sorties:number;}
export const EMPTY_CAREER: Career={credits:0,condition:100,completed:[],sorties:0};
export function canFly(id:MissionId,c:Career) { return (MISSIONS.find(m=>m.id===id)?.unlock ?? Infinity)<=c.completed.length; }
export function rewardCareer(c:Career,id:MissionId,success:boolean,seconds:number,sink:number):Career {
  const m=MISSIONS.find(m=>m.id===id);
  const completed=success && m?.legs.length && !c.completed.includes(id) ? [...c.completed,id] : [...c.completed];
  const wear=Math.max(1,Math.min(9,seconds/180+Math.max(0,sink)/400))+(success?0:8);
  return {credits:c.credits+(success?(m?.reward??0):0),condition:Math.max(45,c.condition-wear),completed,sorties:c.sorties+1};
}
export function repairCost(c:Career) { return Math.ceil((100-c.condition)*12); }
export function repairCareer(c:Career):Career { const price=repairCost(c);return c.credits>=price?{...c,credits:c.credits-price,condition:100}:c; }
export function simFrameSeconds(milliseconds:number) { return Math.min(.25,Math.max(0,milliseconds/1000)); }
export function assistThrottle(trim:number,target:number,actual:number,verticalSpeed:number) {
  return Math.max(.25,Math.min(.98,trim+(target-actual)*.012-verticalSpeed*.06));
}
