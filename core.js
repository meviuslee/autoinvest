'use strict';
// 폰 격리 JS 환경(JavaScriptSandbox)용 런타임. 네트워크·파일·타이머가 없는 곳에서 server/*.js를 그대로 돌리려고
// 필요한 것을 흉내 내고, 바깥 일은 "요청"으로 모아 Kotlin(또는 PC 시험용 host)에 넘긴다.
//
// 진행 방식(host가 반복):
//   out = __begin(name, argsJson)  // 일을 시작하고 { cid, requests, wakeAt, done } JSON을 돌려준다
//   host가 requests를 처리 → out = __step(JSON.stringify({ results: [{ id, value } | { id, error }] }))
//   requests가 없고 wakeAt이 있으면 그 시각까지 기다렸다가 __step('{"results":[]}')
//   done: 끝난 일 [{ cid, value } | { cid, error }]
// 요청: fetch {url, method, headers, body, timeoutMs} → {status, headers, body} / write {path, text} / delete {path}
//       log {level, msg} / emit {event, data} (기다리지 않는 요청은 id가 없다)

var __io = { seq: 0, pending: {}, out: [], timers: [], done: [], files: {}, mtimes: {} };
var globalThis_ = (typeof globalThis !== 'undefined') ? globalThis : this;

function __push(req, wait) {
  if (!wait) { __io.out.push(req); return; }
  return new Promise(function (ok, no) {
    var id = ++__io.seq;
    __io.pending[id] = { ok: ok, no: no };
    req.id = id;
    __io.out.push(req);
  });
}

// ---- 타이머 ----
globalThis_.setTimeout = function (fn, ms) {
  var args = Array.prototype.slice.call(arguments, 2), id = ++__io.seq;
  __io.timers.push({ id: id, at: Date.now() + Math.max(0, +ms || 0), fn: function () { fn.apply(null, args); } });
  return id;
};
globalThis_.clearTimeout = function (id) { __io.timers = __io.timers.filter(function (t) { return t.id !== id; }); };

// ---- console ----
function __fmt(a) { return Array.prototype.map.call(a, function (x) { return x instanceof Error ? (x.stack || x.message) : typeof x === 'string' ? x : JSON.stringify(x); }).join(' '); }
globalThis_.console = {
  log: function () { __push({ type: 'log', level: 'info', msg: __fmt(arguments) }); },
  info: function () { __push({ type: 'log', level: 'info', msg: __fmt(arguments) }); },
  warn: function () { __push({ type: 'log', level: 'warn', msg: __fmt(arguments) }); },
  error: function () { __push({ type: 'log', level: 'error', msg: __fmt(arguments) }); },
};

// ---- structuredClone (상태는 평범한 JSON이다) ----
if (typeof globalThis_.structuredClone !== 'function') globalThis_.structuredClone = function (v) { return v === undefined ? v : JSON.parse(JSON.stringify(v)); };

// ---- URLSearchParams ----
if (typeof globalThis_.URLSearchParams !== 'function') {
  var enc = function (s) { return encodeURIComponent(s).replace(/%20/g, '+'); };
  var dec = function (s) { return decodeURIComponent(s.replace(/\+/g, ' ')); };
  globalThis_.URLSearchParams = function (init) {
    this._p = [];
    if (typeof init === 'string') {
      init.replace(/^\?/, '').split('&').filter(Boolean).forEach(function (kv) { var i = kv.indexOf('='); this._p.push(i < 0 ? [dec(kv), ''] : [dec(kv.slice(0, i)), dec(kv.slice(i + 1))]); }, this);
    } else if (init) Object.keys(init).forEach(function (k) { this._p.push([k, String(init[k])]); }, this);
  };
  URLSearchParams.prototype.get = function (k) { for (var i = 0; i < this._p.length; i++) if (this._p[i][0] === k) return this._p[i][1]; return null; };
  URLSearchParams.prototype.has = function (k) { return this.get(k) !== null; };
  URLSearchParams.prototype.set = function (k, v) { this._p = this._p.filter(function (p) { return p[0] !== k; }); this._p.push([k, String(v)]); };
  URLSearchParams.prototype.append = function (k, v) { this._p.push([k, String(v)]); };
  URLSearchParams.prototype.toString = function () { return this._p.map(function (p) { return enc(p[0]) + '=' + enc(p[1]); }).join('&'); };
  URLSearchParams.prototype.entries = function () { return this._p.slice()[Symbol.iterator](); };
  URLSearchParams.prototype[Symbol.iterator] = URLSearchParams.prototype.entries;
}

// ---- AbortSignal.timeout / fetch ----
if (typeof globalThis_.AbortSignal === 'undefined') globalThis_.AbortSignal = {};
AbortSignal.timeout = function (ms) { return { __timeoutMs: ms }; };
globalThis_.fetch = function (url, init) {
  init = init || {};
  var headers = {};
  if (init.headers) Object.keys(init.headers).forEach(function (k) { if (init.headers[k] !== undefined) headers[k] = String(init.headers[k]); });
  return __push({ type: 'fetch', url: String(url), method: init.method || 'GET', headers: headers, body: init.body == null ? null : String(init.body),
    timeoutMs: (init.signal && init.signal.__timeoutMs) || 30000 }, true).then(function (r) {
    var h = {};
    Object.keys(r.headers || {}).forEach(function (k) { h[k.toLowerCase()] = r.headers[k]; });
    return {
      ok: r.status >= 200 && r.status < 300, status: r.status,
      headers: { get: function (n) { var v = h[String(n).toLowerCase()]; return v === undefined ? null : v; } },
      text: function () { return Promise.resolve(r.body || ''); },
      json: function () { return Promise.resolve().then(function () { return JSON.parse(r.body || ''); }); },
    };
  });
};

// ---- 메모리 파일(fs, path) ----
function __enoent(p) { var e = new Error('ENOENT: ' + p); e.code = 'ENOENT'; return e; }
var __fds = {}, __fdSeq = 10;
var __path = {
  sep: '/',
  join: function () { return __path.normalize(Array.prototype.filter.call(arguments, Boolean).join('/')); },
  normalize: function (p) {
    var out = [];
    String(p).replace(/\\/g, '/').split('/').forEach(function (s) { if (s === '..') out.pop(); else if (s && s !== '.') out.push(s); });
    return out.join('/');
  },
  dirname: function (p) { var n = __path.normalize(p); var i = n.lastIndexOf('/'); return i < 0 ? '.' : n.slice(0, i); },
  basename: function (p, ext) { var b = __path.normalize(p).split('/').pop(); return ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b; },
  extname: function (p) { var b = __path.basename(p), i = b.lastIndexOf('.'); return i <= 0 ? '' : b.slice(i); },
  resolve: function () { return __path.join.apply(null, arguments); },
};
function __write(p, text) {
  p = __path.normalize(p);
  __io.files[p] = String(text);
  __io.mtimes[p] = Date.now();
  if (!/\.tmp$/.test(p)) __push({ type: 'write', path: p, text: String(text) });
}
var __fs = {
  readFileSync: function (p) { p = __path.normalize(typeof p === 'number' ? __fds[p] : p); if (!(p in __io.files)) throw __enoent(p); return __io.files[p]; },
  writeFileSync: function (p, text) { __write(typeof p === 'number' ? __fds[p] : p, text); },
  openSync: function (p) { var fd = ++__fdSeq; __fds[fd] = __path.normalize(p); return fd; },
  fsyncSync: function () {}, closeSync: function (fd) { delete __fds[fd]; },
  renameSync: function (a, b) {
    a = __path.normalize(a); b = __path.normalize(b);
    if (!(a in __io.files)) throw __enoent(a);
    var t = __io.files[a];
    delete __io.files[a]; delete __io.mtimes[a];
    __write(b, t);
  },
  unlinkSync: function (p) { p = __path.normalize(p); delete __io.files[p]; __push({ type: 'delete', path: p }); },
  existsSync: function (p) {
    p = __path.normalize(p);
    if (p in __io.files) return true;
    var pre = p + '/';
    return Object.keys(__io.files).some(function (k) { return k.indexOf(pre) === 0; });
  },
  mkdirSync: function () {},
  readdirSync: function (p) {
    var pre = __path.normalize(p) + '/', seen = {};
    Object.keys(__io.files).forEach(function (k) { if (k.indexOf(pre) === 0) seen[k.slice(pre.length).split('/')[0]] = 1; });
    var list = Object.keys(seen).sort();
    if (!list.length) throw __enoent(p);
    return list;
  },
  statSync: function (p) { p = __path.normalize(p); if (!(p in __io.files)) throw __enoent(p); return { mtimeMs: __io.mtimes[p] || 0, isFile: function () { return true; } }; },
};

// ---- 모듈 ----
var __defs = {}, __cache = {};
function __def(name, fn) { __defs[name] = fn; }
function __require(spec) {
  if (spec === 'fs') return __fs;
  if (spec === 'path') return __path;
  var name = String(spec).replace(/\\/g, '/').split('/').pop().replace(/\.js$/, '');
  if (__cache[name]) return __cache[name].exports;
  if (!__defs[name]) { var e = new Error('Cannot find module ' + spec); e.code = 'MODULE_NOT_FOUND'; throw e; }
  var module = { exports: {} };
  __cache[name] = module;
  __defs[name](module, module.exports, __require, 'server');
  return module.exports;
}

// ---- host와 주고받기 ----
var __calls = {};
function __settle() {
  // 이미 걸린 마이크로태스크(비동기 이어 하기)가 다 돌 때까지 몇 번 양보한다
  var p = Promise.resolve();
  for (var i = 0; i < 400; i++) p = p.then(function () {});
  return p;
}
function __report() {
  var at = null;
  __io.timers.forEach(function (t) { if (at === null || t.at < at) at = t.at; });
  var out = { requests: __io.out.splice(0), wakeAt: at, done: __io.done.splice(0), waiting: Object.keys(__io.pending).length };
  return JSON.stringify(out);
}
function __fire() {
  var now = Date.now(), due = __io.timers.filter(function (t) { return t.at <= now; });
  __io.timers = __io.timers.filter(function (t) { return t.at > now; });
  due.forEach(function (t) { try { t.fn(); } catch (e) { console.error(e); } });
}
function __errOf(e) { return { message: e && e.message ? e.message : String(e), code: e && e.code, status: e && e.status }; }
function __begin(name, argsJson) {
  var cid = ++__io.seq;
  Promise.resolve().then(function () {
    var main = __require('main');
    if (typeof main[name] !== 'function') throw new Error('없는 기능: ' + name);
    return main[name].apply(null, JSON.parse(argsJson || '[]'));
  }).then(function (v) { __io.done.push({ cid: cid, value: v === undefined ? null : v }); },
    function (e) { __io.done.push({ cid: cid, error: __errOf(e) }); });
  return __settle().then(function () { __fire(); return __settle(); }).then(function () { var r = JSON.parse(__report()); r.cid = cid; return JSON.stringify(r); });
}
function __step(inputJson) {
  var input = JSON.parse(inputJson || '{}');
  (input.results || []).forEach(function (r) {
    var p = __io.pending[r.id];
    if (!p) return;
    delete __io.pending[r.id];
    if (r.error) { var e = new Error(r.error.message || r.error); e.code = r.error.code; p.no(e); } else p.ok(r.value);
  });
  return __settle().then(function () { __fire(); return __settle(); }).then(__report);
}
// 시작할 때 파일을 넣는다: { "data/lab.json": "...", ... }
function __load(filesJson) {
  var f = JSON.parse(filesJson);
  Object.keys(f).forEach(function (k) { __io.files[__path.normalize(k)] = f[k]; __io.mtimes[__path.normalize(k)] = 0; });
  return Object.keys(f).length;
}

__def("backtest", function (module, exports, require, __dirname) {
'use strict';
const S = require('./strategy');
const { mondayOf, isoKst } = require('./market');

// 전날 종가로 주문을 정하고, 그 주 첫 거래일 시가로 체결한다.
function run(bars, { assets = S.ASSETS, cash = 10000000, from } = {}) {
  const codes = assets.map((a) => a.code);
  const maps = codes.map((c) => new Map(bars[c].map((b) => [b.date, b])));
  const days = bars[codes[0]].map((b) => b.date).filter((d) => maps.every((m) => m.has(d)));
  const at = (i, k) => Object.fromEntries(codes.map((c, j) => [c, maps[j].get(days[i])[k]]));
  let start = 1;
  while (from && days[start] < from) start++;
  while (mondayOf(days[start]) === mondayOf(days[start - 1])) start++;
  const pf = { cash, holdings: {} };
  const daily = [];
  let trades = 0, doneWeek = null;
  for (let i = start; i < days.length; i++) {
    const week = mondayOf(days[i]), open = at(i, 'open');
    if (week !== doneWeek && codes.every((c) => open[c] > 0)) {
      doneWeek = week;
      for (const o of S.planOrders(pf, at(i - 1, 'close'), S.targetWeights(assets), 'bt')) {
        if (o.side === 'buy') o.qty = Math.min(o.qty, S.affordable(pf.cash, open[o.code]));
        if (o.qty > 0) { S.applyFill(pf, o, open[o.code]); trades++; }
      }
    }
    daily.push({ date: days[i], equity: S.equityOf(pf, at(i, 'close')) / cash });
  }
  return { ...stats(daily), trades };
}

function stats(daily) {
  const weeks = daily.filter((d, i) => i === daily.length - 1 || mondayOf(d.date) !== mondayOf(daily[i + 1].date));
  const wr = weeks.map((w, i) => w.equity / (i ? weeks[i - 1].equity : 1) - 1);
  let peak = 1, mdd = 0;
  for (const d of daily) { peak = Math.max(peak, d.equity); mdd = Math.min(mdd, d.equity / peak - 1); }
  const mean = wr.reduce((s, x) => s + x, 0) / wr.length;
  const last = daily[daily.length - 1];
  const yrs = (Date.parse(last.date) - Date.parse(daily[0].date)) / 864e5 / 365.25;
  const years = [];
  let prev = 1;
  daily.forEach((d, i) => {
    if (i === daily.length - 1 || daily[i + 1].date.slice(0, 4) !== d.date.slice(0, 4)) {
      years.push({ year: +d.date.slice(0, 4), return: d.equity / prev - 1 }); prev = d.equity;
    }
  });
  return {
    from: daily[0].date, to: last.date,
    cagr: last.equity ** (1 / yrs) - 1, maxDrawdown: mdd,
    volatility: Math.sqrt(wr.reduce((s, x) => s + (x - mean) ** 2, 0) / (wr.length - 1) * 52),
    avgWeeklyReturn: mean,
    weeksPositive: wr.filter((x) => x > 0).length / wr.length,
    weeksAtTarget: wr.filter((x) => x >= S.WEEK_TARGET).length / wr.length,
    worstWeek: Math.min(...wr), years, curve: weeks,
  };
}

function report(bars) {
  const { trades, ...r } = run(bars);
  return { ...r, generatedAt: isoKst(), notes: [
    '과거 성과이며 앞으로의 수익을 보장하지 않습니다.',
    '수수료 0.015%, 한 호가 불리한 체결, 매매차익 세금 15.4%(국내주식형 제외)를 반영했습니다.',
    '분배금을 가격에 녹인 수정주가로 계산한 근사치입니다.',
    '분배금 세금과 아직 팔지 않은 평가이익의 세금은 반영하지 않아 실제 수익은 조금 더 낮을 수 있습니다.',
    '손실 한도 자동정지는 백테스트에 넣지 않았습니다.',
  ] };
}
module.exports = { run, report, stats };

});
__def("chart", function (module, exports, require, __dirname) {
'use strict';
// 차트용 시세. 매매 판단에는 쓰지 않는다.
const M = require('./market');
const S = require('./strategy');
const RANGES = { '1d': 0, '5d': 0, '1m': 31, '3m': 92, '1y': 366, all: Infinity };
const cache = new Map();
// 단타용 종목 이름(매매 종목 목록 ASSETS에 없는 것)
const NAMES = { '122630': 'KODEX 레버리지', '252670': 'KODEX 200선물인버스2X', '233740': 'KODEX 코스닥150레버리지',
  '251340': 'KODEX 코스닥150선물인버스', '069500': 'KODEX 200', '114800': 'KODEX 인버스', '229200': 'KODEX 코스닥150' };

async function get(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`시세 서버 응답 ${r.status}`);
  return r.text();
}
const kstStamp = (d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${d.slice(8, 10)}:${d.slice(10, 12)}:00+09:00`;
const price = (v) => (Number.isFinite(+v) && +v > 0 ? +v : null);

function parseMinutes(text) {
  const rows = JSON.parse(text);
  if (!Array.isArray(rows)) throw new Error('분봉 형식 오류');
  // accumulatedTradingVolume은 이름과 달리 그 1분 동안의 거래량이다(합계 = 하루 거래량)
  return rows.filter((r) => /^\d{14}$/.test(r.localDateTime) && price(r.currentPrice)).map((r) => ({ t: kstStamp(r.localDateTime), o: price(r.openPrice), h: price(r.highPrice), l: price(r.lowPrice), c: price(r.currentPrice), v: Math.max(0, +r.accumulatedTradingVolume || 0) }));
}
function parseDaily(xml) {
  return [...xml.matchAll(/<item data="(\d{8})\|([^|]*)\|([^|]*)\|([^|]*)\|([\d.]+)\|(\d+)"/g)].filter((m) => price(m[5])).map((m) => ({
    t: `${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6)}`, o: price(m[2]), h: price(m[3]), l: price(m[4]), c: +m[5], v: +m[6] }));
}
function parseFiveDays(xml) {
  const out = [];
  let day = '', sum = 0;
  for (const m of xml.matchAll(/<item data="(\d{12})\|[^|]*\|[^|]*\|[^|]*\|([\d.]+)\|(\d+)"/g)) {
    if (m[1].slice(0, 8) !== day) { day = m[1].slice(0, 8); sum = 0; }
    out.push({ t: kstStamp(m[1]), o: null, h: null, l: null, c: +m[2], v: Math.max(0, +m[3] - sum) });
    sum = Math.max(sum, +m[3]);
  }
  const days = [...new Set(out.map((b) => b.t.slice(0, 10)))].slice(-5);
  return out.filter((b) => days.includes(b.t.slice(0, 10)) && b.t.slice(11, 16) <= '15:30'); // 시간외 제외
}

const F = 'https://fchart.stock.naver.com/sise.nhn?requestType=0';
const daily = (code) => cached(`${code}:day`, 60e3, async () => parseDaily(await get(`${F}&symbol=${code}&timeframe=day&count=3000`)));

// 같은 요청은 합치고, 실패하면 이전 자료를 delayed로 돌려준다.
function cached(key, ttl, load) {
  const c = cache.get(key) || {};
  cache.set(key, c);
  if (c.data && Date.now() - c.at < ttl) return Promise.resolve({ data: c.data, at: c.at, delayed: false });
  c.busy ||= load().then((data) => {
    if (!data.length) throw new Error('시세 없음');
    c.data = data; c.at = Date.now();
    return { data, at: c.at, delayed: false };
  }).catch((e) => { if (c.data) return { data: c.data, at: c.at, delayed: true }; throw e; }).finally(() => { c.busy = null; });
  return c.busy;
}

async function chart(code, range) {
  const name = S.assetOf(code)?.name || NAMES[code] || code;
  const d = await daily(code), last = d.data[d.data.length - 1].t;
  const out = { code, name, range, interval: 'day', date: last, prevClose: d.data[d.data.length - 2]?.c ?? null };
  let r = d, bars;
  if (range === '1d') {
    const ymd = last.replace(/-/g, '');
    r = await cached(`${code}:1d:${ymd}`, 15e3, async () => parseMinutes(await get(`https://api.stock.naver.com/chart/domestic/item/${code}/minute?startDateTime=${ymd}0900&endDateTime=${ymd}1530`)));
    bars = r.data; out.interval = 'minute';
  } else if (range === '5d') {
    r = await cached(`${code}:5d`, 60e3, async () => parseFiveDays(await get(`${F}&symbol=${code}&timeframe=minute&count=2400`)));
    bars = r.data; out.interval = 'minute';
  } else {
    const from = RANGES[range] === Infinity ? '' : M.addDays(last, -RANGES[range]);
    bars = d.data.filter((b) => b.t >= from);
  }
  for (const k of cache.keys()) if (k.includes(':1d:') && !k.endsWith(last.replace(/-/g, ''))) cache.delete(k);
  return { ...out, updatedAt: M.isoKst(r.at), delayed: r.delayed || d.delayed, bars };
}

// 장중 총 평가금액 기록(최근 10거래일). 매매 기록과 다른 파일에 두어, 이 파일이 깨져도 매매에 영향이 없다.
class EquityLog {
  constructor(load, save) {
    this.save = save;
    try { this.points = (load() || []).filter((p) => p && typeof p.t === 'string' && Number.isFinite(p.equity)); } catch { this.points = []; }
  }
  add(t, equity) {
    const minute = t.slice(0, 16) + ':00+09:00', last = this.points[this.points.length - 1];
    if (!Number.isFinite(equity) || (last && last.t > minute)) return;
    if (last?.t === minute) last.equity = Math.round(equity); else this.points.push({ t: minute, equity: Math.round(equity) });
    const days = [...new Set(this.points.map((p) => p.t.slice(0, 10)))];
    if (days.length > 10) this.points = this.points.filter((p) => p.t.slice(0, 10) >= days[days.length - 10]);
    try { this.save(this.points); } catch (e) { console.error('자산 기록 저장 실패:', e.message); }
  }
}
module.exports = { chart, RANGES, EquityLog, parseMinutes, parseDaily, parseFiveDays };

});
__def("engine", function (module, exports, require, __dirname) {
'use strict';
const S = require('./strategy');
const M = require('./market');

const OPEN = 9 * 60 + 10, CLOSE = 15 * 60 + 15;   // 개장 직후/마감 직전은 피한다
const CODES = S.ASSETS.map((a) => a.code);
const nameOf = (c) => S.assetOf(c).name;

function newState(now) {
  return {
    version: 1, status: 'running', statusReason: null, liquidate: null,
    initialCash: 10000000, cash: 10000000, holdings: {}, peak: 10000000, breaches: 0,
    maxDrawdown: 0.20, lastWeek: null, lastCheckAt: null, lastError: null,
    prices: {}, bars: {}, marketDate: null, trades: [], events: [],
    equityHistory: [], startedAt: M.isoKst(now),
  };
}

class Engine {
  constructor({ state, save, fetchAll = M.fetchAll, now = Date.now }) {
    this.now = now; this.fetchAll = fetchAll; this.save = save;
    this.s = state || newState(now());
    this.busy = null;
  }

  log(level, message) {
    this.s.events.unshift({ at: M.isoKst(this.now()), level, message });
    this.s.events.length = Math.min(this.s.events.length, 200);
  }

  // 사용자 조작 직후: 진행 중인 점검이 끝나면 곧바로 한 번 더 점검
  async kick() { await this.busy; return this.tick(); }

  // 한 번에 하나만 실행
  tick() {
    this.busy ||= this._tick().finally(() => { this.busy = null; });
    return this.busy;
  }

  async _tick() {
    let bars;
    try {
      bars = await this.fetchAll(CODES, 30);
      this.validate(bars);
    } catch (e) {
      this.fail('시세 확인 실패: ' + e.message);
      this.save(this.s);
      return;
    }
    // 저장이 실패하면 메모리도 되돌려, 기록되지 않은 체결이 남지 않게 한다.
    // 여기부터는 await가 없어 사용자 조작(긴급정지 등)이 중간에 끼어들지 않는다.
    const before = structuredClone(this.s);
    try {
      this.process(bars);
      this.save(this.s);
    } catch (e) {
      this.s = before;
      this.fail('처리 실패: ' + e.message);
    }
  }

  fail(msg) {
    if (this.s.lastError !== msg) this.log('error', msg);
    this.s.lastError = msg;
  }

  validate(bars) {
    const today = M.dayKst(this.now());
    const last = CODES.map((c) => bars[c][bars[c].length - 1].date);
    if (last.some((d) => d !== last[0])) throw new Error('종목별 시세 날짜가 다름');
    if (this.s.marketDate && last[0] < this.s.marketDate) throw new Error('이전보다 오래된 시세');
    if (last[0] > today) throw new Error('시세 날짜가 미래');
    if (last[0] < M.addDays(today, -14)) throw new Error('시세가 오래됨');
    for (const c of CODES) {
      const b = bars[c], a = b[b.length - 1], p = b[b.length - 2];
      // KRX 가격제한폭(±30%)을 넘으면 잘못된 시세이거나 분할로 본다
      if (p && Math.abs(a.close / p.close - 1) > 0.305) throw new Error(`${nameOf(c)} 가격 급변`);
    }
  }

  process(bars) {
    const s = this.s, now = this.now(), today = M.dayKst(now);
    this.adjustDistributions(bars, today);
    s.marketDate = bars[CODES[0]].at(-1).date;
    s.prices = Object.fromEntries(CODES.map((c) => [c, bars[c].at(-1).close]));
    s.lastCheckAt = M.isoKst(now);
    s.lastError = null;

    const open = this.canTrade();
    if (s.marketDate === today) this.checkRisk();   // 주문 시간이 아니어도 감시는 계속
    if (open && s.liquidate) {
      const orders = this.liquidationOrders();
      this.fill(orders);
      s.liquidate = null;
      this.log('warn', orders.length ? '전량 매도를 마쳤습니다.' : '매도할 보유 종목이 없습니다.');
    } else if (open && s.status === 'running' && s.breaches === 0 && s.lastWeek !== M.mondayOf(today)) {
      const orders = this.weeklyOrders();
      this.fill(orders);
      s.lastWeek = M.mondayOf(today);
      this.log('info', orders.length ? `주간 리밸런싱: ${orders.length}건 체결` : '주간 점검: 매매 필요 없음');
    }
    this.recordEquity();
  }

  // 시세는 분배금만큼 과거 가격이 낮아지는 수정주가다. 이미 본 날짜의 값이 낮아졌으면 그만큼 분배금이 나온 것이다.
  adjustDistributions(bars, today) {
    const s = this.s;
    for (const c of CODES) {
      const fin = bars[c].filter((b) => b.date < today);
      const old = s.bars[c] || {};
      const same = fin.find((b) => old[b.date]);
      const h = s.holdings[c];
      if (same) {
        const f = same.close / old[same.date], noise = 2 / same.close;   // 원 단위 반올림 오차
        // 값이 다시 올라가면 갱신 전 시세가 섞인 것이다. 받아들이면 분배금이 중복된다.
        if (f > 1 + noise) throw new Error(`${nameOf(c)} 과거 시세가 되돌아감`);
        if (h && f < 0.8) throw new Error(`${nameOf(c)} 분할·병합 의심, 확인 필요`);
        if (h && f < 1 - noise) {
          const cash = Math.round(h.qty * fin.at(-1).close / f * (1 - f) * (1 - 0.154));
          s.cash += cash;
          this.log('info', `${nameOf(c)} 분배금 추정 ${cash.toLocaleString('ko-KR')}원 반영(세후)`);
        }
      }
      s.bars[c] = Object.fromEntries(fin.map((b) => [b.date, b.close]));
    }
  }

  canTrade() {
    const now = this.now(), today = M.dayKst(now), m = M.minuteKst(now), w = M.weekday(today);
    return w >= 1 && w <= 5 && this.s.marketDate === today && m >= OPEN && m <= CLOSE;
  }
  equity() { return Object.keys(this.s.holdings).length ? S.equityOf(this.s, this.s.prices) : this.s.cash; }

  checkRisk() {
    const s = this.s, eq = this.equity();
    s.peak = Math.max(s.peak, eq);
    // 순간적인 오류 시세에 반응하지 않도록 연속 2회 확인
    s.breaches = eq / s.peak - 1 <= -s.maxDrawdown ? s.breaches + 1 : 0;
    if (s.breaches >= 2 && s.status !== 'halted') {
      s.status = 'halted';
      s.statusReason = '손실 한도에 도달해 멈췄습니다. 보유 종목은 전량 매도합니다.';
      s.liquidate = '손실 한도';
      this.log('error', s.statusReason);
    }
  }

  liquidationOrders() {
    return Object.entries(this.s.holdings).map(([code, h]) => ({ code, side: 'sell', qty: h.qty, reason: this.s.liquidate }));
  }
  weeklyOrders() { return S.planOrders(this.s, this.s.prices, S.targetWeights(), '주간 리밸런싱'); }

  fill(orders) {
    const s = this.s;
    for (const o of orders) {
      const f = S.applyFill(s, o, s.prices[o.code]);
      s.trades.unshift({ at: M.isoKst(this.now()), code: o.code, name: nameOf(o.code), side: o.side, qty: o.qty, price: f.price, fee: f.fee, reason: o.reason });
    }
    s.trades.length = Math.min(s.trades.length, 500);
  }

  recordEquity() {
    const h = this.s.equityHistory, e = { date: this.s.marketDate, equity: Math.round(this.equity()) };
    if (h.length && h.at(-1).date === e.date) h[h.length - 1] = e;
    else if (!h.length || h.at(-1).date < e.date) h.push(e);
  }

  // 즉시 적용한다. 멈추는 조작은 저장에 실패해도 메모리에서는 유지한다.
  control(fn, keep = false) {
    const before = structuredClone(this.s);
    try { fn(this.s); this.save(this.s); } catch (e) { if (!keep) this.s = before; throw e; }
  }
  pause() {
    return this.control((s) => {
      if (s.status !== 'running') return;
      s.status = 'paused'; s.statusReason = '사용자가 일시정지했습니다.'; this.log('warn', s.statusReason);
    }, true);
  }
  resume() {
    return this.control((s) => {
      if (s.status === 'running') return;
      const halted = s.status === 'halted';
      s.status = 'running'; s.statusReason = null; s.liquidate = null; s.breaches = 0;
      if (halted) s.peak = this.equity();   // 정지 후 재개할 때만 손실 기준점을 다시 잡는다
      this.log('info', '자동투자를 재개했습니다.' + (halted ? ' 손실 한도 기준을 현재 금액으로 다시 잡았습니다.' : ''));
    });
  }
  emergency(liquidate) {
    return this.control((s) => {
      s.status = 'halted';
      s.liquidate = liquidate ? '긴급정지' : null;
      s.statusReason = liquidate ? '긴급정지: 다음 체결 기회에 전량 매도합니다.' : '긴급정지: 보유 종목은 그대로 둡니다.';
      this.log('warn', s.statusReason);
    }, true);
  }
  setMaxDrawdown(v) {
    return this.control((s) => { s.maxDrawdown = v; s.breaches = 0; this.log('info', `손실 한도를 ${(v * 100).toFixed(1)}%로 바꿨습니다.`); });
  }

  view() {
    const s = this.s, now = this.now(), today = M.dayKst(now), monday = M.mondayOf(today);
    const eq = this.equity(), weights = S.targetWeights(), ready = Object.keys(s.prices).length > 0;
    let pending = [];
    if (s.liquidate) pending = this.liquidationOrders();
    else if (ready && s.status === 'running' && s.lastWeek !== monday) pending = this.weeklyOrders();
    const prev = s.equityHistory.filter((e) => e.date < monday).at(-1);
    let next = null;
    if (s.status === 'running') {
      next = s.lastWeek === monday ? M.addDays(monday, 7) : today;
      const w = M.weekday(next);
      if (next === today && (w === 0 || w === 6 || M.minuteKst(now) > CLOSE)) next = M.addDays(next, 1);
      while ([0, 6].includes(M.weekday(next))) next = M.addDays(next, 1);
    }
    return {
      mode: 'paper', broker: this.brokerName || null, status: s.status, statusReason: s.statusReason,
      updatedAt: M.isoKst(now), lastCheckAt: s.lastCheckAt, lastError: s.lastError, marketOpen: this.canTrade(),
      initialCash: s.initialCash, equity: Math.round(eq), cash: Math.round(s.cash),
      totalReturn: eq / s.initialCash - 1, weekReturn: prev ? eq / prev.equity - 1 : null, weekTarget: S.WEEK_TARGET,
      drawdown: Math.min(0, eq / s.peak - 1), maxDrawdown: s.maxDrawdown, nextRebalance: next,
      holdings: S.ASSETS.filter((a) => s.holdings[a.code]).map((a) => {
        const h = s.holdings[a.code], price = s.prices[a.code], value = h.qty * price;
        return { code: a.code, name: a.name, qty: h.qty, avgPrice: Math.round(h.avgPrice), price, value,
          pnl: Math.round(value - h.qty * h.avgPrice), pnlRate: price / h.avgPrice - 1, weight: value / eq, targetWeight: weights[a.code] };
      }),
      pendingOrders: pending.map((o) => ({ ...o, name: nameOf(o.code) })),
      trades: s.trades.slice(0, 100), equityHistory: s.equityHistory, events: s.events.slice(0, 100),
    };
  }
}
module.exports = { Engine, newState, CODES, nameOf, OPEN, CLOSE };

});
__def("indicators", function (module, exports, require, __dirname) {
'use strict';

// 모든 지표는 입력과 길이가 같다.
// 가격 지표에는 숫자 배열 또는 {o,h,l,c,v} 배열을 넣을 수 있다.
// 계산에 필요한 표본이 부족한 구간은 null이다.

function checkPeriod(period) {
  if (!Number.isInteger(period) || period < 1) {
    throw new RangeError('period must be a positive integer');
  }
}

function prices(data) {
  return data.map(x => typeof x === 'number' ? x : x.c);
}

function empty(n) {
  return new Array(n).fill(null);
}

function sma(data, period = 20) {
  checkPeriod(period);
  const a = prices(data);
  const out = empty(a.length);
  let sum = 0;

  for (let i = 0; i < a.length; i++) {
    sum += a[i];
    if (i >= period) sum -= a[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }

  return out;
}

function smooth(a, period, alpha) {
  const out = empty(a.length);
  if (a.length < period) return out;

  let value = 0;
  for (let i = 0; i < period; i++) value += a[i];

  value /= period;
  out[period - 1] = value;

  for (let i = period; i < a.length; i++) {
    value += alpha * (a[i] - value);
    out[i] = value;
  }

  return out;
}

function ema(data, period = 20) {
  checkPeriod(period);
  return smooth(prices(data), period, 2 / (period + 1));
}

function wilder(data, period = 14) {
  checkPeriod(period);
  return smooth(prices(data), period, 1 / period);
}

function bollinger(data, period = 20, k = 2) {
  checkPeriod(period);
  if (!Number.isFinite(k) || k < 0) {
    throw new RangeError('k must be non-negative');
  }

  const a = prices(data);
  const middle = sma(a, period);
  const out = empty(a.length);

  for (let i = period - 1; i < a.length; i++) {
    let sum = 0;

    for (let j = i - period + 1; j <= i; j++) {
      const d = a[j] - middle[i];
      sum += d * d;
    }

    const std = Math.sqrt(sum / period);

    out[i] = {
      middle: middle[i],
      upper: middle[i] + k * std,
      lower: middle[i] - k * std,
      std
    };
  }

  return out;
}

function rsi(data, period = 14) {
  checkPeriod(period);
  const a = prices(data);
  const out = empty(a.length);
  if (a.length <= period) return out;

  let gain = 0;
  let loss = 0;

  function score() {
    if (gain === 0 && loss === 0) return 50;
    if (loss === 0) return 100;
    return 100 * gain / (gain + loss);
  }

  for (let i = 1; i <= period; i++) {
    const d = a[i] - a[i - 1];
    gain += Math.max(d, 0);
    loss += Math.max(-d, 0);
  }

  gain /= period;
  loss /= period;
  out[period] = score();

  for (let i = period + 1; i < a.length; i++) {
    const d = a[i] - a[i - 1];
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = score();
  }

  return out;
}

function macd(data, fast = 12, slow = 26, signal = 9) {
  checkPeriod(fast);
  checkPeriod(slow);
  checkPeriod(signal);

  if (fast >= slow) {
    throw new RangeError('fast must be less than slow');
  }

  const a = prices(data);
  const f = ema(a, fast);
  const s = ema(a, slow);
  const out = empty(a.length);
  const line = [];

  for (let i = slow - 1; i < a.length; i++) {
    line.push(f[i] - s[i]);
  }

  const sig = ema(line, signal);

  for (let j = 0; j < line.length; j++) {
    out[j + slow - 1] = {
      macd: line[j],
      signal: sig[j],
      histogram: sig[j] === null ? null : line[j] - sig[j]
    };
  }

  return out;
}

// 1분봉의 대표가격 HLC3를 이용한 누적 VWAP.
// 날짜가 포함된 봉은 d 변경 시 초기화한다.
// 날짜가 없는 봉은 시간이 역행할 때 초기화한다.
function vwap(bars) {
  const out = empty(bars.length);
  let pv = 0;
  let volume = 0;

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];

    if (i > 0) {
      const prev = bars[i - 1];
      const dayChanged = b.d != null && prev.d != null &&
        b.d !== prev.d;
      const timeReset = b.t != null && prev.t != null &&
        b.t < prev.t;

      if (dayChanged || timeReset) {
        pv = 0;
        volume = 0;
      }
    }

    if (b.v > 0) {
      pv += (b.h + b.l + b.c) / 3 * b.v;
      volume += b.v;
    }

    if (volume > 0) out[i] = pv / volume;
  }

  return out;
}

function trueRange(bars) {
  return bars.map((b, i) => {
    if (i === 0) return b.h - b.l;

    const prevClose = bars[i - 1].c;

    return Math.max(
      b.h - b.l,
      Math.abs(b.h - prevClose),
      Math.abs(b.l - prevClose)
    );
  });
}

function atr(bars, period = 14) {
  checkPeriod(period);
  return smooth(trueRange(bars), period, 1 / period);
}

function rolling(data, period, higher) {
  checkPeriod(period);
  const a = prices(data);
  const out = empty(a.length);
  const queue = [];
  let head = 0;

  for (let i = 0; i < a.length; i++) {
    while (head < queue.length && queue[head] <= i - period) {
      head++;
    }

    while (queue.length > head) {
      const value = a[queue[queue.length - 1]];
      if (higher ? value > a[i] : value < a[i]) break;
      queue.pop();
    }

    queue.push(i);
    if (i >= period - 1) out[i] = a[queue[head]];
  }

  return out;
}

function highest(data, period = 20) {
  return rolling(data, period, true);
}

function lowest(data, period = 20) {
  return rolling(data, period, false);
}

function roc(data, period = 10) {
  checkPeriod(period);
  const a = prices(data);
  const out = empty(a.length);

  for (let i = period; i < a.length; i++) {
    if (a[i - period] !== 0) {
      out[i] = a[i] / a[i - period] - 1;
    }
  }

  return out;
}

module.exports = {
  sma,
  ema,
  wilder,
  bollinger,
  rsi,
  macd,
  vwap,
  trueRange,
  atr,
  highest,
  lowest,
  roc
};

});
__def("intraday-lab", function (module, exports, require, __dirname) {
'use strict';
// 단타 가상 장부(실시간). 실제 주문은 하지 않는다.
// 장중 10초마다 오늘 1분봉(네이버)을 읽고, 새로 끝난 봉만 장부에 이어 넣는다. 장부 상태는 매번 저장해 재시작해도 이어진다.
// 봉을 늦게 받으면(끝난 뒤 1분 넘게 지나서) 그 봉으로는 새로 사지 않는다 — 실시간으로는 할 수 없었던 매매이기 때문.
// 장 마감 뒤 오늘 분봉을 저장소에 넣고 장부별 하루 결과를 기록한다. 엔진은 백테스트(research/intraday-harness.js)와 같다.
const M = require('./market');
const { IntradayBook, feed, mins, hhmm } = require('./intraday');

const START = 1e7;
const keyOf = (params) => JSON.stringify(params || {});
const money = (trades) => trades.map((x) => ({ ...x, pnl: Math.round(x.pnl) }));

class IntradayLab {
  // strategies: [{ ...전략, params }], fetchToday(code) → { date:'YYYY-MM-DD', bars:[{t:'HHMM',...}] }
  constructor({ strategies, store, fetchToday, state, save, now = Date.now }) {
    Object.assign(this, { strategies, store, fetchToday, save, now });
    this.s = state && state.v === 2 ? state : { v: 2, books: {} };
    for (const st of strategies) {
      const rec = this.s.books[st.id];
      // 설정값이 바뀌면 성적이 섞이지 않게 새 장부로 시작한다(이전 기록은 prev에 남긴다)
      if (!rec || rec.key !== keyOf(st.params)) {
        this.s.books[st.id] = { key: keyOf(st.params), cash: START, history: [], live: null, lastT: '',
          prev: rec ? { key: rec.key, cash: rec.cash, history: rec.history.map(({ detail, ...h }) => h) } : undefined };
      }
    }
    this.ctx = new Map();
    this.prices = {};
    this.busy = 0;
  }
  codes() { return [...new Set(this.strategies.flatMap((s) => s.codes))]; }
  #context(codes, day) {
    const k = day + codes.join();
    if (!this.ctx.has(k)) { if (this.ctx.size > 50) this.ctx.clear(); this.ctx.set(k, this.store.context(codes, day)); }
    return this.ctx.get(k);
  }

  // 한 번의 갱신이 30초를 넘으면 버리고 다음에 다시 한다(걸린 요청 하나가 장부 전체를 멈추지 않게).
  async tick() {
    if (this.busy && Date.now() - this.busy < 30e3) return;
    const mine = this.busy = Date.now();
    let timer;
    try {
      await Promise.race([this.#tick(mine), new Promise((_, no) => { timer = setTimeout(() => no(new Error('시세 응답이 늦습니다.')), 30e3); })]);
    } catch (e) {
      if (this.error !== e.message) console.error('단타 장부:', e.message);
      this.error = e.message;
    } finally { clearTimeout(timer); if (this.busy === mine) this.busy = 0; }
  }

  async #tick(mine) {
    const ms = this.now(), day = M.dayKst(ms), m = M.minuteKst(ms), w = M.weekday(day);
    if (w < 1 || w > 5 || m < 9 * 60 + 1 || m > 16 * 60) return;
    const bars = {};
    for (const code of this.codes()) {
      const r = await this.fetchToday(code);
      if (r.date !== day) { this.holiday = day; return; }   // 오늘 장이 안 열렸다(휴장일)
      bars[code] = r.bars.filter((b) => b.t < hhmm(m) && b.t <= '1530');   // 지금 만들어지는 봉은 뺀다
    }
    if (this.busy !== mine) return;   // 너무 늦어 버려진 갱신: 장부를 건드리지 않는다
    this.error = null;
    this.holiday = null;
    for (const [c, a] of Object.entries(bars)) if (a.length) this.prices[c] = a[a.length - 1].c;
    const closed = m >= 15 * 60 + 35 && (m >= 15 * 60 + 50 || Object.values(bars).every((a) => a.at(-1)?.t === '1530'));
    // 봉 t는 t+1분에 끝난다. 끝난 그 1분 안에 받았을 때만 그 봉으로 새로 살 수 있다(체결은 t+2분 봉 시가).
    const allowEntry = (t) => m - (mins(t) + 1) <= 0;
    let changed = false;
    for (const st of this.strategies) {
      const rec = this.s.books[st.id];
      if (rec.history.at(-1)?.day === day) continue;   // 오늘 마감 기록이 이미 있다
      const book = new IntradayBook({ strategy: st, params: st.params, cash: rec.cash });
      if (rec.live && rec.live.day !== day) { this.#settleOld(rec, st); changed = true; book.cash = rec.cash; }
      if (rec.live?.day === day) { book.restore(rec.live); book.setContext(this.#context(st.codes, day)); }
      else { book.startDay(day, this.#context(st.codes, day)); rec.lastT = ''; }
      const mine = Object.fromEntries(st.codes.map((c) => [c, bars[c]]));
      const lastT = feed(book, mine, { from: rec.lastT, close: closed, allowEntry });
      if (lastT !== rec.lastT || closed || !rec.live) changed = true;
      rec.lastT = lastT;
      rec.live = book.snapshot();
      if (closed) this.#record(rec, book, day);
    }
    if (closed && !this.s.saved?.includes(day)) {
      for (const code of this.codes()) if (bars[code].length >= 300) this.store.write(code, day, bars[code]);
      this.s.saved = [...(this.s.saved || []), day].slice(-5);
      changed = true;
    }
    this.day = day;
    this.updatedAt = M.isoKst(ms);
    this.upto = hhmm(m);
    if (changed) this.save(this.s);
  }

  #record(rec, book, day) {
    rec.history.push({ day, start: rec.cash, end: book.cash, ret: book.cash / rec.cash - 1, trades: book.trades.length,
      stranded: book.stranded || undefined, detail: { fills: book.fills, trades: book.trades, halted: book.halted } });
    if (rec.history.length > 250) rec.history.shift();
    for (const h of rec.history.slice(0, -10)) delete h.detail;   // 자세한 기록은 최근 10일만
    rec.cash = book.cash;
    rec.live = null;
    rec.lastT = '';
  }

  // 서버가 꺼져 있어 지난 거래일을 마감하지 못했다: 들고 있던 것은 저장된 그날 마지막 봉 종가(없으면 산 값)에 정리한 것으로 적는다.
  #settleOld(rec, st) {
    const book = new IntradayBook({ strategy: st, params: st.params, cash: rec.cash }).restore(rec.live);
    const last = {};
    if (book.pos) last[book.pos.code] = this.store.bars(book.pos.code, rec.live.day);
    book.endDay(last);
    this.#record(rec, book, rec.live?.day || book.day);
  }

  view() {
    const today = this.day || null;
    return {
      day: today, upto: this.upto || null, updatedAt: this.updatedAt || null, holiday: this.holiday || null, error: this.error || null,
      closed: !!today && this.strategies.every((st) => this.s.books[st.id].history.at(-1)?.day === today),
      books: this.strategies.map((st) => {
        const rec = this.s.books[st.id], h = rec.history.at(-1), live = rec.live;
        let d = null;
        if (live) {
          const eq = live.cash + (live.pos ? live.pos.qty * (this.prices[live.pos.code] ?? live.pos.entry) : 0);
          d = { day: live.day, start: Math.round(live.dayStart), equity: Math.round(eq), pos: live.pos, halted: live.halted,
            pending: live.pending || null, fills: live.fills, trades: money(live.trades) };
        } else if (h?.detail) {
          d = { day: h.day, start: Math.round(h.start), equity: Math.round(h.end), pos: null, halted: h.detail.halted,
            pending: null, fills: h.detail.fills, trades: money(h.detail.trades) };
        }
        return { id: st.id, name: st.name, desc: st.desc, by: st.by, codes: st.codes, params: st.params, test: st.test || null,
          start: START, cash: Math.round(rec.cash), today: d,
          history: rec.history.map((x) => ({ day: x.day, ret: x.ret, end: Math.round(x.end), trades: x.trades, stranded: !!x.stranded })) };
      }),
    };
  }
}

module.exports = { IntradayLab, START };

});
__def("intraday-set-claude", function (module, exports, require, __dirname) {
'use strict';
// Claude 쪽 단타 전략 후보. 252670(인버스2X)은 100원대라 호가 1칸이 약 1%여서 쓰지 않고 114800(인버스)을 쓴다.
// 신호는 레버리지 ETF 분봉으로 보고, 오르면 레버리지, 내리면 인버스를 든다.
const PAIRS = { kospi: { up: '122630', down: '114800' }, kosdaq: { up: '233740', down: '251340' } };
const codesOf = (m) => [PAIRS[m].up, PAIRS[m].down];
const BOTH = [...codesOf('kospi'), ...codesOf('kosdaq')];

const closes = (a) => a.map((b) => b.c);
function emaLast(xs, n) {
  if (xs.length < n) return null;
  const k = 2 / (n + 1);
  let e = xs.slice(0, n).reduce((s, x) => s + x, 0) / n;
  for (let i = n; i < xs.length; i++) e = xs[i] * k + e * (1 - k);
  return e;
}
function vwap(a) {
  let pv = 0, v = 0;
  for (const b of a) { const p = (b.h + b.l + b.c) / 3; pv += p * b.v; v += b.v; }
  return v ? pv / v : a.at(-1)?.c;
}
function rsiLast(xs, n = 14) {
  if (xs.length <= n) return null;
  let g = 0, l = 0;
  for (let i = 1; i <= n; i++) { const d = xs[i] - xs[i - 1]; if (d > 0) g += d; else l -= d; }
  g /= n; l /= n;
  for (let i = n + 1; i < xs.length; i++) {
    const d = xs[i] - xs[i - 1];
    g = (g * (n - 1) + Math.max(d, 0)) / n; l = (l * (n - 1) + Math.max(-d, 0)) / n;
  }
  return l === 0 ? 100 : 100 - 100 / (1 + g / l);
}
const prevClose = (v, code) => v.daily[code]?.at(-1)?.c;
const side = (m, dir, why) => (dir > 0 ? { code: PAIRS[m].up, why } : dir < 0 ? { code: PAIRS[m].down, why } : null);

module.exports = [
  {
    id: 'c-orb', name: '시가 범위 돌파',
    desc: '장 시작 뒤 N분의 고가·저가를 넘으면 그 방향(위면 레버리지, 아래면 인버스)으로 타고, 범위 가운데로 돌아오면 판다.',
    codes: BOTH, params: { market: 'kospi', range: 15, buf: 0.001 },
    grid: { market: ['kospi', 'kosdaq'], range: [10, 15, 30], buf: [0, 0.001, 0.003] },
    decide(v, s) {
      const p = v.params, a = v.bars[PAIRS[p.market].up];
      if (!a || a.length < p.range + 1) return undefined;
      if (!s.hi) { const r = a.slice(0, p.range); s.hi = Math.max(...r.map((b) => b.h)); s.lo = Math.min(...r.map((b) => b.l)); }
      const c = a.at(-1).c, mid = (s.hi + s.lo) / 2;
      if (c > s.hi * (1 + p.buf)) return side(p.market, 1, '범위 위로 돌파');
      if (c < s.lo * (1 - p.buf)) return side(p.market, -1, '범위 아래로 돌파');
      if (v.pos && ((v.pos.code === PAIRS[p.market].up && c < mid) || (v.pos.code === PAIRS[p.market].down && c > mid))) return null;
      return undefined;
    },
  },
  {
    id: 'c-vwap', name: 'VWAP 추세',
    desc: '거래량 가중 평균가(VWAP) 위에서 띠 이상 벌어지면 레버리지, 아래로 벌어지면 인버스. 띠 안으로 들어오면 판다.',
    codes: BOTH, params: { market: 'kospi', band: 0.002, warm: 15 },
    grid: { market: ['kospi', 'kosdaq'], band: [0.001, 0.002, 0.004], warm: [10, 30] },
    decide(v) {
      const p = v.params, a = v.bars[PAIRS[p.market].up];
      if (!a || a.length < p.warm) return undefined;
      const c = a.at(-1).c, w = vwap(a), d = c / w - 1;
      if (d > p.band) return side(p.market, 1, 'VWAP 위');
      if (d < -p.band) return side(p.market, -1, 'VWAP 아래');
      return Math.abs(d) < p.band / 2 ? null : undefined;
    },
  },
  {
    id: 'c-ema', name: '이동평균 교차',
    desc: '짧은 지수이평이 긴 이평 위면 레버리지, 아래면 인버스. 차이가 작으면 쉰다.',
    codes: BOTH, params: { market: 'kospi', fast: 9, slow: 30, gap: 0.0005 },
    grid: { market: ['kospi', 'kosdaq'], fast: [5, 9], slow: [20, 45], gap: [0.0005, 0.0015, 0.003] },
    decide(v) {
      const p = v.params, a = v.bars[PAIRS[p.market].up];
      const xs = closes(a || []);
      const f = emaLast(xs, p.fast), sl = emaLast(xs, p.slow);
      if (f == null || sl == null) return undefined;
      const d = f / sl - 1;
      return d > p.gap ? side(p.market, 1, '이평 위') : d < -p.gap ? side(p.market, -1, '이평 아래') : null;
    },
  },
  {
    id: 'c-lasthalf', name: '장중 모멘텀(오후)',
    desc: '전날 종가에서 오전 기준 시각까지 오른 방향을 오후에 따라간다(장 초반 흐름이 마감 전 흐름을 예고한다는 연구).',
    codes: BOTH, params: { market: 'kospi', at: '1100', enter: '1430', min: 0.003 },
    grid: { market: ['kospi', 'kosdaq'], at: ['0930', '1100', '1300'], enter: ['1400', '1445'], min: [0, 0.003, 0.008] },
    decide(v, s) {
      const p = v.params, a = v.bars[PAIRS[p.market].up], pc = prevClose(v, PAIRS[p.market].up);
      if (!a?.length || !pc) return undefined;
      if (s.dir === undefined && v.t >= p.at) { const r = a.at(-1).c / pc - 1; s.dir = Math.abs(r) >= p.min ? Math.sign(r) : 0; }
      if (v.t < p.enter || s.dir === undefined) return undefined;
      return side(p.market, s.dir, '오전 흐름 따라가기') || undefined;
    },
  },
  {
    id: 'c-pullback', name: '추세 속 눌림 매수',
    desc: 'VWAP 위에 있고 시가보다 오른 날에만, RSI가 낮아진 눌림에서 레버리지를 사고 RSI가 높아지거나 VWAP 밑으로 가면 판다. 내리는 날은 반대로 인버스.',
    codes: BOTH, params: { market: 'kospi', lo: 35, hi: 65, n: 14 },
    grid: { market: ['kospi', 'kosdaq'], lo: [30, 40], hi: [60, 70], n: [9, 14] },
    decide(v) {
      const p = v.params, a = v.bars[PAIRS[p.market].up];
      if (!a || a.length < 30) return undefined;
      const c = a.at(-1).c, w = vwap(a), r = rsiLast(closes(a), p.n), o = a[0].o;
      const upDay = c > w && c > o, downDay = c < w && c < o;
      const up = PAIRS[p.market].up, down = PAIRS[p.market].down;
      if (v.pos?.code === up && (r > p.hi || c < w)) return null;
      if (v.pos?.code === down && (r < 100 - p.hi || c > w)) return null;
      if (!v.pos && upDay && r < p.lo) return side(p.market, 1, '상승일 눌림');
      if (!v.pos && downDay && r > 100 - p.lo) return side(p.market, -1, '하락일 반등');
      return undefined;
    },
  },
];

// c-orb '오답노트' 변형(research/orb-review.js). 실제 주문 없이 가상 장부로만 실시간 성적을 쌓는다.
{
  const orb = module.exports.find((s) => s.id === 'c-orb');
  const P = { market: 'kospi', range: 10, buf: 0.003 };
  const variant = (id, name, desc, block) => ({ ...orb, id, name, desc, params: P, grid: undefined,
    decide(v, s) {
      const want = orb.decide(v, s);
      if (!want || !want.code || (v.pos && v.pos.code === want.code)) return want;
      if (block(v, s, want)) return v.pos ? null : undefined;
      s.entries = (s.entries || 0) + 1;
      return want;
    } });
  const minute = (t) => +t.slice(0, 2) * 60 + +t.slice(2) - 540;
  module.exports.push(
    variant('c-orb-note', '범위 돌파 + 오답노트', '과거 손실 거래에서 찾은 조건(시가 대비 1.85% 넘게 오른 뒤, 전날 5.3% 넘게 오른 날)에는 들어가지 않는다. 과거 시험에선 원래보다 나빴다(과최적화 의심).',
      (v) => { const a = v.bars[PAIRS.kospi.up], pd = v.daily[PAIRS.kospi.up]?.at(-1);
        return a.at(-1).c / a[0].o - 1 > 0.0185 || (pd && pd.c / pd.o - 1 > 0.0533); }),
    variant('c-orb-am1', '범위 돌파 · 아침 한 번', '확신 있는 아침 돌파만: 10:30 이후에는 들어가지 않고, 하루 한 번만 진입한다(충동 거래 줄이기).',
      (v, s) => minute(v.t) > 90 || (s.entries || 0) >= 1),
  );
}

});
__def("intraday-set-codex", function (module, exports, require, __dirname) {
'use strict';

const {
  ema,
  bollinger,
  rsi,
  macd,
  vwap,
  atr
} = require('./indicators');

const K200 = {
  ref: '069500',
  up: '122630',
  down: '114800'   // 252670은 100원대라 호가 1칸이 약 1% → 쓰지 않는다(Claude 검토)
};

const K150 = {
  ref: '229200',
  up: '233740',
  down: '251340'
};

const FEE = 0.00015;

function last(a) {
  return a[a.length - 1];
}

function minute(t) {
  const n = Number(t);
  return Math.floor(n / 100) * 60 + n % 100;
}

function tick(price) {
  return price >= 2000 ? 5 : 1;
}

// 매수와 매도 각각 한 틱 불리한 경우의 근사 왕복비용.
function cost(price) {
  return 2 * FEE + 2 * tick(price) / price;
}

function high(a) {
  let x = -Infinity;
  for (const b of a) x = Math.max(x, b.h);
  return x;
}

function low(a) {
  let x = Infinity;
  for (const b of a) x = Math.min(x, b.l);
  return x;
}

function meanVolume(a) {
  if (!a.length) return 0;
  let sum = 0;
  for (const b of a) sum += b.v;
  return sum / a.length;
}

function volumeRatio(a, n = 10) {
  if (a.length < n + 1) return 0;
  const avg = meanVolume(a.slice(-n - 1, -1));
  return avg > 0 ? last(a).v / avg : 0;
}

function validBar(b) {
  return b &&
    Number.isFinite(b.o) && b.o > 0 &&
    Number.isFinite(b.h) && b.h > 0 &&
    Number.isFinite(b.l) && b.l > 0 &&
    Number.isFinite(b.c) && b.c > 0 &&
    Number.isFinite(b.v) && b.v >= 0 &&
    b.h >= Math.max(b.o, b.c) &&
    b.l <= Math.min(b.o, b.c);
}

function continuous(a, n) {
  if (a.length < n) return false;

  for (let i = a.length - n; i < a.length; i++) {
    if (!validBar(a[i])) return false;

    if (i > a.length - n &&
        minute(a[i].t) - minute(a[i - 1].t) !== 1) {
      return false;
    }
  }

  return true;
}

function opening(a, n) {
  if (a.length < n || a[0].t !== '0900') return null;
  const first = a.slice(0, n);
  return continuous(first, n) ? first : null;
}

function previousClose(view, code) {
  const daily = view.daily && view.daily[code];
  if (!Array.isArray(daily) || !daily.length) return null;

  const c = last(daily).c;
  return Number.isFinite(c) && c > 0 ? c : null;
}

function context(view, market) {
  const a = view.bars && view.bars[market.ref];
  if (!a || !continuous(a, 3)) return null;

  const b = last(a);
  if (b.t !== view.t || b.v <= 0) return null;

  const vw = last(vwap(a));
  if (!(vw > 0)) return null;

  return {
    a,
    b,
    prev: a[a.length - 2],
    c: b.c,
    vw,
    m: minute(view.t),
    market,
    view
  };
}

function sideOf(code, market) {
  if (code === market.up) return 1;
  if (code === market.down) return -1;
  return 0;
}

function tradedCode(market, direction) {
  return direction > 0 ? market.up : market.down;
}

// 예상 변동 폭은 신호 종목 기준 소수 비율.
// 인버스(114800, 251340)는 -1배, 레버리지는 2배로 근사한다.
function candidate(x, direction, room, multiple = 1.6) {
  if (!direction || !(room > 0)) return undefined;

  const code = tradedCode(x.market, direction);
  const a = x.view.bars[code];

  if (!a || !continuous(a, 3)) return undefined;

  const b = last(a);
  if (b.t !== x.view.t || b.v <= 0) return undefined;

  const leverage = code === '251340' || code === '114800' ? 1 : 2;
  if (room * leverage < cost(b.c) * multiple) return undefined;

  return { code };
}

// 최근 분봉 ATR을 보유 예상 시간의 제곱근으로 조정한 변동성 척도.
// 방향성 기대수익 추정량으로 사용하지 않는다.
function volatilityRoom(a, horizon) {
  const value = last(atr(a, Math.min(14, a.length)));
  return value > 0 ? value / last(a).c * Math.sqrt(horizon) : 0;
}

function elapsed(view) {
  return minute(view.t) - minute(view.pos.entryT);
}

function profitExit(view, p) {
  const pos = view.pos;
  const a = view.bars[pos.code];

  if (!a || !a.length || last(a).t !== view.t) return false;

  const c = last(a).c;
  if (!(c > 0) || !(pos.entry > 0)) return false;

  const gain = c / pos.entry - 1;

  if (p.take > 0 && gain >= p.take) return true;

  if (p.trail > 0 && pos.peak > 0 &&
      pos.peak / pos.entry - 1 >= p.arm &&
      c / pos.peak - 1 <= -p.trail) {
    return true;
  }

  return false;
}

function strategy(spec) {
  const market = spec.market;

  return {
    id: spec.id,
    name: spec.name,
    desc: spec.desc,
    codes: [market.ref, market.up, market.down],
    params: { ...spec.params },
    grid: spec.grid,

    decide(view, state, override) {
      // 기본 호출과 복제한 전략 객체의 params 변경을 모두 지원한다.
      const p = {
        ...spec.params,
        ...(this && this.params),
        ...(view.params || {}),   // 엔진이 넘기는 시험에서 고른 값
        ...override
      };

      const m = minute(view.t);
      const pos = view.pos;

      if (pos) {
        if (m >= 915 || elapsed(view) >= p.hold) return null;
        if (profitExit(view, p)) return null;
      } else if (m < 545 || m > 900) {
        return undefined;
      }

      const x = context(view, market);
      if (!x) return undefined;

      if (pos) {
        const direction = sideOf(pos.code, market);
        if (!direction) return null;

        return spec.exit(x, p, state, direction) ? null : undefined;
      }

      if (m < spec.start || m > spec.end) return undefined;

      return spec.enter(x, p, state);
    }
  };
}

function orb(market, suffix, label) {
  return strategy({
    market,
    id: `cx_orb_${suffix}`,
    name: `${label} 시가 범위 돌파`,
    desc: '시초 범위를 거래량 증가와 함께 종가로 돌파하면 추세 추종',
    start: 545,
    end: 690,

    params: {
      range: 15,
      buffer: 0.0005,
      volume: 1.3,
      hold: 55,
      arm: 0.006,
      trail: 0.0035
    },

    grid: {
      range: [5, 15, 30],
      buffer: [0.0003, 0.0008],
      volume: [1.1, 1.5],
      hold: [35, 65]
    },

    enter(x, p, state) {
      const { a, c, prev, vw } = x;
      const first = opening(a, p.range);

      if (!first || a.length <= p.range) return;

      const hi = high(first);
      const lo = low(first);
      const width = (hi - lo) / c;

      if (width < 0.001 || volumeRatio(a, 5) < p.volume) return;

      let direction = 0;

      if (prev.c <= hi * (1 + p.buffer) &&
          c > hi * (1 + p.buffer) && c > vw) {
        direction = 1;
      }

      if (prev.c >= lo * (1 - p.buffer) &&
          c < lo * (1 - p.buffer) && c < vw) {
        direction = -1;
      }

      if (!direction || state[`orb${direction}`]) return;

      const order = candidate(x, direction, width * 0.75);

      if (order) state[`orb${direction}`] = true;
      return order;
    },

    exit(x, p, state, d) {
      const first = opening(x.a, p.range);
      if (!first) return false;

      const mid = (high(first) + low(first)) / 2;

      return d * (x.c - mid) < 0 ||
        (d * (x.c - x.vw) < 0 &&
         d * (x.prev.c - x.vw) < 0);
    }
  });
}

function vwapTrend(market, suffix, label) {
  return strategy({
    market,
    id: `cx_vwap_trend_${suffix}`,
    name: `${label} VWAP 눌림목`,
    desc: 'VWAP 기울기와 EMA 정렬을 확인하고 눌림 후 재돌파에 진입',
    start: 565,
    end: 880,

    params: {
      fast: 8,
      slow: 21,
      slope: 0.0005,
      volume: 1,
      hold: 45,
      arm: 0.005,
      trail: 0.003
    },

    grid: {
      fast: [5, 8],
      slow: [18, 26],
      slope: [0.0003, 0.0007],
      volume: [0.9, 1.2]
    },

    enter(x, p) {
      const { a, c, vw, prev } = x;
      if (!continuous(a, p.slow + 1)) return;

      const fast = ema(a, p.fast);
      const slow = last(ema(a, p.slow));
      const v = vwap(a);
      const earlier = v[v.length - 11];

      if (!(earlier > 0) || volumeRatio(a) < p.volume) return;

      const slope = vw / earlier - 1;
      const f = last(fast);
      const pf = fast[fast.length - 2];
      let d = 0;

      if (slope >= p.slope &&
          f > slow && c > vw && prev.c <= pf && c > f) {
        d = 1;
      }

      if (slope <= -p.slope &&
          f < slow && c < vw && prev.c >= pf && c < f) {
        d = -1;
      }

      return candidate(x, d, volatilityRoom(a, 25));
    },

    exit(x, p, state, d) {
      if (x.a.length < p.slow) return false;

      const slow = last(ema(x.a, p.slow));

      return d * (x.c - x.vw) < 0 ||
        (d * (x.c - slow) < 0 &&
         d * (x.prev.c - slow) < 0);
    }
  });
}

const vwapReversion = strategy({
  market: K200,
  id: 'cx_vwap_reversion',
  name: '200 VWAP 과매도·과매수 회귀',
  desc: '평평한 VWAP에서 충분히 이탈했다가 반전한 경우 평균 복귀 매매',
  start: 575,
  end: 875,

  params: {
    distance: 0.0035,
    rsiLevel: 28,
    slopeMax: 0.0008,
    hold: 28,
    take: 0.008
  },

  grid: {
    distance: [0.0025, 0.0035, 0.005],
    rsiLevel: [25, 32],
    slopeMax: [0.0006, 0.001],
    hold: [20, 35]
  },

  enter(x, p) {
    const { a, c, vw, prev } = x;
    if (!continuous(a, 25)) return;

    const v = vwap(a);
    const earlier = v[v.length - 16];

    if (!(earlier > 0) ||
        Math.abs(vw / earlier - 1) > p.slopeMax) return;

    const r = rsi(a, 7);
    const priorRsi = r[r.length - 2];
    const distance = c / vw - 1;
    let d = 0;

    if (distance <= -p.distance &&
        priorRsi <= p.rsiLevel &&
        last(r) > priorRsi && c > prev.c) {
      d = 1;
    }

    if (distance >= p.distance &&
        priorRsi >= 100 - p.rsiLevel &&
        last(r) < priorRsi && c < prev.c) {
      d = -1;
    }

    return candidate(x, d, Math.abs(vw / c - 1), 2);
  },

  exit(x, p, state, d) {
    return d * (x.c - x.vw) >= 0 ||
      d * (x.c / x.vw - 1) <= -p.distance * 2;
  }
});

const gapFade = strategy({
  market: K200,
  id: 'cx_gap_fade',
  name: '200 시초 갭 되돌림',
  desc: '전일 대비 갭이 발생한 뒤 시초 방향이 꺾일 때 갭 축소를 매매',
  start: 545,
  end: 605,

  params: {
    gap: 0.005,
    confirm: 5,
    retrace: 0.2,
    hold: 45,
    take: 0.012
  },

  grid: {
    gap: [0.0035, 0.005, 0.008],
    confirm: [5, 10],
    retrace: [0.15, 0.3],
    hold: [30, 60]
  },

  enter(x, p, state) {
    if (state.used) return;

    const y = previousClose(x.view, x.market.ref);
    const first = opening(x.a, p.confirm);

    if (!y || !first || x.a.length <= p.confirm) return;

    const open = first[0].o;
    const gap = open / y - 1;

    if (Math.abs(gap) < p.gap) return;

    const d = -Math.sign(gap);
    const recovered = (x.c - open) / (y - open);

    if (recovered < p.retrace || recovered >= 0.75) return;
    if (d * (x.c - x.vw) <= 0) return;
    if (d * (x.c - x.prev.c) <= 0) return;

    const order = candidate(x, d, Math.abs(y / x.c - 1), 1.8);

    if (order) state.used = true;
    return order;
  },

  exit(x, p, state, d) {
    const y = previousClose(x.view, x.market.ref);
    const open = x.a[0].o;

    return (y && d * (x.c - y) >= 0) ||
      d * (x.c - open) < 0;
  }
});

const gapGo = strategy({
  market: K150,
  id: 'cx_gap_go',
  name: '코스닥 갭 상승·하락 지속',
  desc: '갭 방향이 시초 범위 돌파 및 거래량 증가로 확인되면 추종',
  start: 550,
  end: 630,

  params: {
    gap: 0.006,
    range: 10,
    volume: 1.2,
    hold: 60,
    arm: 0.008,
    trail: 0.0045
  },

  grid: {
    gap: [0.004, 0.007, 0.01],
    range: [10, 20],
    volume: [1, 1.4],
    hold: [35, 65]
  },

  enter(x, p, state) {
    if (state.used) return;

    const y = previousClose(x.view, x.market.ref);
    const first = opening(x.a, p.range);

    if (!y || !first || x.a.length <= p.range) return;

    const gap = first[0].o / y - 1;
    if (Math.abs(gap) < p.gap) return;
    if (volumeRatio(x.a) < p.volume) return;

    const d = Math.sign(gap);
    const level = d > 0 ? high(first) : low(first);

    if (d * (x.prev.c - level) > 0 ||
        d * (x.c - level) <= 0 ||
        d * (x.c - x.vw) <= 0) return;

    const room = Math.max(
      (high(first) - low(first)) / x.c,
      Math.abs(gap) * 0.5
    );

    const order = candidate(x, d, room);

    if (order) state.used = true;
    return order;
  },

  exit(x, p, state, d) {
    return d * (x.c - x.vw) < 0;
  }
});

const afternoonMomentum = strategy({
  market: K200,
  id: 'cx_first30_last',
  name: '200 첫 30분 → 마감 전 모멘텀',
  desc: '전일 종가부터 09:29까지의 방향이 오후에도 유지될 때 진입',
  start: 885,
  end: 899,

  params: {
    first: 0.005,
    retain: 0.4,
    start: 895,
    hold: 30
  },

  grid: {
    first: [0.003, 0.005, 0.008],
    retain: [0.3, 0.6],
    start: [885, 895, 899]
  },

  enter(x, p, state) {
    if (state.used || x.m < p.start) return;

    const first = opening(x.a, 30);
    const y = previousClose(x.view, x.market.ref);

    if (!first || !y || !continuous(x.a, 15)) return;

    const r = last(first).c / y - 1;
    if (Math.abs(r) < p.first) return;

    const d = Math.sign(r);
    const now = x.c / y - 1;

    if (d * now < Math.abs(r) * p.retain) return;
    if (d * (x.c - x.vw) <= 0) return;

    const order = candidate(
      x, d, volatilityRoom(x.a, 915 - x.m), 1.4
    );

    if (order) state.used = true;
    return order;
  },

  exit(x, p, state, d) {
    return d * (x.c - x.vw) < 0;
  }
});

function lateMomentum(market, suffix, label) {
  return strategy({
    market,
    id: `cx_late_mom_${suffix}`,
    name: `${label} 오후 누적 모멘텀`,
    desc: '시가 이후 누적 방향과 최근 30분 방향이 일치할 때 마감 전 추종',
    start: 870,
    end: 899,

    params: {
      day: 0.006,
      recent: 0.001,
      start: 885,
      hold: 40
    },

    grid: {
      day: [0.004, 0.006, 0.009],
      recent: [0.0005, 0.0015],
      start: [870, 885, 895]
    },

    enter(x, p, state) {
      if (state.used || x.m < p.start) return;
      if (!opening(x.a, 1) || !continuous(x.a, 31)) return;

      const day = x.c / x.a[0].o - 1;
      const recent = x.c / x.a[x.a.length - 31].c - 1;

      if (Math.abs(day) < p.day) return;

      const d = Math.sign(day);

      if (d * recent < p.recent || d * (x.c - x.vw) <= 0) return;

      const order = candidate(
        x, d, volatilityRoom(x.a, 915 - x.m), 1.4
      );

      if (order) state.used = true;
      return order;
    },

    exit(x, p, state, d) {
      if (x.a.length < 11) return false;

      const r = x.c / x.a[x.a.length - 11].c - 1;
      return d * r < -0.002 || d * (x.c - x.vw) < 0;
    }
  });
}

const squeeze = strategy({
  market: K150,
  id: 'cx_squeeze',
  name: '코스닥 변동성 압축 돌파',
  desc: '직전 볼린저밴드가 좁아진 뒤 거래량을 동반한 방향성 확장 매매',
  start: 585,
  end: 870,

  params: {
    width: 0.005,
    volume: 1.6,
    k: 2,
    hold: 35,
    arm: 0.006,
    trail: 0.0035
  },

  grid: {
    width: [0.0035, 0.005, 0.007],
    volume: [1.3, 1.8],
    k: [1.8, 2.2],
    hold: [25, 45]
  },

  enter(x, p) {
    if (!continuous(x.a, 35)) return;

    const prior = x.a.slice(0, -1);
    const bb = last(bollinger(prior, 20, p.k));
    const width = (bb.upper - bb.lower) / bb.middle;

    if (width > p.width || volumeRatio(x.a, 15) < p.volume) return;

    const before = prior.slice(-15);
    let d = 0;

    if (x.c > bb.upper && x.c > high(before) && x.c > x.vw) d = 1;
    if (x.c < bb.lower && x.c < low(before) && x.c < x.vw) d = -1;

    return candidate(x, d, volatilityRoom(x.a, 30));
  },

  exit(x, p, state, d) {
    if (x.a.length < 20) return false;
    const bb = last(bollinger(x.a, 20, p.k));
    return d * (x.c - bb.middle) < 0;
  }
});

const momentumPullback = strategy({
  market: K200,
  id: 'cx_macd_pullback',
  name: '200 MACD 추세 재가속',
  desc: '장중 추세 방향으로 MACD 히스토그램이 다시 전환되는 구간 매매',
  start: 580,
  end: 875,

  params: {
    trend: 0.0015,
    volume: 1,
    hold: 40,
    arm: 0.005,
    trail: 0.003
  },

  grid: {
    trend: [0.001, 0.0015, 0.0025],
    volume: [0.8, 1.2],
    hold: [25, 40, 60]
  },

  enter(x, p) {
    if (!continuous(x.a, 35)) return;
    if (volumeRatio(x.a) < p.volume) return;

    const line = macd(x.a);
    const now = last(line);
    const prev = line[line.length - 2];
    const distance = x.c / x.vw - 1;
    let d = 0;

    if (distance >= p.trend && now.macd > 0 &&
        prev.histogram <= 0 && now.histogram > 0) {
      d = 1;
    }

    if (distance <= -p.trend && now.macd < 0 &&
        prev.histogram >= 0 && now.histogram < 0) {
      d = -1;
    }

    return candidate(x, d, volatilityRoom(x.a, 30));
  },

  exit(x, p, state, d) {
    if (x.a.length < 34) return false;
    const m = last(macd(x.a));

    return d * (x.c - x.vw) < 0 || d * m.macd < 0;
  }
});

module.exports = [
  orb(K200, '200', '200'),
  orb(K150, '150', '코스닥'),
  vwapTrend(K200, '200', '200'),
  vwapTrend(K150, '150', '코스닥'),
  vwapReversion,
  gapFade,
  gapGo,
  afternoonMomentum,
  lateMomentum(K200, '200', '200'),
  lateMomentum(K150, '150', '코스닥'),
  squeeze,
  momentumPullback
];

});
__def("intraday-stats.json", function (module) { module.exports = {
 "at": "2026-12-22T02:09:03.426Z",
 "days": 63,
 "train": [
  "2026-09-18",
  "2026-11-13"
 ],
 "test": [
  "2026-11-16",
  "2026-12-21"
 ],
 "results": [
  {
   "id": "c-orb",
   "name": "시가 범위 돌파",
   "params": {
    "market": "kospi",
    "range": 10,
    "buf": 0.003
   },
   "stranded": 0,
   "train": {
    "days": 37,
    "total": 0.12986023786499445,
    "perDay": 0.0036118879961112233,
    "sharpe": 2.290089567531841,
    "maxDD": -0.07025588819086792,
    "upDays": 0.5945945945945946,
    "trades": 57,
    "perDayTrades": 1.5405405405405406,
    "winRate": 0.42105263157894735,
    "payoff": 1.8386402402082151
   },
   "test": {
    "days": 26,
    "total": 0.04650537646499675,
    "perDay": 0.0020968371579993153,
    "sharpe": 1.2522777867120227,
    "maxDD": -0.1293925110251939,
    "upDays": 0.46153846153846156,
    "trades": 44,
    "perDayTrades": 1.6923076923076923,
    "winRate": 0.3409090909090909,
    "payoff": 2.2206823636759654
   }
  },
  {
   "id": "c-orb-am1",
   "name": "범위 돌파 · 아침 한 번",
   "params": {
    "market": "kospi",
    "range": 10,
    "buf": 0.003
   },
   "stranded": 0,
   "train": {
    "days": 37,
    "total": 0.09523271953499757,
    "perDay": 0.0026676432479176026,
    "sharpe": 2.0503212155142507,
    "maxDD": -0.04952874058061674,
    "upDays": 0.40540540540540543,
    "trades": 32,
    "perDayTrades": 0.8648648648648649,
    "winRate": 0.46875,
    "payoff": 1.6034331679221723
   },
   "test": {
    "days": 26,
    "total": 0.02111309963499841,
    "perDay": 0.0010259229052857648,
    "sharpe": 0.7621481084400819,
    "maxDD": -0.08358117491647254,
    "upDays": 0.34615384615384615,
    "trades": 26,
    "perDayTrades": 1,
    "winRate": 0.34615384615384615,
    "payoff": 2.0828531011520965
   }
  },
  {
   "id": "hold-114800",
   "name": "114800 시가→종가",
   "test": {
    "days": 25,
    "total": 0.019784627607039473,
    "perDay": 0.0011375117004132384,
    "sharpe": 0.6751318871407478,
    "maxDD": -0.11928202131182941,
    "upDays": 0.64,
    "trades": 25,
    "perDayTrades": 1,
    "winRate": 0.64,
    "payoff": 0.6313995371656242
   }
  },
  {
   "id": "cx_first30_last",
   "name": "200 첫 30분 → 마감 전 모멘텀",
   "params": {
    "first": 0.003,
    "retain": 0.3,
    "start": 899,
    "hold": 30
   },
   "stranded": 0,
   "train": {
    "days": 37,
    "total": 0,
    "perDay": 0,
    "sharpe": 0,
    "maxDD": 0,
    "upDays": 0,
    "trades": 0,
    "perDayTrades": 0,
    "winRate": 0,
    "payoff": 0
   },
   "test": {
    "days": 26,
    "total": 0,
    "perDay": 0,
    "sharpe": 0,
    "maxDD": 0,
    "upDays": 0,
    "trades": 0,
    "perDayTrades": 0,
    "winRate": 0,
    "payoff": 0
   }
  },
  {
   "id": "cash",
   "name": "현금",
   "test": {
    "days": 26,
    "total": 0,
    "perDay": 0,
    "sharpe": 0,
    "maxDD": 0,
    "upDays": 0,
    "trades": 0,
    "perDayTrades": 0,
    "winRate": 0,
    "payoff": 0
   }
  },
  {
   "id": "cx_gap_fade",
   "name": "200 시초 갭 되돌림",
   "params": {
    "gap": 0.008,
    "confirm": 5,
    "retrace": 0.3,
    "hold": 30,
    "take": 0.012
   },
   "stranded": 0,
   "train": {
    "days": 37,
    "total": 0.03105472705499923,
    "perDay": 0.0008416664498972343,
    "sharpe": 2.4451138143173816,
    "maxDD": -0.026419695124120013,
    "upDays": 0.16216216216216217,
    "trades": 10,
    "perDayTrades": 0.2702702702702703,
    "winRate": 0.6,
    "payoff": 1.2934162349024099
   },
   "test": {
    "days": 26,
    "total": -0.005208571390000749,
    "perDay": -0.00017976263935319642,
    "sharpe": -0.4372141251968514,
    "maxDD": -0.03688890170000003,
    "upDays": 0.19230769230769232,
    "trades": 11,
    "perDayTrades": 0.4230769230769231,
    "winRate": 0.45454545454545453,
    "payoff": 1.0700015681669934
   }
  },
  {
   "id": "cx_squeeze",
   "name": "코스닥 변동성 압축 돌파",
   "params": {
    "width": 0.0035,
    "volume": 1.8,
    "k": 2.2,
    "hold": 25,
    "arm": 0.006,
    "trail": 0.0035
   },
   "stranded": 0,
   "train": {
    "days": 36,
    "total": -0.020632603275000827,
    "perDay": -0.0005774302641779842,
    "sharpe": -5.2363433438186835,
    "maxDD": -0.020632603275000827,
    "upDays": 0.05555555555555555,
    "trades": 10,
    "perDayTrades": 0.2777777777777778,
    "winRate": 0.2,
    "payoff": 0.5879720931621409
   },
   "test": {
    "days": 26,
    "total": -0.015531932875000432,
    "perDay": -0.0005978663078018036,
    "sharpe": -3.341009679237984,
    "maxDD": -0.0185670631566206,
    "upDays": 0.07692307692307693,
    "trades": 6,
    "perDayTrades": 0.23076923076923078,
    "winRate": 0.3333333333333333,
    "payoff": 0.6600366064923531
   }
  },
  {
   "id": "cx_orb_200",
   "name": "200 시가 범위 돌파",
   "params": {
    "range": 30,
    "buffer": 0.0008,
    "volume": 1.1,
    "hold": 65,
    "arm": 0.006,
    "trail": 0.0035
   },
   "stranded": 0,
   "train": {
    "days": 37,
    "total": 0.0229443282249977,
    "perDay": 0.0006434449390716948,
    "sharpe": 1.30977221749736,
    "maxDD": -0.028103304185862044,
    "upDays": 0.4594594594594595,
    "trades": 33,
    "perDayTrades": 0.8918918918918919,
    "winRate": 0.5757575757575758,
    "payoff": 0.9037889482252757
   },
   "test": {
    "days": 26,
    "total": -0.01585201572500139,
    "perDay": -0.0005847640621098199,
    "sharpe": -1.2047554762089925,
    "maxDD": -0.03448976161000017,
    "upDays": 0.5769230769230769,
    "trades": 25,
    "perDayTrades": 0.9615384615384616,
    "winRate": 0.64,
    "payoff": 0.4503389979927018
   }
  },
  {
   "id": "cx_gap_go",
   "name": "코스닥 갭 상승·하락 지속",
   "params": {
    "gap": 0.007,
    "range": 20,
    "volume": 1,
    "hold": 35,
    "arm": 0.008,
    "trail": 0.0045
   },
   "stranded": 0,
   "train": {
    "days": 36,
    "total": -0.012455443675000732,
    "perDay": -0.0003328792055273564,
    "sharpe": -0.955257140825068,
    "maxDD": -0.023619913100000223,
    "upDays": 0.1388888888888889,
    "trades": 11,
    "perDayTrades": 0.3055555555555556,
    "winRate": 0.45454545454545453,
    "payoff": 0.9329915034727295
   },
   "test": {
    "days": 26,
    "total": -0.03194725462500125,
    "perDay": -0.0012312981762649389,
    "sharpe": -3.3786108692639636,
    "maxDD": -0.0386493700592645,
    "upDays": 0.19230769230769232,
    "trades": 11,
    "perDayTrades": 0.4230769230769231,
    "winRate": 0.45454545454545453,
    "payoff": 0.5098829058359021
   }
  },
  {
   "id": "cx_late_mom_200",
   "name": "200 오후 누적 모멘텀",
   "params": {
    "day": 0.004,
    "recent": 0.0005,
    "start": 895,
    "hold": 40
   },
   "stranded": 0,
   "train": {
    "days": 37,
    "total": -0.026711195330001214,
    "perDay": -0.00072536619230333,
    "sharpe": -3.276790228353337,
    "maxDD": -0.0288700421648862,
    "upDays": 0.10810810810810811,
    "trades": 15,
    "perDayTrades": 0.40540540540540543,
    "winRate": 0.26666666666666666,
    "payoff": 1.1839713474624327
   },
   "test": {
    "days": 26,
    "total": -0.037867759640001,
    "perDay": -0.0014807597717545558,
    "sharpe": -9.763572096283623,
    "maxDD": -0.037867759640001,
    "upDays": 0.11538461538461539,
    "trades": 14,
    "perDayTrades": 0.5384615384615384,
    "winRate": 0.21428571428571427,
    "payoff": 0.31007992000424073
   }
  },
  {
   "id": "cx_late_mom_150",
   "name": "코스닥 오후 누적 모멘텀",
   "params": {
    "day": 0.006,
    "recent": 0.0015,
    "start": 885,
    "hold": 40
   },
   "stranded": 0,
   "train": {
    "days": 36,
    "total": -0.01175212282500171,
    "perDay": -0.0003116464386134221,
    "sharpe": -0.8499361952097542,
    "maxDD": -0.041873690293851795,
    "upDays": 0.2222222222222222,
    "trades": 20,
    "perDayTrades": 0.5555555555555556,
    "winRate": 0.4,
    "payoff": 1.2356951566380217
   },
   "test": {
    "days": 26,
    "total": -0.043058053725001266,
    "perDay": -0.0016792972692465592,
    "sharpe": -5.4062718539606465,
    "maxDD": -0.05770976965000085,
    "upDays": 0.11538461538461539,
    "trades": 14,
    "perDayTrades": 0.5384615384615384,
    "winRate": 0.21428571428571427,
    "payoff": 1.2409997220980742
   }
  },
  {
   "id": "cx_vwap_trend_200",
   "name": "200 VWAP 눌림목",
   "params": {
    "fast": 8,
    "slow": 18,
    "slope": 0.0007,
    "volume": 1.2,
    "hold": 45,
    "arm": 0.005,
    "trail": 0.003
   },
   "stranded": 0,
   "train": {
    "days": 37,
    "total": -0.042042503790002406,
    "perDay": -0.001141423134910976,
    "sharpe": -2.9355226549274493,
    "maxDD": -0.04248507575000138,
    "upDays": 0.13513513513513514,
    "trades": 28,
    "perDayTrades": 0.7567567567567568,
    "winRate": 0.2857142857142857,
    "payoff": 1.3742551668331076
   },
   "test": {
    "days": 26,
    "total": -0.04367537966500157,
    "perDay": -0.0017084833858810834,
    "sharpe": -6.915758893500729,
    "maxDD": -0.04976657258000139,
    "upDays": 0.23076923076923078,
    "trades": 23,
    "perDayTrades": 0.8846153846153846,
    "winRate": 0.30434782608695654,
    "payoff": 0.681157762525552
   }
  },
  {
   "id": "cx_orb_150",
   "name": "코스닥 시가 범위 돌파",
   "params": {
    "range": 30,
    "buffer": 0.0003,
    "volume": 1.1,
    "hold": 65,
    "arm": 0.006,
    "trail": 0.0035
   },
   "stranded": 0,
   "train": {
    "days": 36,
    "total": 0.028247280999997626,
    "perDay": 0.0007997076635365974,
    "sharpe": 1.7672053257233935,
    "maxDD": -0.023523866917796954,
    "upDays": 0.4444444444444444,
    "trades": 28,
    "perDayTrades": 0.7777777777777778,
    "winRate": 0.6071428571428571,
    "payoff": 0.8578129743391745
   },
   "test": {
    "days": 26,
    "total": -0.07103414510000172,
    "perDay": -0.0028011727057416502,
    "sharpe": -5.857696254285497,
    "maxDD": -0.07373685004427588,
    "upDays": 0.38461538461538464,
    "trades": 22,
    "perDayTrades": 0.8461538461538461,
    "winRate": 0.45454545454545453,
    "payoff": 0.39373332586632653
   }
  },
  {
   "id": "c-orb-note",
   "name": "범위 돌파 + 오답노트",
   "params": {
    "market": "kospi",
    "range": 10,
    "buf": 0.003
   },
   "stranded": 0,
   "train": {
    "days": 37,
    "total": 0.2875617755299962,
    "perDay": 0.00707073309734864,
    "sharpe": 5.319225585243127,
    "maxDD": -0.035820206288362244,
    "upDays": 0.5405405405405406,
    "trades": 41,
    "perDayTrades": 1.1081081081081081,
    "winRate": 0.5365853658536586,
    "payoff": 2.1054332462959615
   },
   "test": {
    "days": 26,
    "total": -0.07883795556500273,
    "perDay": -0.0029499723382430208,
    "sharpe": -2.3011911826084455,
    "maxDD": -0.15508421325040223,
    "upDays": 0.3076923076923077,
    "trades": 33,
    "perDayTrades": 1.2692307692307692,
    "winRate": 0.30303030303030304,
    "payoff": 1.5055234623318519
   }
  },
  {
   "id": "cx_macd_pullback",
   "name": "200 MACD 추세 재가속",
   "params": {
    "trend": 0.0015,
    "volume": 1.2,
    "hold": 40,
    "arm": 0.005,
    "trail": 0.003
   },
   "stranded": 0,
   "train": {
    "days": 37,
    "total": -0.09028428779000641,
    "perDay": -0.0025110199745143297,
    "sharpe": -4.274085890193978,
    "maxDD": -0.12828554652931567,
    "upDays": 0.2702702702702703,
    "trades": 84,
    "perDayTrades": 2.27027027027027,
    "winRate": 0.4523809523809524,
    "payoff": 0.7532081268698487
   },
   "test": {
    "days": 26,
    "total": -0.07884934235000518,
    "perDay": -0.0031066851219336278,
    "sharpe": -5.055166629347851,
    "maxDD": -0.09643370280000485,
    "upDays": 0.3076923076923077,
    "trades": 72,
    "perDayTrades": 2.769230769230769,
    "winRate": 0.5,
    "payoff": 0.608805401514583
   }
  },
  {
   "id": "c-pullback",
   "name": "추세 속 눌림 매수",
   "params": {
    "market": "kospi",
    "lo": 40,
    "hi": 70,
    "n": 14
   },
   "stranded": 0,
   "train": {
    "days": 37,
    "total": -0.027099453235006843,
    "perDay": -0.000602612201777591,
    "sharpe": -0.5685680605280629,
    "maxDD": -0.07640270926179493,
    "upDays": 0.40540540540540543,
    "trades": 84,
    "perDayTrades": 2.27027027027027,
    "winRate": 0.39285714285714285,
    "payoff": 1.4189367972432576
   },
   "test": {
    "days": 26,
    "total": -0.08641028152500518,
    "perDay": -0.0033803090220114016,
    "sharpe": -3.9892707468260746,
    "maxDD": -0.11318553017659738,
    "upDays": 0.34615384615384615,
    "trades": 64,
    "perDayTrades": 2.4615384615384617,
    "winRate": 0.359375,
    "payoff": 1.2044184389984967
   }
  },
  {
   "id": "cx_vwap_trend_150",
   "name": "코스닥 VWAP 눌림목",
   "params": {
    "fast": 5,
    "slow": 26,
    "slope": 0.0007,
    "volume": 1.2,
    "hold": 45,
    "arm": 0.005,
    "trail": 0.003
   },
   "stranded": 0,
   "train": {
    "days": 36,
    "total": -0.023212979225002872,
    "perDay": -0.0006394246995073744,
    "sharpe": -1.999775348484304,
    "maxDD": -0.034949929768582244,
    "upDays": 0.19444444444444445,
    "trades": 25,
    "perDayTrades": 0.6944444444444444,
    "winRate": 0.44,
    "payoff": 0.8867479242741708
   },
   "test": {
    "days": 26,
    "total": -0.08902117332500203,
    "perDay": -0.0035574538407028757,
    "sharpe": -8.478176967881325,
    "maxDD": -0.08902117332500203,
    "upDays": 0.11538461538461539,
    "trades": 25,
    "perDayTrades": 0.9615384615384616,
    "winRate": 0.28,
    "payoff": 0.6889191769116537
   }
  },
  {
   "id": "hold-251340",
   "name": "251340 시가→종가",
   "test": {
    "days": 25,
    "total": -0.10409547796529095,
    "perDay": -0.0038433140336219165,
    "sharpe": -1.8521006899867805,
    "maxDD": -0.1750611810213637,
    "upDays": 0.36,
    "trades": 25,
    "perDayTrades": 1,
    "winRate": 0.36,
    "payoff": 1.2539074131756718
   }
  },
  {
   "id": "cx_vwap_reversion",
   "name": "200 VWAP 과매도·과매수 회귀",
   "params": {
    "distance": 0.0035,
    "rsiLevel": 25,
    "slopeMax": 0.0006,
    "hold": 35,
    "take": 0.008
   },
   "stranded": 0,
   "train": {
    "days": 37,
    "total": -0.1036978364050124,
    "perDay": -0.0029260945500894507,
    "sharpe": -6.156324100909675,
    "maxDD": -0.11136946419536675,
    "upDays": 0.3783783783783784,
    "trades": 158,
    "perDayTrades": 4.27027027027027,
    "winRate": 0.34810126582278483,
    "payoff": 1.1253475083641276
   },
   "test": {
    "days": 26,
    "total": -0.11140452786500665,
    "perDay": -0.004483676334863433,
    "sharpe": -7.184049999098867,
    "maxDD": -0.12984691261500603,
    "upDays": 0.23076923076923078,
    "trades": 109,
    "perDayTrades": 4.1923076923076925,
    "winRate": 0.28440366972477066,
    "payoff": 1.3417232686143412
   }
  },
  {
   "id": "c-lasthalf",
   "name": "장중 모멘텀(오후)",
   "params": {
    "market": "kospi",
    "at": "0930",
    "enter": "1400",
    "min": 0
   },
   "stranded": 0,
   "train": {
    "days": 37,
    "total": -0.03157167127000193,
    "perDay": -0.0008072750186326322,
    "sharpe": -1.1726672641689266,
    "maxDD": -0.1032847039261161,
    "upDays": 0.5405405405405406,
    "trades": 42,
    "perDayTrades": 1.135135135135135,
    "winRate": 0.5476190476190477,
    "payoff": 0.6779625224977609
   },
   "test": {
    "days": 26,
    "total": -0.12094698714500174,
    "perDay": -0.004876520309575796,
    "sharpe": -6.5703161746303405,
    "maxDD": -0.15615151603014832,
    "upDays": 0.38461538461538464,
    "trades": 30,
    "perDayTrades": 1.1538461538461537,
    "winRate": 0.36666666666666664,
    "payoff": 0.5923886264225441
   }
  },
  {
   "id": "hold-233740",
   "name": "233740 시가→종가",
   "test": {
    "days": 25,
    "total": -0.12283217957953518,
    "perDay": -0.0033228088827647363,
    "sharpe": -0.8522319521896644,
    "maxDD": -0.23151070109847294,
    "upDays": 0.44,
    "trades": 25,
    "perDayTrades": 1,
    "winRate": 0.44,
    "payoff": 1.077318533132714
   }
  },
  {
   "id": "c-ema",
   "name": "이동평균 교차",
   "params": {
    "market": "kospi",
    "fast": 9,
    "slow": 45,
    "gap": 0.003
   },
   "stranded": 0,
   "train": {
    "days": 37,
    "total": -0.2928056983400157,
    "perDay": -0.009084637761087169,
    "sharpe": -6.562170888873804,
    "maxDD": -0.29870241126501074,
    "upDays": 0.21621621621621623,
    "trades": 243,
    "perDayTrades": 6.5675675675675675,
    "winRate": 0.23868312757201646,
    "payoff": 1.8374476246945652
   },
   "test": {
    "days": 26,
    "total": -0.1409042886400136,
    "perDay": -0.005623611236344878,
    "sharpe": -4.43153426492655,
    "maxDD": -0.15894383416501134,
    "upDays": 0.38461538461538464,
    "trades": 187,
    "perDayTrades": 7.1923076923076925,
    "winRate": 0.23529411764705882,
    "payoff": 2.36947580981202
   }
  },
  {
   "id": "c-vwap",
   "name": "VWAP 추세",
   "params": {
    "market": "kospi",
    "band": 0.004,
    "warm": 30
   },
   "stranded": 0,
   "train": {
    "days": 37,
    "total": -0.16100982905501082,
    "perDay": -0.0044107297419452955,
    "sharpe": -2.726056066461795,
    "maxDD": -0.23566661265673927,
    "upDays": 0.35135135135135137,
    "trades": 166,
    "perDayTrades": 4.486486486486487,
    "winRate": 0.22289156626506024,
    "payoff": 2.494535558464942
   },
   "test": {
    "days": 26,
    "total": -0.14590970880501108,
    "perDay": -0.005687134310846476,
    "sharpe": -3.327881290830591,
    "maxDD": -0.18681943709565396,
    "upDays": 0.3076923076923077,
    "trades": 158,
    "perDayTrades": 6.076923076923077,
    "winRate": 0.14556962025316456,
    "payoff": 4.23337674237435
   }
  },
  {
   "id": "hold-122630",
   "name": "122630 시가→종가",
   "test": {
    "days": 24,
    "total": -0.1901946153787305,
    "perDay": -0.007326075351776855,
    "sharpe": -2.187208735897599,
    "maxDD": -0.246421471964559,
    "upDays": 0.3333333333333333,
    "trades": 24,
    "perDayTrades": 1,
    "winRate": 0.3333333333333333,
    "payoff": 1.3950496739533529
   }
  }
 ]
}; });
__def("intraday-strategies", function (module, exports, require, __dirname) {
'use strict';
// 단타 가상 장부에서 돌리는 전략. Claude·Codex 후보를 research/intraday-harness.js로 시험해 params를 고른다.
// 규칙을 고치면 이미 쌓인 기록과 섞이므로 새 id로 추가한다.
// 파일 검사(fs) 없이 불러온다: 폰 엔진(묶은 core.js)에서도 같은 코드가 돈다.
const load = (f) => { try { return require('./' + f); } catch (e) { if (e.code === 'MODULE_NOT_FOUND' && String(e.message).includes(f)) return []; throw e; } };
const sets = [['intraday-set-claude', 'Claude'], ['intraday-set-codex', 'Codex']]
  .flatMap(([f, by]) => load(f).map((s) => ({ ...s, by })));
let stats = null;
try { stats = require('./intraday-stats.json'); } catch { /* 아직 시험 전 */ }
const PICKS = null;   // 시험 결과가 쌓이면 고른다. null이면 모두 돌린다.
module.exports = sets.filter((s) => !PICKS || PICKS.includes(s.id)).map((s) => {
  const r = stats?.results.find((x) => x.id === s.id);
  return { ...s, params: { ...s.params, ...(r?.params || {}) }, test: r ? { ...r.test, from: stats.test[0], to: stats.test[1] } : null };
});

});
__def("intraday", function (module, exports, require, __dirname) {
'use strict';
// 단타 장부 하나. 1분봉이 끝날 때마다 onBar(t, bars)를 부른다. 위험 규칙은 docs/TRADING-SPEC.md.
// 체결 모델(백테스트·실시간 같음): t 봉 종가에서 난 매수 신호는 한 봉 건너 t+2분 봉 시가에 체결한다.
//   실시간 서버가 t 봉이 끝난 것을 알게 되는 때는 t+1분 봉이 이미 시작된 뒤이므로, 그 시가는 쓸 수 없다.
// 가격은 호가 1칸 불리하게, 수수료는 매수·매도 각각. 손절·하루 손실 한도는 봉 안에서(저가) 검사한다.

const RISK = {
  entryFrom: '0905', entryTo: '1500', flatAt: '1515',
  stop: 0.015, dayLoss: 0.03, maxTrades: 20, cooldown: 3, staleMin: 3, delay: 2,
};
const FEE = 0.00015;
const tick = (p) => (p >= 2000 ? 5 : 1);
// 호가 단위 경계(2,000원)를 지키는 한 칸 위·아래 가격
const up = (p) => { const s = tick(p), b = Math.ceil(p / s - 1e-9) * s; return b + tick(b); };
const down = (p) => { const s = tick(p), b = Math.floor(p / s + 1e-9) * s; return Math.max(b - (b > 2000 ? 5 : 1), 1); };
const mins = (t) => +t.slice(0, 2) * 60 + +t.slice(2, 4);
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}`;
// 저장·복원할 장부 상태(전략 객체와 지난 자료는 빼고)
const KEYS = ['day', 'cash', 'pos', 'pending', 'state', 'dayStart', 'halted', 'roundTrips', 'lastExit', 'lastSeen', 'fills', 'trades', 'errors', 'lastError', 'stranded'];

class IntradayBook {
  constructor({ strategy, params = {}, cash = 1e7, risk = {}, fee = FEE }) {
    this.strategy = strategy;
    this.params = { ...(strategy.params || {}), ...params };
    this.risk = { ...RISK, ...(strategy.risk || {}), ...risk };
    this.fee = fee;
    this.cash = cash;
    this.pos = null;          // { code, qty, entry, entryT, peak, cost }
    this.trades = [];         // 끝난 왕복 매매
    this.fills = [];          // 체결 기록(차트 표시용)
  }
  snapshot() { return JSON.parse(JSON.stringify(Object.fromEntries(KEYS.map((k) => [k, this[k] ?? null])))); }
  restore(s) { for (const k of KEYS) if (s[k] !== undefined) this[k] = s[k] ?? (k === 'pending' ? undefined : s[k]); return this; }
  equity(prices) { return this.cash + (this.pos ? this.pos.qty * (prices[this.pos.code] ?? this.pos.entry) : 0); }

  startDay(day, { prev = {}, daily = {} } = {}, prices = {}) {
    if (this.pos) throw new Error('지난 거래일 보유가 정리되지 않았습니다.');
    Object.assign(this, { day, prev, daily, state: {}, pending: undefined, halted: false, roundTrips: 0, lastExit: {}, lastSeen: {}, stranded: null });
    this.dayStart = this.equity(prices);
  }
  setContext({ prev = {}, daily = {} } = {}) { Object.assign(this, { prev, daily }); }
  get floor() { return this.dayStart * (1 - this.risk.dayLoss); }

  #buy(code, price, t, why) {
    const px = up(price);
    const qty = Math.floor(this.cash / (px * (1 + this.fee)));
    if (qty <= 0) return;
    this.cash -= qty * px * (1 + this.fee);
    this.pos = { code, qty, entry: px, entryT: t, peak: px, cost: qty * px * (1 + this.fee) };
    this.fills.push({ day: this.day, t, side: 'buy', code, qty, price: px, why });
  }
  #sell(price, t, why) {
    const p = this.pos, px = down(price);
    const got = p.qty * px * (1 - this.fee);
    this.cash += got;
    this.trades.push({ day: this.day, code: p.code, in: p.entryT, out: t, entry: p.entry, exit: px, qty: p.qty, pnl: got - p.cost, why });
    this.fills.push({ day: this.day, t, side: 'sell', code: p.code, qty: p.qty, price: px, why });
    this.lastExit[p.code] = t;
    this.roundTrips++;
    this.pos = null;
    if (this.cash <= this.floor) this.halted = true;   // 실현 손실로 한도에 닿음 → 이 봉의 종목 바꾸기 매수도 막힌다
  }

  // bars[code]: 오늘 그 종목 봉 배열(마지막이 방금 끝난 t 봉, 없을 수도 있음)
  // allowEntry=false: 이 봉을 늦게 받아(실시간 데이터 지연) 새로 살 수 없다. 파는 것은 된다.
  onBar(t, bars, { allowEntry = true } = {}) {
    const last = {}, seenBefore = { ...this.lastSeen };
    for (const [code, arr] of Object.entries(bars)) {
      const b = arr[arr.length - 1];
      if (b) { last[code] = b; if (b.t === t) this.lastSeen[code] = t; }
    }
    const nowBar = (code) => (last[code]?.t === t && last[code].v > 0 ? last[code] : null);   // 거래가 없던 봉에서는 체결하지 않는다
    const now = mins(t);

    // 1) 미리 낸 주문을 체결할 때가 됐으면 이 봉 시가에
    if (this.pending && now >= this.pending.at) {
      const want = this.pending;
      if (this.pos && want.code !== this.pos.code) {
        const b = nowBar(this.pos.code);
        if (b) this.#sell(b.o, t, want.why || '신호');
      }
      if (!this.pos) {
        this.pending = undefined;
        const b = want.code && nowBar(want.code);
        const gap = seenBefore[want.code] ? now - mins(seenBefore[want.code]) : Infinity;   // 이 봉 전에 자료가 끊겨 있었나
        if (b && allowEntry && now - want.signal <= this.risk.delay + 1 && gap <= this.risk.staleMin && this.#mayEnter(want.code, t)) {
          this.#buy(want.code, b.o, t, want.why || '신호');
        }
      }
    }

    // 2) 손절과 하루 손실 한도(봉 안 저가로). 먼저 닿는 쪽 가격에, 시가가 이미 아래면 시가에 판다.
    if (this.pos) {
      const b = nowBar(this.pos.code);
      if (b) {
        const p = this.pos, stopPx = p.entry * (1 - this.risk.stop);
        const dayPx = (this.floor - this.cash) / (p.qty * (1 - this.fee));
        const trigger = Math.max(stopPx, dayPx);
        if (b.l <= trigger) {
          const dayHit = dayPx >= stopPx;
          this.#sell(Math.min(b.o, trigger), t, dayHit ? '하루 손실 한도' : '손절');
          if (dayHit) this.halted = true;
        } else p.peak = Math.max(p.peak, b.h);
      }
    }

    // 3) 하루 손실 한도(평가 기준, 위에서 못 잡은 경우)
    const prices = Object.fromEntries(Object.entries(last).map(([c, b]) => [c, b.c]));
    if (!this.halted && this.equity(prices) <= this.floor) this.halted = true;
    // 파는 주문은 지연 없이 다음 봉 시가에(보유를 줄이는 쪽은 늦출 이유가 없다)
    const sellOrder = (why) => { if (this.pos && this.pending?.code !== null) this.pending = { code: null, why, signal: now, at: now + 1 }; };

    // 4) 장 마감 전 정리 / 한도로 멈춘 날
    if (t >= this.risk.flatAt) return sellOrder('장 마감 전 정리');
    if (this.halted) { if (this.pending?.code) this.pending = undefined; return sellOrder('하루 손실 한도'); }

    // 5) 전략
    let want;
    try {
      want = this.strategy.decide({ t, day: this.day, bars, prev: this.prev, daily: this.daily,
        pos: this.pos ? { ...this.pos } : null, params: this.params }, this.state);
    } catch (e) { want = undefined; this.errors = (this.errors || 0) + 1; this.lastError = e.message; }
    if (want === undefined) return;
    if (want === null) return sellOrder('신호');
    if (!want || !want.code) return;
    if (this.pos && this.pos.code === want.code) { if (this.pending?.code === null) this.pending = undefined; return; }
    if (!allowEntry || !this.#mayEnter(want.code, hhmm(now + this.risk.delay))) return this.pos ? sellOrder('신호') : undefined;
    if (this.pending?.code === want.code) return;   // 같은 주문이 이미 기다리는 중
    this.pending = { code: want.code, why: want.why, signal: now, at: now + this.risk.delay };
  }

  #mayEnter(code, t) {
    const r = this.risk, nt = mins(t);
    if (this.halted || this.roundTrips >= r.maxTrades) return false;
    if (nt < mins(r.entryFrom) || nt > mins(r.entryTo)) return false;
    if (this.lastExit[code] && nt - mins(this.lastExit[code]) < r.cooldown) return false;
    return true;
  }

  // 그날 자료가 끝났는데 들고 있으면 마지막 종가에 판다. 15:15 전에 자료가 끊긴 경우는 stranded로 표시한다(시험 보고에 센다).
  endDay(bars) {
    this.pending = undefined;
    if (this.pos) {
      const arr = bars[this.pos.code] || [], b = arr[arr.length - 1];
      if (!b || b.t < this.risk.flatAt) this.stranded = { code: this.pos.code, last: b ? b.t : null };
      this.#sell(b ? b.c : this.pos.entry, b ? b.t : '1530', this.stranded ? '자료 끊김 정리' : '장 마감');
    }
    return this.cash;
  }
}

// 시각 합집합 순서로 진행한다. from 이후 봉만 새로 넣는다(실시간 이어 돌리기). close: 그날 마감 처리까지.
function feed(book, dayBars, { from = '', close = false, allowEntry = () => true } = {}) {
  const times = [...new Set(Object.values(dayBars).flatMap((a) => a.map((b) => b.t)))].sort();
  const idx = Object.fromEntries(Object.keys(dayBars).map((c) => [c, 0]));
  const grown = Object.fromEntries(Object.keys(dayBars).map((c) => [c, []]));
  let lastT = from;
  for (const t of times) {
    for (const c of Object.keys(dayBars)) {
      const a = dayBars[c];
      while (idx[c] < a.length && a[idx[c]].t <= t) grown[c].push(a[idx[c]++]);
    }
    if (t <= from) continue;
    book.onBar(t, grown, { allowEntry: allowEntry(t) });
    lastT = t;
  }
  if (close) book.endDay(grown);
  return lastT;
}

// 하루 시뮬레이션(백테스트): dayBars[code] = 그날 전체 봉.
function runDay(book, day, dayBars, ctx = {}, close = true) {
  book.startDay(day, ctx);
  feed(book, dayBars, { close });
  return book.cash;
}

module.exports = { IntradayBook, runDay, feed, RISK, FEE, tick, up, down, mins, hhmm };

});
__def("kis-engine", function (module, exports, require, __dirname) {
'use strict';
// 한투 모의계좌로 운용한다. 보유·현금·체결은 항상 증권사 조회 결과를 따르고, 목표와의 차이만 주문한다.
const { Engine, CODES, nameOf, OPEN, CLOSE } = require('./engine');
const S = require('./strategy');
const M = require('./market');
const STALE_MS = 180e3;     // 이 시간 안에 체결되지 않으면 취소
const SETTLE_MS = 50e3;     // 주문 뒤 이 시간은 다음 주문을 내지 않음
const UNKNOWN_MS = 600e3;   // 조회에 안 보이는 주문·체결을 기다리는 시간
const MAX_ROUNDS = 6, MAX_LIQ_ROUNDS = 20;   // 하루 주문 차수 제한
const limitPrice = (side, p, urgent) => side === 'buy' ? Math.ceil(p * 1.005 / 5) * 5 : Math.floor(p * (urgent ? 0.98 : 0.995) / 5) * 5;

class KisEngine extends Engine {
  constructor({ broker, ...rest }) {
    super(rest);
    this.broker = broker;
    this.brokerName = '한국투자증권 모의계좌';
    this.s.reasons ||= {};
    this.s.rounds ||= { date: null, n: 0 };
    this.s.lastSentAt ||= 0;
    this.s.intents ||= [];
  }

  // 같은 오류는 한 시간에 한 번만 기록한다(폰 알림이 쏟아지지 않게). 화면의 최근 오류는 매번 갱신된다.
  fail(msg) {
    this.s.lastError = msg;
    this.fails ||= new Map();
    for (const [k, at] of this.fails) if (this.now() - at >= 3600e3) this.fails.delete(k);
    if (this.fails.has(msg)) return;
    this.fails.set(msg, this.now());
    this.log('error', msg);
  }
  // 일시적인 연결 실패는 세 번 이어질 때부터 기록한다.
  softFail(msg) {
    this.misses = (this.misses || 0) + 1;
    if (this.misses >= 3) this.fail(msg); else this.s.lastError = msg;
  }

  async _tick() {
    try {
      const today = M.dayKst(this.now());
      // 주문내역을 잔고보다 먼저 읽는다. 반대로 하면 그 사이 체결분이 잔고에 빠져 중복 주문할 수 있다.
      const orders = await this.broker.orders(today);
      const waiting = await this.cancelOpen(orders);
      const bal = await this.broker.balance();
      const settled = this.reconcile(orders, bal, today);
      let bars = null, err = null;
      try { bars = await this.fetchAll(CODES, 30); this.validate(bars); } catch (e) { bars = null; err = e; }
      const prices = {};
      for (const c of CODES) prices[c] = bal.holdings.find((h) => h.code === c)?.price || await this.broker.price(c);
      if (bars && CODES.some((c) => Math.abs(prices[c] / bars[c].at(-1).close - 1) > 0.05)) { bars = null; err = new Error('시세가 두 곳에서 다름'); }
      this.sync(bars, orders, bal, prices, today);
      if (err) this.softFail('시세 확인 실패: ' + err.message);
      this.save(this.s);
      if (!waiting && settled) await this.trade(today, Boolean(bars));
      if (!err) this.misses = 0;
      this.save(this.s);
    } catch (e) {
      this.softFail('한투 처리 실패: ' + e.message);
      this.save(this.s);
    }
  }

  // 관찰만: 잔고·체결을 읽어 화면을 맞추고 주문·취소는 하지 않는다(다른 곳에서 매매하는 동안 폰이 보기만 할 때).
  async observe() {
    try {
      const today = M.dayKst(this.now());
      const orders = await this.broker.orders(today);
      const bal = await this.broker.balance();
      const prices = {};
      for (const c of CODES) prices[c] = bal.holdings.find((h) => h.code === c)?.price || await this.broker.price(c);
      this.sync(null, orders, bal, prices, today);
      this.misses = 0;
    } catch (e) { this.softFail('한투 조회 실패: ' + e.message); }
    this.save(this.s);
  }

  // 오래된 미체결과, 정지 상태의 미체결을 취소한다. 주문 시간이 아니어도 한다. 미체결이 있으면 true.
  async cancelOpen(orders) {
    const open = orders.filter((o) => o.open && CODES.includes(o.code));
    for (const o of open) {
      const s = this.s, stopped = s.status !== 'running' && !(s.liquidate && o.side === 'sell');
      if (!stopped && this.now() - Date.parse(o.at) < STALE_MS) continue;
      try {
        await this.broker.cancel(o);
        this.log('warn', `${nameOf(o.code)} 미체결 주문을 취소했습니다.`);
      } catch (e) { this.log('warn', `${nameOf(o.code)} 주문 취소 실패(이미 체결됐을 수 있음): ${e.message}`); }
    }
    return open.length > 0;
  }

  // 새 주문을 내도 되는지: 보낸 주문이 모두 내역에 보이고, 체결분이 잔고에 반영됐고, 직전 점검과 내역이 같아야 한다.
  reconcile(orders, bal, today) {
    const s = this.s, now = this.now();
    const known = new Set(s.intents.map((i) => i.id).filter(Boolean));
    s.intents = s.intents.filter((i) => {
      const hit = orders.find((o) => i.id ? o.id === i.id : !known.has(o.id) && !s.reasons[`${today}-${o.id}`] &&
        o.code === i.code && o.side === i.side && o.qty === i.qty && Date.parse(o.at) >= i.at - 60e3);
      if (hit) { s.reasons[`${today}-${hit.id}`] = i.reason; known.add(hit.id); return false; }
      if (now - i.at < UNKNOWN_MS) return true;
      this.log('warn', `${nameOf(i.code)} 주문이 내역에 없어 접수되지 않은 것으로 봅니다.`);
      return false;
    });
    const held = (c) => bal.holdings.find((h) => h.code === c)?.qty || 0;
    const net = (c) => orders.reduce((n, o) => o.code === c ? n + (o.side === 'buy' ? o.filled : -o.filled) : n, 0);
    const rebase = () => { s.base = { date: today, qty: Object.fromEntries(CODES.map((c) => [c, held(c) - net(c)])) }; s.mismatchAt = null; };
    if (s.base?.date !== today) rebase();
    let matched = CODES.every((c) => held(c) === s.base.qty[c] + net(c));
    if (matched) s.mismatchAt = null;
    else if (!s.mismatchAt) s.mismatchAt = now;
    else if (now - s.mismatchAt >= UNKNOWN_MS) { this.log('warn', '체결 내역과 잔고가 계속 달라 잔고를 기준으로 맞췄습니다.'); rebase(); matched = true; }
    const sig = today + orders.map((o) => `${o.id}:${o.filled}:${o.remain}:${o.open}`).join();
    const same = this.sig === sig;
    this.sig = sig;
    return same && matched && s.intents.length === 0;
  }

  sync(bars, orders, bal, prices, today) {
    const s = this.s;
    s.cash = bal.cash;
    s.holdings = Object.fromEntries(bal.holdings.filter((h) => CODES.includes(h.code)).map((h) => [h.code, { qty: h.qty, avgPrice: h.avgPrice }]));
    s.prices = prices;
    if (bars) s.marketDate = bars[CODES[0]].at(-1).date;
    s.lastCheckAt = M.isoKst(this.now());
    s.lastError = null;
    if (!s.synced) {
      s.synced = true; s.initialCash = s.peak = Math.round(this.equity());
      this.log('info', '한국투자증권 모의계좌에 연결했습니다.');
    }
    for (const o of [...orders].reverse()) {
      if (!o.filled || !CODES.includes(o.code)) continue;
      const id = `${today}-${o.id}`;
      const t = { id, at: o.at, code: o.code, name: nameOf(o.code), side: o.side, qty: o.filled, price: Math.round(o.avgPrice), fee: null, reason: s.reasons[id] || '' };
      const i = s.trades.findIndex((x) => x.id === id);
      if (i >= 0) s.trades[i] = t; else s.trades.unshift(t);
    }
    s.trades.length = Math.min(s.trades.length, 500);
    if (s.marketDate === today) this.checkRisk();
    if (s.marketDate) this.recordEquity();
  }

  wants() {
    const s = this.s;
    if (s.liquidate) return 'liquidate';
    return s.status === 'running' && s.breaches === 0 && s.lastWeek !== M.mondayOf(M.dayKst(this.now())) ? 'weekly' : null;
  }

  async trade(today, quotesOk) {
    // 외부 시세가 끊기거나 늦어도 정지 상태의 전량 매도는 증권사 시세만으로 진행한다.
    const m = M.minuteKst(this.now()), w = M.weekday(today);
    const sellOnly = this.s.liquidate && w >= 1 && w <= 5 && m >= OPEN && m <= CLOSE;
    if (!(quotesOk && this.canTrade()) && !sellOnly) return;
    const want = this.wants();
    if (!want || this.now() - this.s.lastSentAt < SETTLE_MS) return;

    const plan = want === 'liquidate' ? this.liquidationOrders() : this.weeklyOrders();
    // 매도가 있으면 매도만 먼저 내고, 매수는 체결을 확인한 다음 차례에 다시 계산한다.
    const sells = plan.filter((o) => o.side === 'sell');
    let cash = this.s.cash;
    const batch = (sells.length ? sells : plan).map((o) => {
      const price = limitPrice(o.side, this.s.prices[o.code], want === 'liquidate');
      const qty = o.side === 'buy' ? Math.min(o.qty, S.affordable(cash, price)) : o.qty;
      if (o.side === 'buy') cash -= qty * price * 1.0002;
      return { ...o, qty, price };
    }).filter((o) => o.qty > 0);
    if (!batch.length) {
      if (want === 'liquidate') { this.s.liquidate = null; this.log('warn', '전량 매도를 마쳤습니다.'); }
      else { this.s.lastWeek = M.mondayOf(today); this.log('info', '이번 주 리밸런싱을 마쳤습니다.'); }
      return;
    }
    const rounds = this.s.rounds.date === today ? this.s.rounds.n : 0;
    if (rounds >= (want === 'liquidate' ? MAX_LIQ_ROUNDS : MAX_ROUNDS)) return this.fail('주문이 반복해서 체결되지 않아 오늘은 더 주문하지 않습니다.');
    this.s.rounds = { date: today, n: rounds + 1 };
    for (const o of batch) {
      if (this.wants() !== want) return;   // 그 사이 긴급정지 등이 눌렸으면 중단
      const key = this.now() + o.code;
      this.s.lastSentAt = this.now();
      this.s.intents.push({ key, id: null, code: o.code, side: o.side, qty: o.qty, at: this.now(), reason: o.reason });
      this.save(this.s);   // 보내기 전에 기록한다. 저장에 실패하면 예외가 나서 주문하지 않는다
      // await 사이에 사용자 조작이 this.s를 바꿀 수 있어 매번 다시 찾는다
      const intent = () => this.s.intents.find((i) => i.key === key);
      try {
        const id = await this.broker.order({ side: o.side, code: o.code, qty: o.qty, price: o.price }, () => this.wants() === want);
        intent().id = id;
        this.log('info', `${nameOf(o.code)} ${o.qty}주 ${o.side === 'buy' ? '매수' : '매도'} 주문`);
      } catch (e) {
        if (!e.definite) throw e;   // 접수 여부를 모르면 내역에서 확인될 때까지 새 주문을 막는다
        this.s.intents = this.s.intents.filter((i) => i.key !== key);
        this.fail(`${nameOf(o.code)} 주문 거절: ${e.message}`);
      }
    }
    const keys = Object.keys(this.s.reasons);
    for (const k of keys.slice(0, Math.max(0, keys.length - 200))) delete this.s.reasons[k];
  }
}
module.exports = { KisEngine };

});
__def("kis", function (module, exports, require, __dirname) {
'use strict';
// 한국투자증권 Open API. 모의투자 서버 전용(실전 주소와 실전 거래 ID는 넣지 않는다).
const HOST = 'https://openapivts.koreainvestment.com:29443';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const plainId = (v) => String(v).replace(/^0+/, '');
// definite: 증권사가 분명히 거절했거나 보내지 않은 경우. 그 외 실패는 접수됐을 수도 있다.
const definite = (msg) => Object.assign(new Error(msg), { definite: true });
const num = (v, what) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isFinite(n)) throw new Error(`한투 응답에 ${what} 값이 없습니다.`);
  return n;
};

class Kis {
  constructor({ appKey, appSecret, account, token = null }, { host = HOST, gapMs = 1100, onToken = () => {} } = {}) {
    Object.assign(this, { appKey, appSecret, account, token, host, gapMs, onToken });
    this.last = 0;
  }
  // 모의투자는 호출 제한이 낮아 간격을 둔다.
  async #request(path, init, guard) {
    const wait = this.last + this.gapMs - Date.now();
    if (wait > 0) await sleep(wait);
    if (guard && !guard()) throw definite('정지되어 주문을 보내지 않았습니다.');
    this.last = Date.now();
    let r, body;
    try { r = await fetch(this.host + path, { ...init, signal: AbortSignal.timeout(15000) }); } catch { throw new Error('한투 서버에 연결할 수 없습니다.'); }
    try { body = await r.json(); } catch { throw new Error(`한투 응답을 읽을 수 없습니다(${r.status}).`); }
    if (!r.ok || (body.rt_cd !== undefined && body.rt_cd !== '0')) {
      const code = body.error_code || body.msg_cd || r.status;
      if (['EGW00121', 'EGW00123'].includes(code)) this.token = null;   // 만료된 토큰은 다음에 새로 받는다
      const msg = `한투 오류 ${code}: ${(body.error_description || body.msg1 || '알 수 없는 오류').trim()}`;
      throw body.rt_cd || body.error_code ? definite(msg) : new Error(msg);
    }
    return { body, more: ['M', 'F'].includes(r.headers.get('tr_cont')) };
  }
  // 토큰은 1분에 한 번만 발급되므로 만료 10분 전까지 다시 쓴다.
  async login() {
    if (this.token && this.token.expires - 6e5 > Date.now()) return;
    const { body } = await this.#request('/oauth2/tokenP', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant_type: 'client_credentials', appkey: this.appKey, appsecret: this.appSecret }),
    });
    if (!body.access_token || !(body.expires_in > 0)) throw new Error('한투 토큰을 받지 못했습니다.');
    this.token = { value: body.access_token, expires: Date.now() + body.expires_in * 1000 };
    this.onToken(this.token);
  }
  #headers(trId, cont) {
    return { 'Content-Type': 'application/json', authorization: `Bearer ${this.token.value}`,
      appkey: this.appKey, appsecret: this.appSecret, tr_id: trId, custtype: 'P', tr_cont: cont };
  }
  async #get(path, trId, params, cont = '') {
    await this.login();
    return this.#request(`${path}?${new URLSearchParams(params)}`, { headers: this.#headers(trId, cont) });
  }
  async #post(path, trId, body, guard) {
    await this.login();
    return (await this.#request(path, { method: 'POST', headers: this.#headers(trId, ''), body: JSON.stringify(body) }, guard)).body;
  }
  get #acct() { return { CANO: this.account.slice(0, 8), ACNT_PRDT_CD: this.account.slice(8) }; }
  async price(code) {
    const { body } = await this.#get('/uapi/domestic-stock/v1/quotations/inquire-price', 'FHKST01010100',
      { FID_COND_MRKT_DIV_CODE: 'J', FID_INPUT_ISCD: code });
    return num(body.output?.stck_prpr, '현재가');
  }
  // 지난 날짜 1분봉. hour(HHMMSS)부터 거슬러 최대 120개를 시간 오름차순으로 돌려준다.
  async minutes(code, day, hour = '153000') {
    const d = day.replace(/-/g, '');
    const { body } = await this.#get('/uapi/domestic-stock/v1/quotations/inquire-time-dailychartprice', 'FHKST03010230', {
      FID_COND_MRKT_DIV_CODE: 'J', FID_INPUT_ISCD: code, FID_INPUT_HOUR_1: hour,
      FID_INPUT_DATE_1: d, FID_PW_DATA_INCU_YN: 'N', FID_FAKE_TICK_INCU_YN: '' });
    return (body.output2 || []).filter((r) => r.stck_bsop_date === d && /^\d{6}$/.test(r.stck_cntg_hour || ''))
      .map((r) => ({ t: r.stck_cntg_hour.slice(0, 4), o: num(r.stck_oprc, '시가'), h: num(r.stck_hgpr, '고가'),
        l: num(r.stck_lwpr, '저가'), c: num(r.stck_prpr, '종가'), v: num(r.cntg_vol, '거래량') })).reverse();
  }
  async balance() {
    const { body, more } = await this.#get('/uapi/domestic-stock/v1/trading/inquire-balance', 'VTTC8434R', {
      ...this.#acct, AFHR_FLPR_YN: 'N', OFL_YN: '', INQR_DVSN: '02',
      UNPR_DVSN: '01', FUND_STTL_ICLD_YN: 'N', FNCG_AMT_AUTO_RDPT_YN: 'N', PRCS_DVSN: '00', CTX_AREA_FK100: '', CTX_AREA_NK100: '' });
    if (more) throw new Error('보유 종목이 너무 많아 잔고를 다 읽지 못했습니다. 자동투자 전용 계좌를 쓰세요.');
    const sum = body.output2?.[0];
    return {
      cash: num(sum?.prvs_rcdl_excc_amt, 'D+2 예수금'), total: num(sum?.tot_evlu_amt, '총평가금액'),
      holdings: (body.output1 || []).map((h) => ({ code: h.pdno, name: h.prdt_name, qty: num(h.hldg_qty, '보유수량'),
        avgPrice: num(h.pchs_avg_pric, '매입가'), price: num(h.prpr, '현재가') })).filter((h) => h.qty > 0),
    };
  }
  // 하루치 주문 내역. day: YYYY-MM-DD
  async orders(day) {
    const d = day.replace(/-/g, ''), out = [];
    let fk = '', nk = '', cont = '';
    for (let page = 0; page < 10; page++) {
      const { body, more } = await this.#get('/uapi/domestic-stock/v1/trading/inquire-daily-ccld', 'VTTC0081R', {
        ...this.#acct, INQR_STRT_DT: d, INQR_END_DT: d, SLL_BUY_DVSN_CD: '00', PDNO: '', CCLD_DVSN: '00', INQR_DVSN: '00', INQR_DVSN_3: '00',
        ORD_GNO_BRNO: '', ODNO: '', INQR_DVSN_1: '', CTX_AREA_FK100: fk, CTX_AREA_NK100: nk, EXCG_ID_DVSN_CD: 'KRX' }, cont);
      for (const o of body.output1 || []) {
        const t = String(o.ord_tmd).padStart(6, '0'), remain = num(o.rmn_qty, '잔여수량');
        out.push({ id: plainId(o.odno), rawId: o.odno, branch: o.ord_gno_brno, code: o.pdno, side: o.sll_buy_dvsn_cd === '01' ? 'sell' : 'buy', qty: num(o.ord_qty, '주문수량'),
          filled: num(o.tot_ccld_qty, '체결수량'), avgPrice: num(o.avg_prvs, '체결가'), remain, open: remain > 0 && o.cncl_yn !== 'Y',
          at: `${day}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}+09:00` });
      }
      if (!more) return out;
      fk = body.ctx_area_fk100; nk = body.ctx_area_nk100; cont = 'N';
    }
    throw new Error('오늘 주문이 너무 많아 다 읽지 못했습니다.');
  }
  // 지정가 주문. 자동 재시도하지 않는다(중복 주문 방지). guard는 전송 직전에 다시 확인한다.
  async order({ side, code, qty, price }, guard) {
    if (!Number.isInteger(qty) || qty <= 0 || !Number.isInteger(price) || price <= 0) throw definite('잘못된 주문');
    const body = await this.#post('/uapi/domestic-stock/v1/trading/order-cash', side === 'sell' ? 'VTTC0011U' : 'VTTC0012U', {
      ...this.#acct, PDNO: code, ORD_DVSN: '00', ORD_QTY: String(qty), ORD_UNPR: String(price), EXCG_ID_DVSN_CD: 'KRX', SLL_TYPE: side === 'sell' ? '01' : '', CNDT_PRIC: '' }, guard);
    if (!body.output?.ODNO) throw new Error('주문번호를 받지 못했습니다.');
    return plainId(body.output.ODNO);
  }
  cancel(o) {
    return this.#post('/uapi/domestic-stock/v1/trading/order-rvsecncl', 'VTTC0013U', {
      ...this.#acct, KRX_FWDG_ORD_ORGNO: o.branch, ORGN_ODNO: o.rawId, ORD_DVSN: '00', RVSE_CNCL_DVSN_CD: '02', ORD_QTY: '0', ORD_UNPR: '0', QTY_ALL_ORD_YN: 'Y', EXCG_ID_DVSN_CD: 'KRX' });
  }
}
module.exports = { Kis };

});
__def("lab-core", function (module, exports, require, __dirname) {
'use strict';
// 전략 비교용 가상 매매의 공통 계산. 백테스트(research/harness.js)와 실제 비교(server/lab.js)가 같은 함수를 쓴다.
// 신호는 전날까지 끝난 일봉만 보고, 체결은 그날 시가로 한다.
const GAIN_TAX = 0.154;   // 국내주식형 외 ETF(레버리지·인버스·해외·채권·원자재)의 매매차익 과세
const BAND = 0.05;        // 목표와 5%p 넘게 벌어질 때만 매매
const P = (name, taxed = true, cost = 0.0005) => ({ name, taxed, cost });
const PRODUCTS = {
  '069500': P('KODEX 200', false), '122630': P('KODEX 레버리지'), '114800': P('KODEX 인버스'), '252670': P('KODEX 200선물인버스2X'),
  '229200': P('KODEX 코스닥150', false), '233740': P('KODEX 코스닥150레버리지'), '251340': P('KODEX 코스닥150선물인버스'),
  '143850': P('TIGER 미국S&P500선물(H)', true, 0.001), '133690': P('TIGER 미국나스닥100'), '379800': P('KODEX 미국S&P500'), '379810': P('KODEX 미국나스닥100'),
  '360750': P('TIGER 미국S&P500'), '418660': P('TIGER 미국나스닥100레버리지(합성)', true, 0.001), '409820': P('KODEX 미국나스닥100레버리지(합성 H)', true, 0.001),
  '225040': P('TIGER 미국S&P500레버리지(합성 H)', true, 0.001), '381180': P('TIGER 미국필라델피아반도체나스닥'), '390390': P('KODEX 미국반도체'),
  '091160': P('KODEX 반도체', false), '488080': P('TIGER 반도체TOP10레버리지'), '494310': P('KODEX 반도체레버리지'),
  '305720': P('KODEX 2차전지산업', false), '462330': P('KODEX 2차전지산업레버리지'), '091170': P('KODEX 은행', false, 0.001), '117700': P('KODEX 건설', false, 0.001),
  '214980': P('KODEX 단기채권PLUS'), '091180': P('KODEX 자동차', false, 0.001),
  '102780': P('KODEX 삼성그룹', false, 0.001), '132030': P('KODEX 골드선물(H)', true, 0.001), '411060': P('ACE KRX금현물'), '261240': P('KODEX 미국달러선물', true, 0.001),
  '138230': P('KIWOOM 미국달러선물', true, 0.002), '153130': P('KODEX 단기채권', true, 0.001), '357870': P('TIGER CD금리투자KIS(합성)'), '305080': P('TIGER 미국채10년선물', true, 0.001),
};
const newBook = (cash) => ({ cash, holdings: {} });
const valueOf = (b, price) => Object.entries(b.holdings).reduce((v, [c, h]) => v + h.qty * price(c), b.cash);
function weightsOf(b, price) {
  const eq = valueOf(b, price);
  return Object.fromEntries(Object.entries(b.holdings).map(([c, h]) => [c, h.qty * price(c) / eq]));
}
function checkTarget(t, codes) {
  if (!t || typeof t !== 'object') throw new Error('목표 비중 오류');
  let sum = 0;
  for (const [c, w] of Object.entries(t)) {
    if (!codes.includes(c) || !Number.isFinite(w) || w < 0) throw new Error(`목표 비중 오류 ${c}=${w}`);
    sum += w;
  }
  if (sum > 1 + 1e-6) throw new Error(`비중 합계 초과 ${sum}`);
}
// 매매 여부와 수량은 전날 종가(last)로 정하고 체결만 그날 시가(open)로 한다. 시가를 미리 아는 것처럼 계산하지 않기 위해서다.
// 시가가 없으면(거래정지) 그 종목은 건드리지 않는다. 체결 목록을 돌려준다.
function rebalance(b, target, open, last) {
  const eq = valueOf(b, last), fills = [];
  const plan = [...new Set([...Object.keys(b.holdings), ...Object.keys(target)])].filter((c) => open(c) > 0).map((code) => {
    const w = target[code] || 0, held = b.holdings[code]?.qty || 0, cur = held * last(code) / eq;
    return { code, w, held, cur };
  }).filter((x) => (x.w === 0 ? x.held > 0 : Math.abs(x.w - x.cur) > BAND));
  for (const x of plan.filter((y) => y.w < y.cur)) {
    const { taxed, cost } = PRODUCTS[x.code], h = b.holdings[x.code], price = open(x.code);
    const qty = x.w === 0 ? x.held : Math.min(x.held, Math.floor((x.cur - x.w) * eq / last(x.code)));
    if (!(x.w === 0 ? qty > 0 : qty >= 1)) continue;   // 병합으로 1주 미만이 남아도 전량 매도는 한다
    const gain = qty * (price * (1 - cost) - h.avg), fee = qty * price * cost + (taxed ? Math.max(0, gain) * GAIN_TAX : 0);
    b.cash += qty * price - fee; h.qty -= qty;
    if (!h.qty) delete b.holdings[x.code];
    fills.push({ code: x.code, side: 'sell', qty, price, fee: Math.round(fee), profit: Math.round(qty * (price - h.avg) - fee) });
  }
  for (const x of plan.filter((y) => y.w > y.cur)) {
    const price = open(x.code), unit = price * (1 + PRODUCTS[x.code].cost);
    const qty = Math.floor(Math.min((x.w - x.cur) * eq / (last(x.code) * (1 + PRODUCTS[x.code].cost)), b.cash / unit));
    if (qty < 1) continue;
    const h = b.holdings[x.code] || (b.holdings[x.code] = { qty: 0, avg: 0 });
    h.avg = (h.avg * h.qty + qty * unit) / (h.qty + qty); h.qty += qty; b.cash -= qty * unit;
    fills.push({ code: x.code, side: 'buy', qty, price, fee: Math.round(qty * price * PRODUCTS[x.code].cost) });
  }
  return fills;
}
module.exports = { PRODUCTS, BAND, newBook, valueOf, weightsOf, checkTarget, rebalance };

});
__def("lab-set-claude", function (module, exports, require, __dirname) {
'use strict';
const ma = (b, n) => b.slice(-n).reduce((s, x) => s + x.c, 0) / n, L = (b) => b[b.length - 1];
const mom = (b, n) => L(b).c / b[b.length - 1 - n].c - 1;
const vol = (b, n) => { const r = []; for (let i = b.length - n; i < b.length; i++) r.push(Math.log(b[i].c / b[i - 1].c)); const m = r.reduce((a, x) => a + x, 0) / n; return Math.sqrt(r.reduce((a, x) => a + (x - m) ** 2, 0) / n * 245); };
const hi = (b, n) => Math.max(...b.slice(-n - 1, -1).map((x) => x.c)), lo = (b, n) => Math.min(...b.slice(-n - 1, -1).map((x) => x.c));
const has = (ctx, c) => (ctx.weights[c] || 0) > 0;
module.exports = [
  { id: 'c-trend', name: '추세 레버리지', codes: ['122630', '233740'], lookback: 20, idea: '코스피·코스닥 레버리지를 반씩, 5일 평균이 20일 평균보다 높을 때만 보유', risk: '오르내림이 반복되는 횡보장에서 손실이 쌓임',
    target: (h) => Object.fromEntries(['122630', '233740'].map((c) => [c, ma(h[c], 5) > ma(h[c], 20) ? .495 : 0])) },
  { id: 'c-donchian', name: '신고가 돌파', codes: ['122630', '233740'], lookback: 25, idea: '20일 신고가를 넘으면 사고 10일 신저가를 깨면 팖(터틀 방식)', risk: '돌파 직후 되돌림',
    target: (h, x) => Object.fromEntries(['122630', '233740'].map((c) => [c, (has(x, c) ? L(h[c]).c >= lo(h[c], 10) : L(h[c]).c > hi(h[c], 20)) ? .495 : 0])) },
  { id: 'c-rotate', name: '강한 시장 갈아타기', codes: ['069500', '229200', '133690', '091160', '091170', '132030'], lookback: 125, idea: '최근 3개월 가장 많이 오른 2개를 보유, 3위 밖으로 밀리면 교체. 오르는 것이 없으면 현금', risk: '주도주가 급히 바뀔 때',
    target(h, x) { const r = this.codes.map((c) => [c, mom(h[c], 60)]).filter((a) => a[1] > 0).sort((a, b) => b[1] - a[1]).map((a) => a[0]); const keep = r.slice(0, 3).filter((c) => has(x, c)).slice(0, 2); for (const c of r) if (keep.length < 2 && !keep.includes(c)) keep.push(c); return Object.fromEntries(keep.map((c) => [c, .495])); } },
  { id: 'c-voltgt', name: '변동성 조절 레버리지', codes: ['122630'], lookback: 61, idea: '60일 평균 위에서만 레버리지를 보유하되, 흔들림이 클수록 비중을 줄임(목표 변동성 연 30%)', risk: '급락 첫날',
    target: (h) => ({ '122630': L(h['122630']).c > ma(h['122630'], 60) ? Math.min(.99, .30 / vol(h['122630'], 20)) : 0 }) },
  { id: 'c-dip', name: '상승장 눌림목', codes: ['069500', '122630'], lookback: 200, idea: '200일 평균 위 상승장에서 3일 연속 내리면 레버리지를 사고 5일 평균을 회복하면 팖', risk: '상승장이 끝나는 첫 하락',
    target(h, x) { const k = h['069500'], b = h['122630']; if (L(k).c < ma(k, 200)) return {}; const dn = [1, 2, 3].every((i) => k.at(-i).c < k.at(-i - 1).c); return (has(x, '122630') ? L(b).c < ma(b, 5) : dn) ? { '122630': .99 } : {}; } },
  { id: 'c-updown', name: '상승·하락 양방향', codes: ['069500', '122630', '114800'], lookback: 60, idea: '20일 평균이 60일 평균보다 높으면 레버리지, 낮고 가격도 20일 아래면 인버스', risk: '급락 뒤 급반등(인버스 손실)',
    target(h) { const k = h['069500']; return ma(k, 20) > ma(k, 60) ? { '122630': .99 } : L(k).c < ma(k, 20) ? { '114800': .99 } : {}; } },
  { id: 'c-semi', name: '반도체·나스닥 추세', codes: ['091160', '133690'], lookback: 60, idea: '반도체와 나스닥100을 각각 20일>60일 평균일 때 보유, 한쪽만 좋으면 그쪽에 전부', risk: '두 시장이 함께 꺾일 때',
    target(h) { const on = this.codes.filter((c) => ma(h[c], 20) > ma(h[c], 60)); return Object.fromEntries(on.map((c) => [c, .99 / on.length])); } },
  { id: 'c-levrot', name: '레버리지 갈아타기', codes: ['122630', '233740', '225040', '133690'], lookback: 61, idea: '국내·미국 레버리지와 나스닥100 중 최근 1·3개월 상승폭을 흔들림으로 나눈 점수가 1위인 것에 집중. 보유 중인 것이 2위 안이면 그대로 두고, 모두 마이너스면 현금', risk: '한 종목 집중이라 급락에 약함',
    target(h, x) { const s = (c) => mom(h[c], 20) + mom(h[c], 60); const r = this.codes.map((c) => [c, s(c) / vol(h[c], 60)]).filter((a) => a[1] > 0).sort((a, b) => b[1] - a[1]).map((a) => a[0]); const c = r.slice(0, 2).find((q) => has(x, q)) || r[0]; return c ? { [c]: .99 } : {}; } },
];

});
__def("lab-set-codex", function (module, exports, require, __dirname) {
'use strict';

/*
 * Codex ETF 전략 실험실
 *
 * 모든 신호는 직전 거래일까지 확정된 수정주가로 계산한다.
 * 주문은 다음 한국 거래일 시가에 체결되는 것을 전제로 한다.
 * 미국 현물 종가, 당일 시가, 장중 데이터는 참조하지 않는다.
 * 현금은 반환하지 않은 잔여 비중이다.
 * 주간 점검은 ctx.day 기준 5거래일 간격이다.
 */

const K = '069500';       // KODEX 200
const KL = '122630';      // KODEX 레버리지
const KI = '114800';      // KODEX 인버스
const Q = '229200';       // KODEX 코스닥150
const QL = '233740';      // KODEX 코스닥150레버리지
const US = '379800';      // KODEX 미국S&P500
const NQ = '379810';      // KODEX 미국나스닥100
const SEMI = '091160';    // KODEX 반도체
const BANK = '091170';    // KODEX 은행
const AUTO = '091180';    // KODEX 자동차
const BOND = '214980';    // KODEX 단기채권PLUS
const GOLD = '132030';    // KODEX 골드선물(H)
const USD = '261240';     // KODEX 미국달러선물

function close(a, offset = 0) {
  return a[a.length - 1 - offset].c;
}

function sma(a, n, offset = 0) {
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += close(a, offset + i);
  }
  return sum / n;
}

function ret(a, n, offset = 0) {
  return close(a, offset) / close(a, offset + n) - 1;
}

function highestClose(a, n, offset = 1) {
  let value = -Infinity;
  for (let i = 0; i < n; i++) {
    value = Math.max(value, close(a, offset + i));
  }
  return value;
}

function lowestClose(a, n, offset = 1) {
  let value = Infinity;
  for (let i = 0; i < n; i++) {
    value = Math.min(value, close(a, offset + i));
  }
  return value;
}

// 일간 로그수익률의 표본표준편차를 연율화한다.
function vol(a, n) {
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const r = Math.log(close(a, i) / close(a, i + 1));
    sum += r;
    sumSq += r * r;
  }
  return Math.sqrt(
    252 * Math.max(0, (sumSq - sum * sum / n) / (n - 1))
  );
}

// 고정된 최근 100거래일 구간에서 초기화한 Wilder RSI.
function rsi(a, n) {
  const start = Math.max(0, a.length - 101);
  let gain = 0;
  let loss = 0;

  for (let i = start + 1; i <= start + n; i++) {
    const d = a[i].c - a[i - 1].c;
    gain += Math.max(d, 0);
    loss += Math.max(-d, 0);
  }

  gain /= n;
  loss /= n;

  for (let i = start + n + 1; i < a.length; i++) {
    const d = a[i].c - a[i - 1].c;
    gain = (gain * (n - 1) + Math.max(d, 0)) / n;
    loss = (loss * (n - 1) + Math.max(-d, 0)) / n;
  }

  if (gain + loss === 0) return 50;
  return 100 * gain / (gain + loss);
}

function weight(ctx, code) {
  const w = ctx.weights[code];
  return Number.isFinite(w) && w > 0 ? w : 0;
}

function holding(ctx, code) {
  return weight(ctx, code) > 0;
}

function one(code, w = 1) {
  return w > 0 ? { [code]: Math.min(1, w) } : {};
}

// 주간 점검 사이에는 실제 보유 비중을 그대로 반환한다.
// 목표 비중으로 매일 복원하는 숨은 리밸런싱을 피한다.
function keep(ctx, codes) {
  const out = {};
  let total = 0;

  for (const code of codes) {
    const w = weight(ctx, code);
    if (w > 0) {
      out[code] = w;
      total += w;
    }
  }

  if (total > 1) {
    for (const code of Object.keys(out)) {
      out[code] /= total;
    }
  }

  return out;
}

function weekly(ctx) {
  return ctx.day % 5 === 0;
}

function rank(codes, score) {
  return codes
    .map((code, index) => ({ code, index, score: score(code) }))
    .filter(x => Number.isFinite(x.score))
    .sort((a, b) => (b.score - a.score) || (a.index - b.index));
}

function add(out, code, w) {
  if (w > 0) out[code] = (out[code] || 0) + w;
}

function momentum(a) {
  return (ret(a, 21) + ret(a, 63) + ret(a, 126)) / 3;
}

// 종가 기준 돈치안 채널. 신호일 종가를 비교 채널에서 제외한다.
function breakout(a, invested) {
  return invested
    ? close(a) >= lowestClose(a, 10, 1)
    : close(a) > highestClose(a, 20, 1);
}

const dualCodes = [K, Q, US, NQ, BOND];
const sectorCodes = [SEMI, BANK, AUTO, BOND];
const countryCodes = [K, KL, US, NQ, USD];
const defenseCodes = [K, KL, GOLD, USD, BOND];
const ensembleCodes = [K, KL, Q, QL, US, NQ, GOLD, BOND];

module.exports = [
  {
    id: 'x-turtle',
    name: '코스피 돌파포',
    idea: '코스피200이 직전 20일 종가 최고치를 돌파하면 레버리지에 전액 진입하고 직전 10일 종가 최저치를 깨면 현금화한다. 큰 추세가 작은 실패를 보상한다는 가설이다.',
    risk: '박스권의 반복적인 거짓 돌파와 급락 갭에서 연속 손실이 발생한다.',
    codes: [K, KL],
    lookback: 21,

    target(h, ctx) {
      return breakout(h[K], holding(ctx, KL)) ? one(KL) : {};
    }
  },

  {
    id: 'x-dual',
    name: '한미 강자독식',
    idea: '매주 한국 대형주·코스닥·미국 대형주·나스닥의 3개월 수익률을 비교해 1등에 집중한다. 1등도 단기채 수익률을 넘지 못하면 단기채로 이동한다.',
    risk: '직전 승자가 급반전하거나 시장별 시차 때문에 순위가 뒤집히면 비싸게 사고 싸게 팔 수 있다.',
    codes: dualCodes,
    lookback: 64,

    target(h, ctx) {
      if (!weekly(ctx)) return keep(ctx, dualCodes);

      const winner = rank([K, Q, US, NQ], c => ret(h[c], 63))[0];

      return winner && winner.score > ret(h[BOND], 63)
        ? one(winner.code)
        : one(BOND);
    }
  },

  {
    id: 'x-vol30',
    name: '변동성 가속기',
    idea: '코스피200이 100일선 위에 있을 때 레버리지 ETF의 20일 실현변동성에 맞춰 연 30% 위험을 목표로 매일 비중을 조절한다. 조용한 상승장에는 집중하고 변동성이 커지면 노출을 줄인다.',
    risk: '저변동성 직후 폭락하면 최대 비중으로 손실을 맞고 이후 반등에서는 비중이 작아진다.',
    codes: [K, KL],
    lookback: 100,

    target(h, ctx) {
      if (close(h[K]) <= sma(h[K], 100)) return {};

      const sigma = vol(h[KL], 20);
      if (!Number.isFinite(sigma)) return {};

      const exposure = sigma > 0 ? Math.min(1, 0.30 / sigma) : 1;
      return one(KL, exposure);
    }
  },

  {
    id: 'x-rsi2',
    name: '코스닥 낙폭사냥',
    idea: '코스닥150이 200일선 위에서 2일 RSI가 10 미만으로 내려가면 코스닥 레버리지를 매수한다. 5일선을 회복하거나 장기 상승 추세가 깨지면 전량 매도한다.',
    risk: '상승장이 하락장으로 전환되는 초기에 일시적 과매도로 오인해 큰 손실을 입을 수 있다.',
    codes: [Q, QL],
    lookback: 200,

    target(h, ctx) {
      const a = h[Q];
      const p = close(a);

      if (p <= sma(a, 200)) return {};

      if (holding(ctx, QL)) {
        return p > sma(a, 5) ? {} : one(QL);
      }

      return rsi(a, 2) < 10 && p <= sma(a, 5)
        ? one(QL)
        : {};
    }
  },

  {
    id: 'x-regime',
    name: '황소와 곰',
    idea: '코스피200의 종가·20일선·60일선이 상승 순서로 정렬되면 레버리지, 하락 순서로 정렬되면 인버스에 투자한다. 방향이 불분명하면 현금으로 쉰다.',
    risk: '급격한 V자 반등에서는 레버리지 손절 직후 인버스까지 손실을 볼 수 있다.',
    codes: [K, KL, KI],
    lookback: 60,

    target(h, ctx) {
      const a = h[K];
      const p = close(a);
      const fast = sma(a, 20);
      const slow = sma(a, 60);

      if (p > fast && fast > slow) return one(KL);
      if (p < fast && fast < slow) return one(KI);
      return {};
    }
  },

  {
    id: 'x-sector',
    name: '주도업종 쌍두마차',
    idea: '매주 반도체·은행·자동차의 1개월 및 3개월 평균 수익률을 비교한다. 60일선 위에 있는 상위 두 업종에 각각 50%를 배정하고 빈자리는 단기채로 채운다.',
    risk: '선택한 세 업종이 동시에 약세이거나 다른 업종이 시장을 주도하면 장기간 뒤처진다.',
    codes: sectorCodes,
    lookback: 64,

    target(h, ctx) {
      if (!weekly(ctx)) return keep(ctx, sectorCodes);

      const eligible = [SEMI, BANK, AUTO].filter(
        c => close(h[c]) > sma(h[c], 60)
      );

      const picks = rank(
        eligible,
        c => (ret(h[c], 21) + ret(h[c], 63)) / 2
      ).slice(0, 2);

      const out = {};
      for (const pick of picks) add(out, pick.code, 0.5);
      add(out, BOND, (2 - picks.length) * 0.5);

      return out;
    }
  },

  {
    id: 'x-country',
    name: '한미 상대강도',
    idea: '매주 코스피200과 미국S&P500의 원화 가격비율을 60일 평균과 비교해 우세한 국가를 고른다. 한국 우위에는 레버리지, 미국 우위에는 나스닥을 사용하되 선택한 국가의 지수가 100일선 아래면 달러선물로 이동한다.',
    risk: '환율 급반전과 성장주 급락, 한국 레버리지의 비대칭 노출 때문에 국가 선택이 맞아도 손실이 날 수 있다.',
    codes: countryCodes,
    lookback: 100,

    target(h, ctx) {
      if (!weekly(ctx)) return keep(ctx, countryCodes);

      const kr = h[K];
      const us = h[US];

      let ratioSum = 0;
      for (let i = 0; i < 60; i++) {
        ratioSum += close(kr, i) / close(us, i);
      }

      const koreaLeads = close(kr) / close(us) > ratioSum / 60;

      if (koreaLeads) {
        return close(kr) > sma(kr, 100) ? one(KL) : one(USD);
      }

      return close(us) > sma(us, 100) ? one(NQ) : one(USD);
    }
  },

  {
    id: 'x-defense',
    name: '공격과 피난처',
    idea: '코스피200이 60일선 위이고 최근 1개월 수익률이 양수이면 레버리지에 집중한다. 매주 조건을 확인해 약세에는 금·달러·단기채 중 최근 3개월 최강 자산으로 피한다.',
    risk: '주식과 금·달러가 함께 하락하거나 방어자산의 단기 급등이 끝날 때 피해가 커진다.',
    codes: defenseCodes,
    lookback: 64,

    target(h, ctx) {
      if (!weekly(ctx)) return keep(ctx, defenseCodes);

      const a = h[K];

      if (close(a) > sma(a, 60) && ret(a, 21) > 0) {
        return one(KL);
      }

      const winner = rank(
        [GOLD, USD, BOND],
        c => ret(h[c], 63)
      )[0];

      return winner && winner.score > 0 ? one(winner.code) : {};
    }
  },

  {
    id: 'x-pair',
    name: '한미 격차 되감기',
    idea: '한국과 미국이 모두 200일선 위일 때 두 시장의 가격비율이 20일 평균에서 2표준편차 이상 벗어나면 상대적으로 뒤처진 시장을 매수한다. 비율이 평균으로 복귀하면 현금화한다.',
    risk: '국가별 실적과 환율의 구조적 차이로 가격비율이 한 방향으로 계속 벌어지면 패자에 오래 묶인다.',
    codes: [K, US],
    lookback: 200,

    target(h, ctx) {
      const a = h[K];
      const b = h[US];

      if (close(a) <= sma(a, 200) || close(b) <= sma(b, 200)) {
        return {};
      }

      let sum = 0;
      let sumSq = 0;

      for (let i = 0; i < 20; i++) {
        const x = Math.log(close(a, i) / close(b, i));
        sum += x;
        sumSq += x * x;
      }

      const mean = sum / 20;
      const sd = Math.sqrt(Math.max(0, sumSq / 20 - mean * mean));

      if (!(sd > 0)) return {};

      const z = (Math.log(close(a) / close(b)) - mean) / sd;

      if (holding(ctx, K)) return z < 0 ? one(K) : {};
      if (holding(ctx, US)) return z > 0 ? one(US) : {};

      if (z <= -2) return one(K);
      if (z >= 2) return one(US);

      return {};
    }
  },

  {
    id: 'x-ensemble',
    name: '세 개의 엔진',
    idea: '매주 자금을 한국 추세·코스닥 추세·한미 다기간 모멘텀에 3등분한다. 두 추세 엔진은 각각 레버리지로 공격하고 신호가 약하면 금이나 단기채로 후퇴한다.',
    risk: '세 엔진이 동시에 주식 위험에 노출되면 분산 효과가 사라지고 레버리지 손실이 겹친다.',
    codes: ensembleCodes,
    lookback: 127,

    target(h, ctx) {
      if (!weekly(ctx)) return keep(ctx, ensembleCodes);

      const out = {};
      const unit = 1 / 3;

      // 엔진 1: 한국 대형주 중기 추세
      const krTrend = sma(h[K], 20) > sma(h[K], 100);
      add(out, krTrend ? KL : BOND, unit);

      // 엔진 2: 코스닥 가격 추세와 금의 절대 모멘텀
      if (close(h[Q]) > sma(h[Q], 60)) {
        add(out, QL, unit);
      } else {
        add(out, ret(h[GOLD], 63) > 0 ? GOLD : BOND, unit);
      }

      // 엔진 3: 1·3·6개월 다기간 상대 모멘텀
      const winner = rank(
        [K, Q, US, NQ],
        c => momentum(h[c])
      )[0];

      add(
        out,
        winner && winner.score > momentum(h[BOND])
          ? winner.code
          : BOND,
        unit
      );

      return out;
    }
  }
];

});
__def("lab-stats.json", function (module) { module.exports = {
 "c-trend": {
  "period": "2016.01~2026.12",
  "cagr": 0.10655426004088508,
  "dd": -0.47463363987924645,
  "trades": 31.55095184770437,
  "baseCagr": 0.1351488736938442,
  "baseDd": -0.33880901753255277
 },
 "c-donchian": {
  "period": "2016.01~2026.12",
  "cagr": 0.07615424930164316,
  "dd": -0.5817773164196213,
  "trades": 23.547120418848166,
  "baseCagr": 0.13580544796949612,
  "baseDd": -0.3397261422852249
 },
 "c-rotate": {
  "period": "2016.04~2026.12",
  "cagr": 0.10400997195178685,
  "dd": -0.5475624984764975,
  "trades": 41.019786910197865,
  "baseCagr": 0.1328817110079834,
  "baseDd": -0.3260226760395206
 },
 "c-voltgt": {
  "period": "2014.12~2026.12",
  "cagr": 0.10463138922921988,
  "dd": -0.4931322707172857,
  "trades": 26.925825110581833,
  "baseCagr": 0.11639963622394967,
  "baseDd": -0.338108580999815
 },
 "c-dip": {
  "period": "2015.07~2026.12",
  "cagr": -0.044786099643375876,
  "dd": -0.5239395620775831,
  "trades": 11.725,
  "baseCagr": 0.12187301604058476,
  "baseDd": -0.3382603028406832
 },
 "c-updown": {
  "period": "2014.12~2026.12",
  "cagr": 0.0766942633932064,
  "dd": -0.7691488443423886,
  "trades": 18.583333333333332,
  "baseCagr": 0.11620479676916218,
  "baseDd": -0.3388011198445309
 },
 "c-semi": {
  "period": "2014.12~2026.12",
  "cagr": 0.1374462924344042,
  "dd": -0.41213961793207776,
  "trades": 14,
  "baseCagr": 0.11620479676916218,
  "baseDd": -0.3388011198445309
 },
 "c-levrot": {
  "period": "2016.03~2026.12",
  "cagr": 0.2330272621202063,
  "dd": -0.4722521040044504,
  "trades": 18.9461713419257,
  "baseCagr": 0.12956825950150996,
  "baseDd": -0.33904858882767097
 },
 "x-turtle": {
  "period": "2014.11~2026.12",
  "cagr": 0.12393185756258052,
  "dd": -0.6499025130301878,
  "trades": 10.198053037932192,
  "baseCagr": 0.1169923617200106,
  "baseDd": -0.3387407642342305
 },
 "x-dual": {
  "period": "2021.07~2026.12",
  "cagr": 0.12598260716676823,
  "dd": -0.5244179254496395,
  "trades": 24.077269317329332,
  "baseCagr": 0.11788813200206483,
  "baseDd": -0.31189990756022423
 },
 "x-vol30": {
  "period": "2015.03~2026.12",
  "cagr": 0.16622922967993992,
  "dd": -0.30570828610714507,
  "trades": 21.881034482758622,
  "baseCagr": 0.11674461005338932,
  "baseDd": -0.3386563110759815
 },
 "x-rsi2": {
  "period": "2016.10~2026.12",
  "cagr": -0.0192089474264876,
  "dd": -0.5357637439848089,
  "trades": 10.490196078431373,
  "baseCagr": 0.13239337888008995,
  "baseDd": -0.3392428835918714
 },
 "x-regime": {
  "period": "2014.12~2026.12",
  "cagr": 0.04997639324814784,
  "dd": -0.6631529703608126,
  "trades": 33.666666666666664,
  "baseCagr": 0.11620479676916218,
  "baseDd": -0.3388011198445309
 },
 "x-sector": {
  "period": "2015.06~2026.12",
  "cagr": 0.10449367691787725,
  "dd": -0.28056522861946687,
  "trades": 39.32098765432099,
  "baseCagr": 0.11841433923867184,
  "baseDd": -0.33900280872192845
 },
 "x-country": {
  "period": "2021.09~2026.12",
  "cagr": 0.30413780181810557,
  "dd": -0.5265919664225598,
  "trades": 15.678488820354664,
  "baseCagr": 0.11914355740277749,
  "baseDd": -0.3139709189768658
 },
 "x-defense": {
  "period": "2017.03~2026.12",
  "cagr": 0.12349212059404291,
  "dd": -0.6623326096903617,
  "trades": 25.086026017624842,
  "baseCagr": 0.1266631592566363,
  "baseDd": -0.3387582989003477
 },
 "x-pair": {
  "period": "2022.01~2026.12",
  "cagr": 0.028775572112708536,
  "dd": -0.29945576647277716,
  "trades": 9.415204678362572,
  "baseCagr": 0.148442000771716,
  "baseDd": -0.31141558259761637
 },
 "x-ensemble": {
  "period": "2021.10~2026.12",
  "cagr": 0.2253222634594334,
  "dd": -0.45584178077853776,
  "trades": 45.14173228346457,
  "baseCagr": 0.12995700976925084,
  "baseDd": -0.31403698455935336
 }
}; });
__def("lab-strategies", function (module, exports, require, __dirname) {
'use strict';
// 앱에서 가상으로 돌리는 투자법. Claude와 Codex가 따로 만든 후보를 research/harness.js로 겨뤄 고른 것이다.
// id를 바꾸거나 규칙을 고치면 이미 쌓인 기록과 섞이므로, 고칠 때는 새 id로 추가한다.
const claude = require('./lab-set-claude'), codex = require('./lab-set-codex'), stats = require('./lab-stats.json');
const PICKS = ['x-vol30', 'c-levrot', 'x-country', 'x-ensemble', 'c-trend'];
module.exports = PICKS.map((id) => {
  const s = [...claude, ...codex].find((x) => x.id === id);
  return { ...s, by: id.startsWith('x-') ? 'Codex' : 'Claude', test: stats[id] || null };
});

});
__def("lab", function (module, exports, require, __dirname) {
'use strict';
// 여러 투자법을 같은 날 같은 가상 금액으로 돌려 비교한다. 증권사에는 접속하지도 주문하지도 않는다.
// 매일 전날까지의 일봉으로 목표를 정하고, 그날 시가로 체결한 것으로 계산한다.
const M = require('./market'), L = require('./lab-core');
const { parseDaily } = require('./chart');
const CAL = '069500', CASH = 1e7;
const OPEN = 9 * 60, FILL_AT = OPEN + 30;   // 거래가 뜸한 상품도 시가가 생긴 뒤 체결
const GIVE_UP = 15 * 60 + 40;               // 이때까지 시세가 없으면 거래정지로 본다
const BASE = { id: 'base', name: '지금 방식', idea: '국장과 미장을 반씩 사서 계속 보유하고 비중이 벌어지면 맞춤', risk: '시장이 내리면 그대로 함께 내림',
  codes: ['069500', '143850'], lookback: 1, target: () => ({ '069500': 0.495, '143850': 0.495 }) };

async function fetchDaily(code, count) {
  const r = await fetch(`https://fchart.stock.naver.com/sise.nhn?requestType=0&symbol=${code}&timeframe=day&count=${count}`, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`시세 서버 응답 ${r.status}`);
  return parseDaily(await r.text());
}

class Lab {
  constructor({ strategies, state, save, fetchBars = fetchDaily, now = Date.now }) {
    Object.assign(this, { strategies: [BASE, ...strategies], save, fetchBars, now, busy: null, lastTry: 0, error: null });
    this.s = state || { version: 1, start: null, books: {}, refs: {} };
    this.next = {};
  }
  // 장중에는 5분, 그 외에는 30분에 한 번이면 충분하다
  tick(force = false) {
    const m = M.minuteKst(this.now()), gap = m >= 540 && m <= 945 ? 5 * 60e3 : 30 * 60e3;
    if (this.busy || (!force && this.now() - this.lastTry < gap - 5e3)) return this.busy || Promise.resolve();
    this.lastTry = this.now();
    this.busy = this.update().then(() => { this.error = null; }, (e) => { this.error = e.message; console.error('전략 비교:', e.message); }).finally(() => { this.busy = null; });
    return this.busy;
  }
  async update() {
    const codes = [...new Set([CAL, ...this.strategies.flatMap((s) => s.codes)])], data = {};
    // 오래 꺼져 있었으면 그만큼 더 받아야 밀린 날의 신호를 계산할 수 있다
    const oldest = Object.values(this.s.books).map((b) => b.lastDay || b.start).sort()[0];
    const count = Math.min(3000, 450 + (oldest ? Math.max(0, Math.ceil((this.now() - Date.parse(oldest)) / 864e5)) : 0));
    for (let i = 0; i < codes.length; i += 4) {
      const part = codes.slice(i, i + 4), got = await Promise.all(part.map((c) => this.fetchBars(c, count)));
      part.forEach((c, k) => { if (!got[k].length) throw new Error(`${c} 시세 없음`); data[c] = got[k]; });
    }
    const today = M.dayKst(this.now()), minute = M.minuteKst(this.now()), seen = new Map();
    for (const c of codes) for (const b of data[c]) seen.set(b.t, (seen.get(b.t) || 0) + 1);
    // 한 종목의 자료가 하루 빠져도 거래일을 놓치지 않게, 두 종목 이상에 있는 날을 모두 거래일로 본다
    const days = [...seen].filter(([, n]) => n > 1).map(([t]) => t).sort();
    const s = structuredClone(this.s);   // 도중에 오류가 나면 기록을 바꾸지 않는다
    // 장이 이미 열렸으면 다음 거래일부터. 지난 시가로 유리하게 시작하지 않는다.
    const fresh = minute < OPEN ? today : M.addDays(today, 1), first = !Object.keys(s.books).length;
    if (!s.start) {
      s.start = fresh;
      s.createdAt = M.isoKst(this.now());
    }
    this.adjust(s, data, today);
    const next = {};
    for (const st of this.strategies) {
      const b = s.books[st.id] || (s.books[st.id] = { ...L.newBook(CASH), start: first ? s.start : fresh, lastDay: null, curve: [], fills: [], count: 0 });
      const from = b.lastDay || M.addDays(b.start, -1);
      for (const d of days.filter((x) => x > from && x >= b.start && (x < today || (x === today && minute >= FILL_AT)))) {
        const before = {}, bar = {}, last = {};
        for (const c of st.codes) {
          before[c] = data[c].filter((x) => x.t < d); bar[c] = data[c].find((x) => x.t === d);
          last[c] = before[c].at(-1)?.c;
        }
        // 필요한 시세가 덜 들어왔으면 이날을 확정하지 않고 다음 점검 때 다시 본다
        const prev = days[days.indexOf(d) - 1], late = st.codes.some((c) => !(bar[c]?.o > 0) || before[c].at(-1)?.t !== prev);
        if (late && d === today && minute < GIVE_UP) break;
        if (st.codes.some((c) => before[c].length < st.lookback)) throw new Error(`${st.name}: 과거 자료 부족`);
        const t = st.target(before, { weights: L.weightsOf(b, (c) => last[c]), day: b.curve.length });
        L.checkTarget(t, st.codes);
        for (const f of L.rebalance(b, t, (c) => bar[c]?.o || 0, (c) => last[c])) { b.fills.push({ date: d, ...f }); b.count++; }
        b.fills = b.fills.slice(-300);
        b.lastDay = d;
        b.curve.push([d, Math.round(L.valueOf(b, (c) => bar[c]?.c || last[c]))]);
      }
      const px = (c) => data[c].at(-1).c;
      if (b.curve.length && b.lastDay === days.at(-1)) b.curve[b.curve.length - 1][1] = Math.round(L.valueOf(b, px));
      // 지금까지의 자료로 본 다음 거래일 계획(장중에는 바뀔 수 있음)
      try { next[st.id] = st.target(data1(data, st.codes), { weights: L.weightsOf(b, px), day: b.curve.length }); } catch { next[st.id] = null; }
    }
    s.prices = Object.fromEntries(codes.map((c) => [c, data[c].at(-1).c]));
    s.updatedAt = M.isoKst(this.now()); s.lastDay = days.at(-1);
    this.save(s);
    this.s = s; this.next = next;
  }
  // 분배금·액면병합으로 과거 가격이 다시 계산되면, 보유 수량도 같은 비율로 맞춰 평가금액이 튀지 않게 한다.
  adjust(s, data, today) {
    const held = new Set(Object.values(s.books).flatMap((b) => Object.keys(b.holdings)));
    for (const c of held) {
      if (!data[c]) continue;
      // 지난 3일 종가가 모두 같은 비율로 바뀌었을 때만 조정으로 본다. 하루치만 바뀐 것은 단순 정정이다.
      const r3 = (s.refs[c] || []).map((ref) => ref.c / data[c].find((x) => x.t === ref.t)?.c), r = r3[2];
      if (r3.length === 3 && r > 0 && r3.every((q) => Math.abs(q / r - 1) < 5e-4) && Math.abs(r - 1) > 5e-5) {
        for (const b of Object.values(s.books)) if (b.holdings[c]) { b.holdings[c].qty *= r; b.holdings[c].avg /= r; }
      }
    }
    for (const c of Object.keys(data)) { s.refs[c] = data[c].filter((b) => b.t < today).slice(-3).map((x) => ({ t: x.t, c: x.c })); }
  }
  view() {
    const s = this.s, name = (c) => L.PRODUCTS[c]?.name || c, base = s.books.base;
    return { start: s.start, updatedAt: s.updatedAt || null, lastDay: s.lastDay || null, error: this.error, cash: CASH,
      strategies: this.strategies.map((st) => {
        const b = s.books[st.id], value = b ? (b.curve.at(-1)?.[1] ?? CASH) : CASH, w = b && s.prices ? L.weightsOf(b, (c) => s.prices[c]) : {};
        const plan = this.next[st.id];
        return { id: st.id, name: st.name, by: st.by || null, idea: st.idea, risk: st.risk, test: st.test || null, start: b?.start || s.start,
          value, ret: value / CASH - 1, curve: b?.curve || [],
          holdings: b ? Object.entries(b.holdings).map(([c, h]) => ({ code: c, name: name(c), weight: w[c] || 0, ret: s.prices ? s.prices[c] / h.avg - 1 : null })) : [],
          plan: plan ? Object.entries(plan).filter(([, x]) => x > 0).map(([c, x]) => ({ code: c, name: name(c), weight: x })) : null,
          fills: (b?.fills || []).slice(-20).reverse().map((f) => ({ ...f, qty: Math.round(f.qty * 100) / 100, name: name(f.code) })), trades: b?.count || 0 };
      }), hasBase: Boolean(base) };
  }
}
const data1 = (data, codes) => Object.fromEntries(codes.map((c) => [c, data[c]]));
module.exports = { Lab, BASE, CASH };

});
__def("market", function (module, exports, require, __dirname) {
'use strict';
// 시세(네이버 금융 일봉, 배당 반영 수정주가)와 한국 시간 처리
const kst = (ms = Date.now()) => new Date(ms + 9 * 3600e3).toISOString();
const isoKst = (ms = Date.now()) => kst(ms).slice(0, 19) + '+09:00';
const dayKst = (ms = Date.now()) => kst(ms).slice(0, 10);
const minuteKst = (ms = Date.now()) => +kst(ms).slice(11, 13) * 60 + +kst(ms).slice(14, 16);
const addDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const weekday = (day) => new Date(day + 'T00:00:00Z').getUTCDay();
const mondayOf = (day) => addDays(day, -((weekday(day) + 6) % 7));

function parseBars(xml) {
  const bars = [];
  for (const m of xml.matchAll(/<item data="(\d{8})\|([\d.]+)\|([\d.]+)\|([\d.]+)\|([\d.]+)\|(\d+)"/g)) {
    const d = m[1];
    const b = { date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`, open: +m[2], close: +m[5] };
    if (!(b.close > 0)) throw new Error('시세 값 오류');
    if (!(b.open > 0)) b.open = null;   // 거래가 없던 날
    if (bars.length && b.date <= bars[bars.length - 1].date) throw new Error('시세 날짜 순서 오류');
    bars.push(b);
  }
  if (!bars.length) throw new Error('시세 없음');
  return bars;
}

async function fetchBars(code, count) {
  const url = `https://fchart.stock.naver.com/sise.nhn?symbol=${code}&timeframe=day&count=${count}&requestType=0`;
  const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`시세 서버 응답 ${r.status}`);
  return parseBars(await r.text());
}

async function fetchAll(codes, count) {
  const list = await Promise.all(codes.map((c) => fetchBars(c, count)));
  return Object.fromEntries(codes.map((c, i) => [c, list[i]]));
}

module.exports = { isoKst, dayKst, minuteKst, addDays, weekday, mondayOf, parseBars, fetchAll };

});
__def("minutes", function (module, exports, require, __dirname) {
'use strict';
// 1분봉 저장소와 지난 분봉 채우기. 파일: <dir>/<code>/<YYYY-MM-DD>.csv  (HHMM,o,h,l,c,v)
// 한투 호출은 장중에 실제 매매와 겹치지 않도록 장 마감 뒤(15:40~다음 날 08:50)에만 한다.
const fs = require('fs');
const path = require('path');

const CODES = ['122630', '252670', '233740', '251340', '069500', '114800', '229200'];

class MinuteStore {
  constructor(dir) { this.dir = dir; }
  file(code, day) { return path.join(this.dir, code, `${day}.csv`); }
  has(code, day) { return fs.existsSync(this.file(code, day)); }
  read(code, day) {
    let text;
    try { text = fs.readFileSync(this.file(code, day), 'utf8'); } catch { return null; }
    return text.split('\n').filter(Boolean).map((l) => {
      const [t, o, h, lo, c, v] = l.split(',');
      return { t, o: +o, h: +h, l: +lo, c: +c, v: +v };
    });
  }
  write(code, day, bars) {
    this.forget(code, day);
    fs.mkdirSync(path.join(this.dir, code), { recursive: true });
    const tmp = this.file(code, day) + '.tmp';
    fs.writeFileSync(tmp, bars.map((b) => [b.t, b.o, b.h, b.l, b.c, b.v].join(',')).join('\n') + '\n');
    fs.renameSync(tmp, this.file(code, day));
  }
  // 정규장 봉만(09:00~15:30), 읽은 것은 기억한다.
  bars(code, day) {
    this.memo ||= new Map();
    const k = code + day;
    if (!this.memo.has(k)) {
      if (this.memo.size > 20000) this.memo.clear();
      this.memo.set(k, (this.read(code, day) || []).filter((b) => b.t >= '0900' && b.t <= '1530'));
    }
    return this.memo.get(k);
  }
  forget(code, day) { this.memo?.delete(code + day); }
  // 전략에 주는 지난 자료: prev = 최근 5거래일 분봉, daily = 최근 60거래일 일봉(분봉으로 만든 것). day 전날까지만.
  context(codes, day) {
    const prev = {}, daily = {};
    for (const c of codes) {
      const ds = this.days(c).filter((d) => d < day);
      prev[c] = ds.slice(-5).map((d) => this.bars(c, d));
      daily[c] = ds.slice(-60).map((d) => {
        const x = this.bars(c, d); if (!x.length) return null;
        let h = -Infinity, l = Infinity, v = 0;
        for (const b of x) { if (b.h > h) h = b.h; if (b.l < l) l = b.l; v += b.v; }
        return { d, o: x[0].o, h, l, c: x[x.length - 1].c, v };
      }).filter(Boolean);
    }
    return { prev, daily };
  }
  days(code) {
    try { return fs.readdirSync(path.join(this.dir, code)).filter((f) => /^\d{4}-\d\d-\d\d\.csv$/.test(f)).map((f) => f.slice(0, 10)).sort(); }
    catch { return []; }
  }
}

// 한 종목 하루치를 15:30부터 거슬러 받는다(120개씩).
async function fetchDay(kis, code, day) {
  const all = new Map();
  let hour = '153000';
  for (let i = 0; i < 6; i++) {
    const rows = await kis.minutes(code, day, hour);
    if (!rows.length) break;
    for (const r of rows) all.set(r.t, r);
    const first = rows[0].t;
    if (first <= '0900') break;
    const m = +first.slice(0, 2) * 60 + +first.slice(2) - 1;
    hour = `${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}00`;
  }
  return [...all.values()].sort((a, b) => (a.t < b.t ? -1 : 1));
}

// 한국 시각으로 지금 한투를 불러도 되는가(평일 08:50~15:40은 실제 매매용으로 비워 둔다).
function quietNow(now = new Date()) {
  const k = new Date(now.getTime() + 9 * 3600e3);
  const wd = k.getUTCDay(), hm = k.getUTCHours() * 100 + k.getUTCMinutes();
  return wd === 0 || wd === 6 || hm < 850 || hm >= 1540;
}

// days: 최신 날짜부터. 날짜마다 모든 종목을 채운다. stop()이 참이면 멈춘다.
async function backfill(kis, store, days, { codes = CODES, stop = () => !quietNow(), log = () => {} } = {}) {
  let got = 0, empty = 0;
  for (const day of days) {
    let dayEmpty = 0;
    for (const code of codes) {
      if (store.has(code, day)) continue;
      if (stop()) return { got, done: false };
      const bars = await fetchDay(kis, code, day);
      if (bars.length) { store.write(code, day, bars); got++; } else dayEmpty++;
    }
    log(`${day} ok`);
    empty = dayEmpty === codes.length ? empty + 1 : 0;
    if (empty >= 3) return { got, done: true, oldest: day };   // 3거래일 연속 비면 더 옛날은 없다
  }
  return { got, done: true };
}

module.exports = { MinuteStore, fetchDay, backfill, quietNow, CODES };

});
__def("store", function (module, exports, require, __dirname) {
'use strict';
const fs = require('fs');
// 임시 파일에 완전히 쓴 뒤 교체한다(중간에 꺼져도 이전 파일이 남는다).
function writeJson(file, obj) {
  const tmp = file + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeFileSync(fd, JSON.stringify(obj)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}
// 파일이 없으면 null. 깨졌으면 오류를 내서 기록을 덮어쓰지 않게 한다.
function readJson(file) {
  let t;
  try { t = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  try { return JSON.parse(t); } catch { throw new Error(`${file} 파일이 손상되었습니다. 덮어쓰지 않고 멈춥니다.`); }
}
module.exports = { writeJson, readJson };

});
__def("strategy", function (module, exports, require, __dirname) {
'use strict';
// 투자 규칙. 백테스트와 모의투자가 똑같은 함수를 사용한다.
// 공격형: 국장/미장 반반, 현금 1%
const ASSETS = [
  { code: '069500', name: 'KODEX 200', base: 0.495, gainTax: false },
  { code: '143850', name: 'TIGER 미국S&P500선물(H)', base: 0.495, gainTax: true },
];
const WEEK_TARGET = 0.01;   // 사용자의 목표(주 1%). 표시와 통계에만 쓰고 매매 규칙은 바꾸지 않는다
const BAND = 0.02;        // 목표 비중과 2%p 넘게 벌어질 때만 매매
const FEE = 0.00015;      // 매매 수수료 가정
const TICK = 5;           // 한 호가 불리하게 체결된다고 가정
const GAIN_TAX = 0.154;   // 국내주식형 외 ETF 매매차익 과세
const assetOf = (code) => ASSETS.find((a) => a.code === code);

// 고정 비중. 나머지 1%는 현금으로 둔다.
const targetWeights = (assets = ASSETS) => Object.fromEntries(assets.map((a) => [a.code, a.base]));

function equityOf(pf, prices) {
  let v = pf.cash;
  for (const [code, h] of Object.entries(pf.holdings)) v += h.qty * prices[code];
  return v;
}

const unitCost = (price) => (price + TICK) * (1 + FEE);
const affordable = (cash, price) => Math.max(0, Math.floor((cash - 10) / unitCost(price)));

function planOrders(pf, prices, weights, reason) {
  const eq = equityOf(pf, prices);
  const sells = [], buys = [];
  let cash = pf.cash;
  for (const code of Object.keys(weights)) {
    const price = prices[code];
    if (!(price > 0)) throw new Error(`${code} 가격 오류`);
    const held = pf.holdings[code]?.qty || 0;
    const diff = eq * weights[code] - held * price;
    if (weights[code] === 0 && held > 0) sells.push({ code, side: 'sell', qty: held, reason });
    else if (Math.abs(diff) <= eq * BAND) continue;
    else if (diff < 0) sells.push({ code, side: 'sell', qty: Math.min(held, Math.floor(-diff / price)), reason });
    else buys.push({ code, side: 'buy', qty: Math.floor(diff / price), reason });
  }
  for (const o of sells) cash += estimateSell(pf, o, prices[o.code]);
  for (const o of buys) {
    o.qty = Math.min(o.qty, affordable(cash, prices[o.code]));
    cash -= o.qty * unitCost(prices[o.code]);
  }
  return [...sells, ...buys].filter((o) => o.qty > 0);
}

function sellParts(pf, o, price) {
  const px = price - TICK;
  const fee = Math.round(px * o.qty * FEE);
  const gain = (px - pf.holdings[o.code].avgPrice) * o.qty - fee;
  const tax = assetOf(o.code).gainTax ? Math.round(Math.max(0, gain) * GAIN_TAX) : 0;
  return { px, fee: fee + tax };
}
function estimateSell(pf, o, price) {
  const { px, fee } = sellParts(pf, o, price);
  return px * o.qty - fee;
}

// 모의 체결. pf를 직접 바꾸고 체결 내역을 돌려준다.
function applyFill(pf, o, price) {
  if (!Number.isInteger(o.qty) || o.qty <= 0 || !(price > TICK)) throw new Error('잘못된 주문');
  const h = pf.holdings[o.code];
  if (o.side === 'sell') {
    if (!h || h.qty < o.qty) throw new Error('보유 수량 부족');
    const { px, fee } = sellParts(pf, o, price);
    pf.cash += px * o.qty - fee;
    h.qty -= o.qty;
    if (h.qty === 0) delete pf.holdings[o.code];
    return { ...o, price: px, fee };
  }
  const px = price + TICK;
  const fee = Math.round(px * o.qty * FEE);
  const cost = px * o.qty + fee;
  if (cost > pf.cash) throw new Error('현금 부족');
  pf.cash -= cost;
  const qty = (h?.qty || 0) + o.qty;
  pf.holdings[o.code] = { qty, avgPrice: ((h ? h.qty * h.avgPrice : 0) + px * o.qty) / qty };
  return { ...o, price: px, fee };
}

module.exports = { ASSETS, WEEK_TARGET, assetOf, targetWeights, equityOf, affordable, planOrders, applyFill };

});
__def("main", function (module, exports, require, __dirname) {
'use strict';
// 폰 엔진의 진입점(PC의 server/server.js 대신). HTTP 서버·로그인 없이, 폰 앱(Kotlin)이 부르는 함수만 둔다.
//   init(opts)  : 시작. opts = { mode: 'watch'|'trade', kis: { appKey, appSecret, account, token } | null }
//   loop()      : 10초마다. 단타 장부·일봉 비교는 늘, 실제 매매 점검은 장중 1분/장외 15분마다(mode='trade'일 때만).
//   api(method, path, query, body) : 화면 요청. { status, body }
// 파일은 런타임의 메모리 파일(data/...)에 있고, 쓰면 Kotlin이 앱 저장소에 저장한다.
const { Engine, CODES } = require('./engine');
const { writeJson, readJson } = require('./store');
const { report } = require('./backtest');
const { chart, RANGES, EquityLog, parseMinutes } = require('./chart');
const { Kis } = require('./kis');
const { KisEngine } = require('./kis-engine');
const { Lab } = require('./lab');
const { IntradayLab } = require('./intraday-lab');
const { MinuteStore } = require('./minutes');
const M = require('./market');

const D = 'data';
const F = { daytrade: `${D}/daytrade.json`, minutes: `${D}/minutes`, lab: `${D}/lab.json`, intraday: `${D}/intraday.json`,
  kisState: `${D}/state-kis.json`, state: `${D}/state.json`, backtest: `${D}/backtest.json`, phone: `${D}/phone.json` };
// Kotlin에 알리기(기다리지 않음). PC 시험 host에서도 같은 요청으로 받는다.
/* global __push */
const emit = (event, data) => { if (typeof __push === 'function') __push({ type: 'emit', event, data }); };

let engine, lab, daylab, equityLog, mode = 'trade', nextEngineAt = 0, nextBacktestAt = 0, started = false, bootstrapped = false;

// 처음 설치한 폰에는 지난 분봉이 없다: 네이버에 남아 있는 최근 거래일(약 7일) 분봉을 받아 둔다(단타 전략의 전날 자료용).
async function bootstrapMinutes() {
  if (!daylab) return;
  const store = new MinuteStore(F.minutes), today = M.dayKst();
  const days = [];
  for (let d = M.addDays(today, -1); days.length < 7 && d > M.addDays(today, -14); d = M.addDays(d, -1)) if (![0, 6].includes(M.weekday(d))) days.push(d);
  for (const code of daylab.codes()) {
    for (const day of days) {
      if (store.has(code, day)) continue;
      const ymd = day.replace(/-/g, '');
      try {
        const r = await fetch(`https://api.stock.naver.com/chart/domestic/item/${code}/minute?startDateTime=${ymd}0900&endDateTime=${ymd}1530`, { signal: AbortSignal.timeout(15000) });
        if (!r.ok) continue;
        const bars = parseMinutes(await r.text()).map((b) => ({ t: b.t.slice(11, 13) + b.t.slice(14, 16), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }));
        if (bars.length >= 300) store.write(code, day, bars);   // 휴장일은 비어 있다
      } catch (e) { console.error('분봉 받기:', code, day, e.message); }
    }
  }
}

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function init(opts = {}) {
  // 폰이 직접 주문한다. 'watch'는 PC 시험용으로만 남긴다.
  mode = opts.mode === 'watch' ? 'watch' : 'trade';
  const k = opts.kis;
  if (k && k.appKey && k.appSecret && k.account) {
    // 토큰은 Kotlin이 키와 함께 암호화해 보관한다
    const broker = new Kis(k, { onToken: (token) => emit('token', token) });
    engine = new KisEngine({ broker, state: readJson(F.kisState), save: (s) => writeJson(F.kisState, s) });
  } else {
    engine = new Engine({ state: readJson(F.state), save: (s) => writeJson(F.state, s) });
  }
  engine.brokerName = k ? '한국투자증권 모의계좌' : '내부 가상 체결';
  equityLog = new EquityLog(() => readJson(F.intraday), (p) => writeJson(F.intraday, p));
  try { lab = new Lab({ strategies: require('./lab-strategies'), state: readJson(F.lab), save: (s) => writeJson(F.lab, s) }); } catch (e) { console.error('전략 비교:', e.message); }
  try { daylab = makeDaylab(); } catch (e) { console.error('단타 장부:', e.message); }
  if (!started) engine.log('info', `폰 엔진 시작 (${mode === 'trade' ? '실제 모의 주문' : '관찰 모드: 주문하지 않음'})`);
  started = true;
  return { mode, broker: engine.brokerName, codes: daylab ? daylab.codes() : [] };
}

function makeDaylab() {
  const strategies = require('./intraday-strategies');
  const fetchToday = async (code) => {
    const r = await chart(code, '1d');
    return { date: r.date, bars: r.bars.map((b) => ({ t: b.t.slice(11, 13) + b.t.slice(14, 16), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v })) };
  };
  return new IntradayLab({ strategies, store: new MinuteStore(F.minutes), fetchToday, state: readJson(F.daytrade), save: (s) => writeJson(F.daytrade, s) });
}

async function refreshBacktest() {
  const old = readJson(F.backtest);
  if (old && Date.now() - Date.parse(old.generatedAt) < 7 * 864e5) return;
  const today = M.dayKst(), bars = await M.fetchAll(CODES, 4200);
  for (const c of CODES) bars[c] = bars[c].filter((b) => b.date < today);
  writeJson(F.backtest, report(bars));
}

// 10초마다. 서로 실패해도 영향이 없게 따로 잡는다.
async function loop() {
  if (!engine) throw new Error('init 전입니다.');
  const now = Date.now(), m = M.minuteKst(now), w = M.weekday(M.dayKst(now));
  const active = w >= 1 && w <= 5 && m >= 9 * 60 && m <= 15 * 60 + 45;
  // 단타 장부가 그날 지난 자료를 처음 읽기 전에 채워 둔다
  if (!bootstrapped) { bootstrapped = true; try { await bootstrapMinutes(); } catch (e) { console.error(e); } }
  const jobs = [];
  if (daylab) jobs.push(daylab.tick());
  if (lab) jobs.push(Promise.resolve().then(() => lab.tick()));
  if (now >= nextEngineAt) {
    nextEngineAt = now + (active ? 60e3 : 15 * 60e3) - 2e3;
    // 관찰 모드: 잔고만 읽는다(실제 매매는 아직 PC 서버). 키가 없으면 아무것도 하지 않는다.
    if (mode !== 'trade') { if (engine.observe) jobs.push(engine.observe()); }
    else jobs.push(engine.tick().then(() => {
      const s = engine.s, t = M.minuteKst(), fresh = s.lastCheckAt && Date.parse(s.lastCheckAt) >= now - 1000;
      if (fresh && !s.lastError && s.marketDate === M.dayKst() && t >= 9 * 60 && t <= 15 * 60 + 35) equityLog.add(s.lastCheckAt, engine.equity());
    }));
  }
  if (now >= nextBacktestAt) { nextBacktestAt = now + 864e5; jobs.push(refreshBacktest()); }

  const res = await Promise.allSettled(jobs);
  for (const r of res) if (r.status === 'rejected') console.error(r.reason);
  try { notifyNew(); } catch (e) { console.error('알림:', e.message); }
  return { at: M.isoKst(now), mode, active };
}

// 새 체결·경고를 폰 알림으로. 처음 켤 때는 지난 기록을 알리지 않고 기준점만 잡는다.
function notifyNew() {
  const s = engine.s; if (!s) return;
  const seen = readJson(F.phone) || {}, trades = s.trades || [], events = s.events || [];
  const lastTrade = trades[0]?.at || '', lastEvent = events[0]?.at || '';
  if (seen.trade === undefined) { writeJson(F.phone, { ...seen, trade: lastTrade, event: lastEvent }); return; }
  const newTrades = trades.filter((t) => t.at > seen.trade).slice(0, 5);
  const newEvents = events.filter((e) => e.at > seen.event && (e.level === 'error' || e.level === 'warn')).slice(0, 3);
  for (const t of newTrades.reverse()) emit('notify', { title: `${t.side === 'buy' ? '매수' : '매도'} 체결`, text: `${t.name || t.code} ${t.qty}주 · ${Math.round(t.price).toLocaleString('ko-KR')}원` });
  for (const e of newEvents.reverse()) emit('notify', { title: e.level === 'error' ? '투자마왕 오류' : '투자마왕 알림', text: e.message });
  if (lastTrade !== seen.trade || lastEvent !== seen.event) writeJson(F.phone, { ...seen, trade: lastTrade, event: lastEvent });
}

async function api(method, path, query = {}, body = {}) {
  try { return { status: 200, body: await route(method, path, new URLSearchParams(query), body || {}) }; }
  catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    return { status: e instanceof HttpError ? e.status : 500, body: { error: e instanceof HttpError ? e.message : '오류가 발생했습니다.' } };
  }
}

async function route(method, path, query, b) {
  const key = `${method} ${path}`;
  if (key === 'GET /api/hello') return { app: 'autoinvest', api: 1, phone: true };
  if (key === 'GET /api/chart') {
    const code = query.get('code'), range = query.get('range');
    if (!(CODES.includes(code) || daylab?.codes().includes(code)) || !Object.hasOwn(RANGES, range)) throw new HttpError(400, '잘못된 차트 요청입니다.');
    try { return await chart(code, range); } catch (e) { console.error('차트:', e.message); throw new HttpError(502, '시세를 불러오지 못했습니다.'); }
  }
  if (key === 'GET /api/lab') { if (!lab) throw new HttpError(503, '전략 비교를 준비하지 못했습니다.'); return lab.view(); }
  if (key === 'GET /api/daytrade') { if (!daylab) throw new HttpError(503, '단타 장부를 준비하지 못했습니다.'); return daylab.view(); }
  if (key === 'GET /api/equity') return { points: equityLog.points };
  if (key === 'GET /api/state') return { ...engine.view(), login: false, phone: { mode } };
  if (key === 'GET /api/backtest') { const x = readJson(F.backtest); if (!x) throw new HttpError(404, '백테스트를 준비하고 있습니다.'); return x; }
  // 폰 안에서만 열리는 화면이라 PIN 대신 폰 잠금을 믿는다. 관찰 모드에서는 매매 조작을 막는다.
  if (key === 'POST /api/control' || key === 'POST /api/settings') {
    if (mode !== 'trade') throw new HttpError(409, '관찰 모드에서는 매매를 조작할 수 없습니다.');
    if (key === 'POST /api/settings') {
      if (!(typeof b.maxDrawdown === 'number' && b.maxDrawdown >= 0.02 && b.maxDrawdown <= 0.2)) throw new HttpError(400, '손실 한도는 2~20% 사이여야 합니다.');
      await engine.setMaxDrawdown(b.maxDrawdown);
      return engine.view();
    }
    if (b.action === 'pause') await engine.pause();
    else if (b.action === 'resume') await engine.resume();
    else if (b.action === 'emergency' && typeof b.liquidate === 'boolean') await engine.emergency(b.liquidate);
    else throw new HttpError(400, '잘못된 요청입니다.');
    engine.kick().catch((e) => console.error(e));
    return engine.view();
  }
  throw new HttpError(404, '없는 주소입니다.');
}

module.exports = { init, loop, api, emit };

});
globalThis.__begin = __begin; globalThis.__step = __step; globalThis.__load = __load;