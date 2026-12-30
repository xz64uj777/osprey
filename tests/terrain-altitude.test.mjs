import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
const bundle=await build({stdin:{contents:"export * from './src/world.ts';export * from './src/physics.ts';export * from './src/operations.ts';export {Vector3,PlaneGeometry,Mesh,MeshBasicMaterial,Raycaster} from 'three';",resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,platform:'node',format:'esm'});
const {TERRAIN_SIZE,TERRAIN_CENTER_Z,TERRAIN_SEGMENTS,terrainHeight,terrainSurface,groundInfo,SITES,sitePosition,createState,updateAltitude,GEAR_HEIGHT,Vector3,PlaneGeometry,Mesh,MeshBasicMaterial,Raycaster}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
test('ground collision and displayed mesh agree on both sides of terrain triangles',()=>{
  const g=new PlaneGeometry(TERRAIN_SIZE,TERRAIN_SIZE,TERRAIN_SEGMENTS,TERRAIN_SEGMENTS);
  g.rotateX(-Math.PI/2);
  const p=g.attributes.position;
  for(let i=0;i<p.count;i++){const x=p.getX(i),z=p.getZ(i)+TERRAIN_CENTER_Z;p.setZ(i,z);p.setY(i,terrainHeight(x,z));}
  g.computeBoundingSphere();
  const mesh=new Mesh(g,new MeshBasicMaterial());
  for(const [x,z] of [[1830,-721],[1825,-735],[-3500,-2719],[2473,-5789],[-5891,-7333],[333.8,824.7]]){
    const hits=new Raycaster(new Vector3(x,2000,z),new Vector3(0,-1,0)).intersectObject(mesh);
    assert.ok(hits.length,'terrain ray must intersect');
    assert.ok(Math.abs(terrainSurface(x,z).height-hits[0].point.y)<.001,'mesh/collision mismatch');
    assert.equal(groundInfo(x,z).height,terrainSurface(x,z).height);
  }
  mesh.geometry.dispose();mesh.material.dispose();
});
test('every deck remains above the underlying rendered terrain including its corners',()=>{
  for(const id of Object.keys(SITES)){
    const s=SITES[id],p=sitePosition(id,34),r=s.radius+4;
    for(const dx of [-r,0,r])for(const dz of [-r,0,r]){
      assert.ok(terrainSurface(p.x+dx,p.z+dz).height<=p.y+.001,id+' ground protrudes through deck');
      assert.equal(groundInfo(p.x+dx,p.z+dz,34).height,p.y);
    }
  }
});
test('AGL is zero on elevated pads and measures current terrain or sea surface',()=>{
  const s=createState(new Vector3(0,385+GEAR_HEIGHT,0),0,0,90,.1);
  updateAltitude(s,{groundHeight:385,onPad:true});assert.ok(s.agl<1e-8);assert.ok(s.mslFt>1200);
  s.pos.y+=15;updateAltitude(s,{groundHeight:385,onPad:true});assert.ok(Math.abs(s.agl-15)<1e-8);
  updateAltitude(s,{groundHeight:395,onPad:false});assert.ok(Math.abs(s.agl-5)<1e-8);
  s.pos.y=GEAR_HEIGHT+20;updateAltitude(s,{groundHeight:-100,onPad:false});assert.ok(Math.abs(s.agl-20)<1e-8);
});
test('primary HUD altitude is explicitly AGL; MSL remains secondary',()=>{
  const source=readFileSync(new URL('../src/main.ts',import.meta.url),'utf8');
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  assert.match(source,/altValue'\)\.textContent[^\n]*state\.agl/);
  assert.match(source,/altSub'\)\.textContent[^\n]*MSL[^\n]*state\.mslFt/);
  assert.match(html,/ALTITUDE AGL/);
});
