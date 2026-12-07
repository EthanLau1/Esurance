'use strict';
// Stable object IDs are independent of localized labels. Edges describe
// dependency propagation, not factual claims about an organization.
const fields={
 demand:['early','late'],inventory:['stock','reserve'],materials:['parts','per'],
 capacity:['earlyCap','lateCap','makeCost'],supply:['earlyBuy','lateBuy','buyCost'],budget:['budget']
};
const next={
 demand:['schedule'],inventory:['schedule'],materials:['capacity'],
 capacity:['schedule'],supply:['schedule'],budget:['schedule'],
 schedule:['delivery','expense'],delivery:[],expense:[]
};
const owners={
 'gov-education':['教育局','学校','建设方','人事部门','学校','财政局'],
 'gov-finance':['教育局','学校','学校','建设方','财政局','财政局'],
 'gov-environment':['监测岗','属地监测站','站点运维','监测岗','水务部门','水务部门'],
 'biz-manufacturing':['销售','仓储','采购','生产计划','采购','财务'],
 'biz-dining':['店长与前厅','区域运营','采购与配送','后厨','区域运营','区域运营'],
 'biz-logistics':['客户','仓储','运输调度','运输调度','承运商','财务与采购']
};
function graph(id,scenario){
 const [,unit,make,buy,parts]=scenario;
 const labels=['需求','可用存量',parts,make,buy,'预算','两期安排','交付缺口','增量成本'];
 const roles=owners[id];
 return Object.keys(next).map((key,i)=>({key,label:labels[i],unit,fields:fields[key]||[],
  role:[...roles,roles[3],roles[0],roles[5]][i],next:next[key]}));
}
function affected(nodes,key){
 const start=nodes.find(x=>x.fields.includes(key));
 if(!start)return [];
 const queue=[start.key],seen=new Set();
 for(const item of queue){
  if(seen.has(item))continue;
  seen.add(item);
  queue.push(...nodes.find(x=>x.key===item).next);
 }
 return Array.from(seen,k=>nodes.find(x=>x.key===k));
}
module.exports={graph,affected};
