'use strict';
const {createHash}=require('node:crypto');
const {error}=require('./store.cjs');
// No tenant ID or permission supplied in the request body is trusted.
function access(config=process.env.ESURANCE_PRINCIPALS){
 if(config===undefined)return ()=>({space:'local',roles:null,write:true});
 const users=JSON.parse(config);
 if(!Array.isArray(users)||!users.length||new Set(users.map(u=>u.digest)).size!==users.length||
   users.some(u=>!/^([a-f0-9]{64})$/.test(u.digest)||!/^[a-z0-9_-]{1,48}$/.test(u.space)||
   typeof u.write!=='boolean'||!Array.isArray(u.roles)||!u.roles.every(r=>typeof r==='string')))throw Error('权限配置无效');
 return req=>{
  const token=req.headers.authorization?.match(/^Bearer (\S{24,256})$/)?.[1];
  const user=token&&users.find(u=>u.digest===createHash('sha256').update(token).digest('hex'));
  if(!user)throw error('需要有效身份',401);
  return user;
 };
}
module.exports={access};
