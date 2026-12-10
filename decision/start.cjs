'use strict';
const http=require('node:http');
const port=Number(process.env.ESURANCE_PORT||8790);
if(!Number.isInteger(port)||port<1024||port>65535)throw Error('端口无效');
// In the complete app, old bookmarks open the original user entry point.
const fs=require('node:fs'),path=require('node:path');
if(fs.existsSync(path.join(__dirname,'../server.cjs'))&&process.env.ESURANCE_STANDALONE!=='1'){
 process.env.ESURANCE_PORT=String(port);
 require('../server.cjs');
 return;
}
const channelConfig=process.env.ESURANCE_EXCHANGE_CONFIG?JSON.parse(fs.readFileSync(process.env.ESURANCE_EXCHANGE_CONFIG,'utf8')):null;
const handle=require('./http.cjs').router(port,undefined,channelConfig);
http.createServer(async(req,res)=>{
 const pathname=req.url.split('?')[0];
 if(pathname==='/'){res.writeHead(302,{Location:'/decision/index.html?standalone=1'});return res.end()}
 if(!await handle(req,res,pathname)){res.writeHead(404);res.end()}
}).listen(port,'127.0.0.1',()=>console.log('Esurance http://127.0.0.1:'+port));
