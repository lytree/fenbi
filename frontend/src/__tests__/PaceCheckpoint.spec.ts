import {describe,it,expect} from 'vitest'
import {PaceCheckpointController,type PaceStored,type PaceCheckpointStore,type PaceDraftSnapshot} from '../features/learning/pace-checkpoint'
const initial={draftVersion:1,profileSnapshot:{schemaVersion:1 as const,name:'fixture',warningSec:10,sections:[{key:'A',name:'A',budgetSec:20},{key:'B',name:'B',budgetSec:20}]},questionMap:[{position:0,questionGid:'q1',sectionKey:'A'},{position:1,questionGid:'q1',sectionKey:'B'}],checkpoint:{itemTimes:{},navigationMs:0},reminders:{}}
class MemoryStore implements PaceCheckpointStore {
 row:PaceStored|null=null
 lose=false
 calls:{baseRev:number;value:string}[]=[]
 async read(){return this.row?JSON.parse(JSON.stringify(this.row)):null}
 async write(baseRev:number,value:PaceDraftSnapshot){
  const text=JSON.stringify(value);this.calls.push({baseRev,value:text})
  if(this.row&&JSON.stringify(this.row.value)===text)return this.row.rev
  if((this.row?.rev??0)!==baseRev)throw Object.assign(new Error('stale'),{status:409})
  this.row={rev:baseRev+1,value:JSON.parse(text)}
  if(this.lose){this.lose=false;throw new Error('response lost')}
  return this.row.rev
 }
}
describe('M4 same-origin checkpoint groundwork',()=>{
 it('one writer, second tab readonly, explicit takeover invalidates old writer',async()=>{
  let now=0;const store=new MemoryStore(),a=new PaceCheckpointController(store,'fixture','a',()=>now),b=new PaceCheckpointController(store,'fixture','b',()=>now)
  await a.open(initial);a.transition(0);now=600;await a.checkpoint(1)
  await b.open(initial);expect(b.status).toBe('readonly');expect(()=>b.transition(1)).toThrow()
  await b.open(initial,true);expect(b.status).toBe('ready')
  now=700;await expect(a.checkpoint(1)).rejects.toThrow('stale');expect(a.status).toBe('conflict')
  b.transition(1);now=2700;b.transition(0);now=3300;b.transition('navigation');now=4100;b.transition(null);now=14100
  const result=await b.finish(2);expect(result.activeMs).toBe(4000);expect(result.navigationMs).toBe(800);expect(result.itemTimes.map(x=>x.durationMs)).toEqual([1200,2000])
 })
 it('lost checkpoint response retries same base/body, does not count time twice',async()=>{
  let now=0;const store=new MemoryStore(),c=new PaceCheckpointController(store,'fixture','a',()=>now)
  await c.open(initial);c.transition(0);now=600;store.lose=true
  await expect(c.checkpoint(1)).rejects.toThrow('response lost');expect(c.status).toBe('unconfirmed')
  const fixed=store.calls[store.calls.length-1];now=1200;await c.checkpoint(1)
  expect(store.calls[store.calls.length-2]).toEqual(fixed)
  c.transition(null);const result=await c.finish(2)
  expect(result.activeMs).toBe(1200)
 })
 it('restores only confirmed checkpoint and refuses mismatched draft or question map',async()=>{
  const store=new MemoryStore();let now=0;const a=new PaceCheckpointController(store,'fixture','a',()=>now)
  await a.open(initial);a.transition(0);now=600;await a.checkpoint(1)
  const b=new PaceCheckpointController(store,'fixture','b',()=>42)
  await expect(b.open({...initial,draftVersion:0},true)).rejects.toThrow('版本')
  await expect(b.open({...initial,questionMap:[...initial.questionMap].reverse()},true)).rejects.toThrow('题序')
  await b.open({...initial,draftVersion:2},true);expect(b.current?.value.checkpoint.itemTimes[0]).toBe(600);expect(b.current?.value.draftVersion).toBe(2);expect(b.snapshot().activeMs).toBe(600);b.release();expect(b.status).toBe('readonly')
 })
 it('submission awaits an in-flight save then confirms the final frozen time',async()=>{
  let now=0;const store=new MemoryStore(),c=new PaceCheckpointController(store,'fixture','a',()=>now)
  await c.open(initial);c.transition(0);now=600
  const original=store.write.bind(store);let release!:()=>void;const latch=new Promise<void>(resolve=>release=resolve)
  store.write=async(base,value)=>{await latch;return original(base,value)}
  const first=c.checkpoint(1);now=1200;const finish=c.finish(2);release()
  await first;const result=await finish
  expect(result.activeMs).toBe(1200);expect(store.row?.value.checkpoint.itemTimes[0]).toBe(1200);expect(store.row?.value.draftVersion).toBe(2)
 })
})
