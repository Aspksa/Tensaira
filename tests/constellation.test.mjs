import {test} from 'node:test';
import assert from 'node:assert/strict';
import {clusterNodes,skyPoint,starPoint,mapTier,cameraFrame,cloudChoreography,nebulaShape} from '../src/constellation.ts';

test('large constellations keep counts and priority records without adding fake stars',()=>{
 const rows=Array.from({length:5000},(_,i)=>({id:i+1}));
 const focus=new Set([4999,5000]);
 for(const [expanded,cap] of [[false,14],[true,30]]){
  const {chosen,remaining}=clusterNodes(rows,focus,expanded);
  assert.equal(chosen.length,cap);
  assert.equal(remaining.length,5000-cap);
  assert.deepEqual(chosen.slice(0,2).map(row=>row.id),[4999,5000]);
  assert.equal(new Set([...chosen,...remaining].map(row=>row.id)).size,5000);
 }
});
test('all twelve clusters have distinct centers and deterministic star placement',()=>{
 const centers=new Set(Array.from({length:12},(_,i)=>[skyPoint(i).x,skyPoint(i).y].join(',')));
 assert.equal(centers.size,12);
 assert.deepEqual(starPoint(9,4,true),starPoint(9,4,true));
 assert.notDeepEqual(starPoint(9,4,true),starPoint(9,5,true));
});

test('three zoom levels and parallax keep background motion slower than the atlas',()=>{
 assert.deepEqual([1,1.34,1.72].map(mapTier),['overview','stars','names']);
 const {scene,far,near}=cameraFrame(1.7,175,-45,10,20);
 assert.ok(Math.abs(far.x)<Math.abs(near.x)&&Math.abs(near.x)<Math.abs(scene.x));
 assert.ok(far.zoom<near.zoom&&near.zoom<scene.zoom);
});
test('overview keeps selected and pinned records but does not draw ordinary or demo stars',()=>{
 const rows=Array.from({length:18},(_,i)=>({id:i+1,pinned:[5,6,8].includes(i+1),demo:i===5}));
 assert.deepEqual(clusterNodes(rows,new Set([13]),false,true).chosen.map(x=>x.id),[13,5,8]);
 assert.deepEqual(clusterNodes(rows,new Set(),false).chosen.slice(0,2).map(x=>x.id),[1,2]);
 assert.ok(clusterNodes(rows,new Set(),false).chosen.some(x=>x.id===8));
});
test('only observed destinations appear and short replies do not overtake the outgoing beam',()=>{
 const offline=cloudChoreography(100,0,undefined,undefined,120);
 assert.equal(offline.toModel,undefined);
 assert.equal(offline.fromModel,undefined);
 assert.ok(offline.toDisk>offline.scanEnds);
 const cloud=cloudChoreography(100,4,125,155,165);
 assert.ok(cloud.startBranch(0)>100);
 assert.ok(cloud.startBranch(3)<cloud.scanEnds);
 assert.ok(cloud.scanEnds<cloud.toModel&&cloud.toModel<cloud.fromModel&&cloud.fromModel<cloud.toChat&&cloud.toChat<cloud.toDisk);
 assert.notDeepEqual(nebulaShape(0,90),nebulaShape(2,90));
});
