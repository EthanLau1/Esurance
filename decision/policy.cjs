'use strict';
const {error}=require('./store.cjs');
// Sharing is disabled unless every permitted field is explicitly configured for the purpose.
function authorize(rules,event,now=Date.now()){
 const rule=rules.find(r=>r.from===event.from&&r.to===event.to&&r.purpose===event.purpose&&r.type===event.type);
 if(!rule||rule.revoked||!Number.isFinite(Date.parse(rule.until))||Date.parse(rule.until)<=now)throw error('共享未授权或授权已失效',403);
 if(!event.payload||Object.getPrototypeOf(event.payload)!==Object.prototype)throw error('共享内容格式无效');
 const keys=Object.keys(event.payload);
 if(!keys.length||keys.some(k=>!rule.fields.includes(k)))throw error('共享字段未获授权',403);
 if(event.type==='receipt'&&(!Array.isArray(rule.roles)||!rule.roles.includes(event.payload.role)||!['accepted','confirmed','objection'].includes(event.payload.status)))throw error('回执岗位或状态未获授权',403);
 for(const value of Object.values(event.payload))if(!['string','number','boolean'].includes(typeof value)||(typeof value==='number'&&!Number.isFinite(value))||(typeof value==='string'&&value.length>500))throw error('共享字段格式无效');
 return true;
}
module.exports={authorize};
