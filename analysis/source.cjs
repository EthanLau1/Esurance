'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {Transform} = require('node:stream');
const {pipeline} = require('node:stream/promises');
const {createHash,randomUUID} = require('node:crypto');
const {invalid} = require('./data.cjs');

const MAX_FILE = 512*1024*1024;
const folder = (root,space) => path.join(root,'sources',space);
const filename = (root,space,id) => path.join(folder(root,space),id+'.csv');

async function register(store,space,input,options) {
  const {name,url='',expected=''} = options;
  if (typeof name!=='string'||name.trim().length<1||name.length>180||/[\x00-\x1f\x7f]/.test(name)) throw invalid('文件名格式无效');
  if (expected&&!/^[0-9a-f]{64}$/.test(expected)) throw invalid('文件指纹格式无效');
  if (url&&(!/^https?:\/\//i.test(url)||url.length>1024||/[\x00-\x1f\x7f]/.test(url))) throw invalid('来源需是 HTTP(S) 地址');
  const dir=folder(store.root,space);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const tmp=path.join(dir,'.upload-'+randomUUID());
  const digest=createHash('sha256');
  let bytes=0;
  try {
    const meter=new Transform({transform(chunk,enc,next) {
      bytes+=chunk.length;
      if (bytes>MAX_FILE) return next(invalid('单个 CSV 文件最多 512 MiB',413,'FILE_TOO_LARGE'));
      digest.update(chunk);next(null,chunk);
    }});
    // The HTTP request is not part of the pipeline, so the server can still return an error response.
    const output=fs.createWriteStream(tmp,{mode:0o600,flags:'wx'});
    const feedError=error=>meter.destroy(error);
    input.once('error',feedError);
    const finished=pipeline(meter,output);
    input.pipe(meter);
    try { await finished; }
    finally { input.unpipe(meter);input.removeListener('error',feedError); }
    if (!bytes) throw invalid('CSV 文件为空');
    const sha=digest.digest('hex');
    if (expected && sha!==expected) throw invalid('文件指纹与输入不符',409,'SOURCE_HASH_CONFLICT');
    fs.chmodSync(tmp,0o400);
    try { fs.linkSync(tmp,filename(store.root,space,sha)); }
    catch (err) { if (err.code!=='EEXIST') throw err; }
    return store.addSource(space,sha,name,bytes,url);
  } finally {
    fs.rmSync(tmp,{force:true});
  }
}

async function verify(file,sha) {
  const digest=createHash('sha256');
  for await(const chunk of fs.createReadStream(file)) digest.update(chunk);
  if (digest.digest('hex')!==sha) throw invalid('接收文件的指纹已变化',409,'SOURCE_HASH_CONFLICT');
}

module.exports={register,verify,filename,MAX_FILE};
