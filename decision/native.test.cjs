'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {compare}=require('./native.cjs');
const {keys}=require('./domains.cjs');
let seed=314159;
function random(n){seed=(1664525*seed+1013904223)>>>0;return Math.floor(seed/4294967296*n)}
function earlier(a,b){for(let i=0;i<a.length;i++){if(a[i]!==b[i])return a[i]<b[i]}return false}
function oracle(p,mode){
 let best;
 const internal=mode!=='stock',external=mode==='combined';
 for(let a=0;a<=(internal?p.earlyCap:0);a++)
 for(let b=0;b<=(internal?p.lateCap:0);b++)
 for(let c=0;c<=(external?p.earlyBuy:0);c++)
 for(let d=0;d<=(external?p.lateBuy:0);d++){
  const cost=(a+b)*p.makeCost+(c+d)*p.buyCost;
  if(cost>p.budget||(a+b)*p.per>p.parts)continue;
  const net=p.stock+a+b+c+d-p.early-p.late;
  const score=[Math.max(0,p.early-p.stock-a-c),Math.max(0,-net),Math.max(0,p.reserve-Math.max(0,net)),cost,c+d,a+c];
  if(!best||earlier(score,best))best=score;
 }
 return best;
}
test('synthetic plans satisfy constraints and match exhaustive enumeration',()=>{
 for(let i=0;i<5000;i++){
  const p=Object.fromEntries(keys.map(k=>[k,random(6)]));
  p.per++;p.makeCost++;p.buyCost++;p.parts=random(20);p.budget=random(35);
  for(const v of compare(p)){
   const [a,b]=v.make,[c,d]=v.buy;
   assert(a>=0&&b>=0&&c>=0&&d>=0&&a<=p.earlyCap&&b<=p.lateCap&&c<=p.earlyBuy&&d<=p.lateBuy);
   assert(v.remainingParts>=0&&v.cost<=p.budget);
   assert.equal(v.earlyGap,Math.max(0,p.early-p.stock-a-c));
   assert.deepEqual([v.earlyGap,v.gap,v.reserveGap,v.cost,c+d,a+c],oracle(p,v.mode),JSON.stringify({p,v}));
  }
 }
});
