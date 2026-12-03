import {test} from 'node:test';
import assert from 'node:assert/strict';
import {clusterNodes,skyPoint,starPoint} from '../src/constellation.ts';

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
