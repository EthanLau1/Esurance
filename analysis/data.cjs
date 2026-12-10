'use strict';

const fs = require('node:fs');
const {createHash} = require('node:crypto');

const DAY = 86_400_000;
const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');

function invalid(message, status = 400, code = 'INVALID_INPUT') {
  return Object.assign(new Error(message), {status, code});
}

async function* csv(file) {
  let row = [], cell = '', state = 'start', skipLF = false, first = true, rowLength = 0;
  const stream = fs.createReadStream(file, {encoding: 'utf8'});
  const finishCell = () => {
    row.push(cell);
    if (row.length > 256) throw invalid('CSV 每行最多 256 列');
    cell = '';
    state = 'start';
  };
  for await (const chunk of stream) {
    for (const ch of chunk) {
      if (first) {
        first = false;
        if (ch === '\uFEFF') continue;
      }
      if (skipLF) {
        skipLF = false;
        if (ch === '\n') continue;
      }
      if (++rowLength > 1_048_576) throw invalid('CSV 单行超过 1 MiB');
      if (state === 'quoted') {
        if (ch === '"') state = 'quote-end';
        else cell += ch;
        continue;
      }
      if (state === 'quote-end' && ch === '"') {
        cell += ch;
        state = 'quoted';
        continue;
      }
      if (ch === ',' || ch === '\r' || ch === '\n') {
        finishCell();
        if (ch !== ',') {
          if (row.length > 1 || row[0] !== '') yield row;
          row = [];
          rowLength = 0;
          skipLF = ch === '\r';
        }
        continue;
      }
      if (state === 'quote-end' || (state === 'plain' && ch === '"')) throw invalid('CSV 引号格式无效');
      if (ch === '"') state = 'quoted';
      else {
        cell += ch;
        state = 'plain';
      }
    }
  }
  if (state === 'quoted') throw invalid('CSV 引号未闭合');
  if (row.length || cell || state !== 'start') {
    finishCell();
    yield row;
  }
}

function columnId(header) {
  return hash(header);
}

function number(raw) {
  if (typeof raw !== 'string' || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw.trim())) return null;
  const value = Number(raw);
  return Number.isFinite(value) && Math.abs(value) <= 1e15 ? value : null;
}

const datePattern = /^(\d{4}-\d\d-\d\d)(?:[ T](\d\d:\d\d)(?::(\d\d)(?:\.(\d{1,3}))?)?(Z|[+-]\d\d:\d\d)?)?$/;
function utcDay(day) {
  if (!/^\d{4}-\d\d-\d\d$/.test(day)) return NaN;
  const time = Date.parse(day + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day ? time : NaN;
}

function clock(zone) {
  let fmt;
  try {
    fmt = new Intl.DateTimeFormat('en-CA', {timeZone: zone, year:'numeric', month:'2-digit', day:'2-digit',
      hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'});
  } catch { throw invalid('请填写有效的 IANA 时区'); }
  const offsets = new Map();
  function wall(ms) {
    const parts = Object.fromEntries(fmt.formatToParts(ms).map(({type, value}) => [type, value]));
    return parts.year+'-'+parts.month+'-'+parts.day+'T'+parts.hour+':'+parts.minute+':'+parts.second;
  }
  function offset(ms) {
    return Date.parse(wall(ms)+'Z') - ms;
  }
  function parse(raw) {
    if (typeof raw !== 'string') return null;
    const m = raw.trim().match(datePattern);
    if (!m) return null;
    const midnight = utcDay(m[1]);
    if (!Number.isFinite(midnight)) return null;
    const time = (m[2] || '00:00')+':'+(m[3] || '00');
    if (+time.slice(0,2)>23 || +time.slice(3,5)>59 || +time.slice(6)>59) return null;
    const stamp = m[1]+'T'+time;
    const millis = +(m[4] || '').padEnd(3,'0');
    if (m[5]) {
      const at = Date.parse(stamp+'.'+String(millis).padStart(3,'0')+m[5]);
      return Number.isFinite(at) ? {at, day:wall(at).slice(0,10), precise:true} : null;
    }
    const value = Date.parse(stamp+'Z');
    let choices = offsets.get(midnight);
    if (!choices) {
      choices = [...new Set([-DAY, 0, DAY].map(n => offset(midnight+n+DAY/2)))];
      offsets.set(midnight, choices);
    }
    const candidates = choices.map(diff => value-diff);
    const matching = choices.length === 1 ? candidates : candidates.filter(at => wall(at) === stamp);
    if (matching.length !== 1) return null;
    return {at:matching[0]+millis, day:m[1], precise:!!m[2]};
  }
  return {parse, day: at => wall(at).slice(0,10)};
}

function suggest(header, sample) {
  const normalized = header.map(name => name.toLowerCase().replace(/[\s_-]/g,''));
  const pick = aliases => aliases.map(alias => normalized.indexOf(alias)).find(index => index !== -1);
  const key = pick(['servicerequestid','eventid','ticketid','orderid','recordid','id','工单编号','订单号','编号']);
  const time = pick(['requesteddatetime','eventtime','observedat','timestamp','createdat','发生时间','受理时间','日期','date','time','月份']);
  const version = pick(['updateddatetime','updatedat','revisedat','修订时间','更新时间']);
  const outcome = pick(['closeddate','closedat','resolvedat','结案时间','关闭时间','完成时间']);
  const object = pick(['agencyresponsible','object','entity','department','station','product','部门','站点','设备','产品']);
  const metrics = header.flatMap((name, index) => {
    if ([key,time,version,outcome,object].includes(index) || /(?:id|code|编号|代码)$/i.test(name)) return [];
    const filled = sample.map(row => row[index]).filter(Boolean);
    return filled.length >= 2 && filled.filter(item => number(item)!==null).length >= filled.length*.9 ?
      [{column:name, operation:'average', unit:'原表单位'}] : [];
  });
  return {key:header[key]||'', time:header[time]||'', version:header[version]||'', outcome:header[outcome]||'',
    object:'', objectSuggestion:header[object]||'', timeZone:'', metrics, count:true};
}

function validateMapping(header, input) {
  if (!input || typeof input !== 'object') throw invalid('请确认字段映射');
  const {key, time, timeZone, version = '', outcome = '', object = '', metrics = [], count = true} = input;
  if (!header.includes(time) || !timeZone || typeof timeZone !== 'string' || timeZone.length > 80 ||
      [key, version, outcome, object].some(c => c && !header.includes(c))) throw invalid('请核对主键、日期、时区与字段');
  clock(timeZone);
  if (new Set([key,time,version,outcome,object].filter(Boolean)).size !== [key,time,version,outcome,object].filter(Boolean).length) {
    throw invalid('同一列不能承担多个时间、对象或主键角色');
  }
  if (!Array.isArray(metrics) || metrics.length>24 || typeof count !== 'boolean' || (!count && !metrics.length && !outcome)) {
    throw invalid('请启用事件量或确认至少一个指标');
  }
  const seen = new Set();
  const clean = metrics.map(m => {
    if (!m || !header.includes(m.column) || [key,time,version,object,outcome].includes(m.column) ||
        seen.has(m.column) || !['average','sum'].includes(m.operation) ||
        typeof m.unit !== 'string' || !m.unit.trim() || m.unit.length>36) throw invalid('指标列、计算方式或单位无效');
    seen.add(m.column);
    return {column:m.column, operation:m.operation, unit:m.unit.trim()};
  });
  return {key:key||'', time, timeZone, version, outcome, object, metrics:clean, count};
}

module.exports = {DAY, hash, invalid, csv, columnId, number, utcDay, clock, suggest, validateMapping};
