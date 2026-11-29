import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WorldState } from '../saves/worldstate.js';

const makeWorld = () => new WorldState({name:'Event Test World',startDate:'2027-01-01T06:00:00Z',seed:42});
test('schedule and execute at exact time', () => {
  const w = makeWorld(); let actual = -1;
  w.events.registerHandler('feed', {execute: () => {actual = w.getTime();}});
  w.events.schedule({type:'feed',kind:'scheduled',dueAt:60});
  const result = w.events.processUntil(120);
  assert.equal(actual,60); assert.equal(result.reachedTime,120); assert.equal(result.processed[0]?.outcome,'completed');
});
test('chronological, priority and insertion order', () => {
  const w = makeWorld(); const order: string[] = [];
  w.events.registerHandler('task',{execute:e => {order.push(String(e.payload));}});
  for (const [dueAt,priority,payload] of [[20,4,'later'],[10,1,'low'],[10,3,'high1'],[10,3,'high2']] as const) w.events.schedule({type:'task',kind:'scheduled',dueAt,priority,payload});
  w.events.processUntil(20); assert.deepEqual(order,['high1','high2','low','later']);
});
test('recurring events preserve cadence', () => {
  const w = makeWorld(); const times: number[] = [];
  w.events.registerHandler('feed',{execute:()=>{times.push(w.getTime());}});
  w.events.schedule({type:'feed',kind:'recurring',dueAt:10,repeatEvery:10});
  w.events.processUntil(35); assert.deepEqual(times,[10,20,30]); assert.equal(w.events.getPending()[0]?.dueAt,40);
});
test('cancellation records history',()=>{
  const w=makeWorld(); const e=w.events.schedule({type:'task',kind:'scheduled',dueAt:10});
  assert.equal(w.events.cancel(e.id),true); assert.equal(w.events.cancel(e.id),false); assert.equal(w.events.getHistory()[0]?.outcome,'cancelled');
});
test('zero probability skips execution',()=>{
  const w=makeWorld(); w.events.registerHandler('task',{execute:()=>{assert.fail('Should not execute');}});
  w.events.schedule({type:'task',kind:'probabilistic',dueAt:10,probability:0});
  assert.equal(w.events.processUntil(10).processed[0]?.outcome,'skipped');
});
test('conditional trigger skips when condition is false',()=>{
  const w=makeWorld(); w.events.registerHandler('task',{condition:()=>false,execute:()=>{assert.fail('Should not execute');}});
  w.events.schedule({type:'task',kind:'conditional',dueAt:10}); assert.equal(w.events.processUntil(10).processed[0]?.outcome,'skipped');
});
test('conditional trigger executes when condition is true',()=>{
  const w=makeWorld(); let ran=false; w.events.registerHandler('task',{condition:()=>true,execute:()=>{ran=true;}});
  w.events.schedule({type:'task',kind:'conditional',dueAt:10}); w.events.processUntil(10); assert.equal(ran,true);
});
test('urgent player event interrupts and remains pending',()=>{
  const w=makeWorld(); let ran=false; w.events.registerHandler('task',{execute:()=>{ran=true;}});
  const e=w.events.schedule({type:'task',kind:'scheduled',dueAt:10,priority:3,requiresPlayer:true});
  const r=w.events.processUntil(100,{interruptForPlayer:true}); assert.equal(r.reachedTime,10); assert.equal(r.interruptedBy?.id,e.id); assert.equal(ran,false);
  w.events.processUntil(100); assert.equal(ran,true);
});
test('reject invalid and past times',()=>{
  const w=makeWorld(); w.setTime(10);
  assert.throws(()=>w.events.schedule({type:'task',kind:'scheduled',dueAt:5}));
  assert.throws(()=>w.events.schedule({type:'task',kind:'scheduled',dueAt:10.5}));
  assert.throws(()=>w.events.processUntil(5));
});
test('reject invalid recurrence and probability',()=>{
  const w=makeWorld(); assert.throws(()=>w.events.schedule({type:'task',kind:'recurring',dueAt:10,repeatEvery:0}));
  assert.throws(()=>w.events.schedule({type:'task',kind:'probabilistic',dueAt:10,probability:2}));
});
test('missing handler retains pending event',()=>{
  const w=makeWorld(); w.events.schedule({type:'unknown',kind:'scheduled',dueAt:10});
  assert.throws(()=>w.events.processUntil(20),/No handler/); assert.equal(w.events.getPending().length,1);
});
test('failed handler halts time advancement',()=>{
  const w=makeWorld(); w.events.registerHandler('task',{execute:()=>{throw new Error('Failure');}});
  w.events.schedule({type:'task',kind:'scheduled',dueAt:10}); const r=w.events.processUntil(100);
  assert.equal(r.reachedTime,10); assert.equal(r.processed[0]?.outcome,'failed');
});
test('world snapshot preserves pending events, history and sequence',()=>{
  const w=makeWorld(); const e=w.events.schedule({type:'task',kind:'scheduled',dueAt:5}); w.events.cancel(e.id);
  w.events.schedule({type:'task',kind:'scheduled',dueAt:10});
  const restored=WorldState.fromSnapshot(JSON.parse(w.toJSON()));
  assert.deepEqual(restored.exportSnapshot(),w.exportSnapshot());
  restored.events.registerHandler('task',{execute:()=>{}}); restored.events.processUntil(10);
  assert.equal(restored.events.getHistory().length,2);
  assert.equal(restored.events.schedule({type:'task',kind:'scheduled',dueAt:20}).id,'event-3');
});
