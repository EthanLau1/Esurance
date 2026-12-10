'use strict';
// Caller supplies the authorized channel. Delivery is retried by calling drain again.
async function drain(exchange,deliver){
 const result={delivered:[],rejected:[],failed:[]};
 for(const message of exchange.pending()){
  const event=JSON.parse(message.body);
  try{const reply=await deliver(event.to,message);exchange.acknowledge(reply);const outcome=JSON.parse(reply.body).result;
   if(outcome.accepted)result.delivered.push(event.id);else result.rejected.push({id:event.id,reason:outcome.reason||'未获接受'});
  }
  catch(e){result.failed.push({id:event.id,error:e.message})}
 }
 return result;
}
module.exports={drain};
