'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {resources}=require('./resources.cjs');
test('resource owner prevents overlapping reservations and rejects changed retries',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'resource-owner-')),a=resources(dir),b=resources(dir);
 a.register({id:'stock',unit:'台',capacity:150,kind:'reusable'});
 const x={id:'a',resource:'stock',unit:'台',amount:150,start:'2030-01-01T00:00:00Z',end:'2030-03-01T00:00:00Z',expires:'2030-01-01T00:00:00Z'};
 assert.equal(a.reserve(x).amount,150);assert.equal(a.reserve(x).id,'a');
 assert.throws(()=>b.reserve({...x,id:'b'}),e=>e.status===409);
 assert.throws(()=>a.reserve({...x,amount:1}),e=>e.status===409);
 a.transition('a','released');assert.equal(b.reserve({...x,id:'b'}).amount,150);
 a.close();b.close();
});
test('two independent processes cannot reserve more than the owner capacity',async()=>{
 const {spawn}=require('node:child_process');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'resource-race-')),owner=resources(dir);
 owner.register({id:'stock',unit:'台',capacity:150,kind:'reusable'});owner.close();
 const worker=`const {resources}=require(process.argv[1]);const r=resources(process.argv[2]);try{r.reserve({id:process.argv[3],resource:'stock',unit:'台',amount:150,start:'2030-01-01T00:00:00Z',end:'2030-03-01T00:00:00Z',expires:'2030-01-01T00:00:00Z'});process.stdout.write('ok')}catch(e){process.stdout.write(String(e.status))}finally{r.close()}`;
 const run=id=>new Promise((resolve,reject)=>{const p=spawn(process.execPath,['-e',worker,require.resolve('./resources.cjs'),dir,id]);let out='';p.stdout.on('data',s=>out+=s);p.on('error',reject);p.on('close',code=>code?reject(Error('worker failed')):resolve(out));});
 assert.deepEqual((await Promise.all([run('one'),run('two')])).sort(),['409','ok']);
});
test('used resources remain unavailable after their scheduled end until an evidenced return',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'resource-return-')),r=resources(dir);
 r.register({id:'shared',unit:'台',capacity:150,kind:'reusable'});
 const first={id:'first',resource:'shared',unit:'台',amount:150,start:'2030-01-01T00:00:00Z',end:'2030-03-01T00:00:00Z',expires:'2029-12-01T00:00:00Z'};
 const later={...first,id:'later',start:'2031-01-01T00:00:00Z',end:'2031-03-01T00:00:00Z',expires:'2030-12-01T00:00:00Z'};
 r.reserve(first);r.transition('first','used');
 assert.throws(()=>r.reserve(later),e=>e.status===409);
 assert.throws(()=>r.finishUsed('first','owner',''),e=>e.status===400);
 r.finishUsed('first','owner','已盘点归还');assert.equal(r.reserve(later).amount,150);
 assert.throws(()=>r.finishUsed('first','owner','重复归还'),e=>e.status===409);
 r.close();
});
test('consumables cannot be double reserved in different periods and consumption reduces inventory',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'resource-consume-')),r=resources(dir);
 r.register({id:'parts',unit:'件',capacity:150,kind:'consumable'});
 const first={id:'first',resource:'parts',unit:'件',amount:100,start:'2030-01-01T00:00:00Z',end:'2030-03-01T00:00:00Z',expires:'2029-12-01T00:00:00Z'};
 const later={...first,id:'later',amount:51,start:'2031-01-01T00:00:00Z',end:'2031-03-01T00:00:00Z',expires:'2030-12-01T00:00:00Z'};
 r.reserve(first);assert.throws(()=>r.reserve(later),e=>e.status===409);r.transition('first','used');
 assert.throws(()=>r.finishUsed('first','owner','归还','returned'),e=>e.status===409);
 r.finishUsed('first','owner','出库记录','consumed');assert.throws(()=>r.reserve(later),e=>e.status===409);
 assert.equal(r.reserve({...later,amount:50}).amount,50);r.close();
});
