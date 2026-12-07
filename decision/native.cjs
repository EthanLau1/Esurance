'use strict';
// Exact for this two-period, one-resource model only. For a fixed quantity q,
// feasible internal counts form an integer interval. Cost is linear on it.
function plan(p,mode){
 const stockOnly=mode==='stock', external=mode==='combined';
 const m1=stockOnly?0:p.earlyCap,m2=stockOnly?0:p.lateCap;
 const b1=external?p.earlyBuy:0,b2=external?p.lateBuy:0;
 const limit=Math.floor(p.parts/p.per);
 const firstNeeded=Math.max(0,p.early-p.stock);
 function cheapest(q,first){
  const lo=Math.max(0,q-b1-b2,first-b1);
  const hi=Math.min(q,m1+m2,limit,q-Math.max(0,first-m1));
  if(lo>hi||q<first||first>m1+b1)return null;
  const made=p.makeCost<=p.buyCost?hi:lo,bought=q-made;
  const cost=made*p.makeCost+bought*p.buyCost;
  if(cost>p.budget)return null;
  const mustMake=Math.max(0,made-m2),mustBuy=Math.max(0,bought-b2);
  const a=Math.max(mustMake,Math.min(made,m1,first-mustBuy));
  const b=Math.max(mustBuy,first-a);
  return {cost,make:[a,made-a],buy:[b,bought-b]};
 }
 function maxFeasible(lo,hi,feasible){
  while(lo<hi){
   const mid=Math.ceil((lo+hi)/2);
   if(feasible(mid))lo=mid;else hi=mid-1;
  }
  return lo;
 }
 const first=maxFeasible(0,firstNeeded,q=>cheapest(q,q));
 const due=p.early+p.late;
 const q=maxFeasible(first,Math.max(0,due+p.reserve-p.stock),n=>cheapest(n,first));
 const best=cheapest(q,first),stock=Math.max(0,p.stock+q-due);
 return {mode,...best,earlyGap:firstNeeded-first,gap:Math.max(0,due-p.stock-q),
  stock,reserveGap:Math.max(0,p.reserve-stock),remainingParts:p.parts-p.per*(best.make[0]+best.make[1])};
}
module.exports={compare:p=>['stock','internal','combined'].map(m=>plan(p,m))};
