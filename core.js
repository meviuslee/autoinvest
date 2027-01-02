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
//       log {level, msg} / emit {event, data} / ws {op, conn, url|text} (기다리지 않는 요청은 id가 없다)
// 바깥에서 먼저 오는 것(웹소켓): __step(JSON.stringify({ results: [], events: [{ type: 'ws', conn, op: 'open'|'msg'|'close', data }] })) → main.onEvent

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
  if (input.events && input.events.length) try { __require('main').onEvent(input.events); } catch (e) { console.error(e); }
  return __settle().then(function () { __fire(); return __settle(); }).then(__report);
}
// 시작할 때 파일을 넣는다: { "data/lab.json": "...", ... }
function __load(filesJson) {
  var f = JSON.parse(filesJson);
  Object.keys(f).forEach(function (k) { __io.files[__path.normalize(k)] = f[k]; __io.mtimes[__path.normalize(k)] = 0; });
  return Object.keys(f).length;
}

__def("aes", function (module, exports, require, __dirname) {
'use strict';
// 한투 체결통보(H0STCNI9) 복호화용 AES-CBC(PKCS7). 폰의 격리 JS 환경에는 암호 기능이 없어 직접 둔다(풀기만 한다).
const SBOX = new Uint8Array(256), INV = new Uint8Array(256);
(() => {
  let p = 1, q = 1;
  do {
    p = (p ^ (p << 1) ^ (p & 0x80 ? 0x11b : 0)) & 255;
    q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 255; if (q & 0x80) q ^= 0x09;
    const r = (n) => ((q << n) | (q >> (8 - n))) & 255;
    SBOX[p] = (q ^ r(1) ^ r(2) ^ r(3) ^ r(4)) ^ 0x63;
  } while (p !== 1);
  SBOX[0] = 0x63;
  for (let i = 0; i < 256; i++) INV[SBOX[i]] = i;
})();
const mul = (a, b) => { let r = 0; while (b) { if (b & 1) r ^= a; a = ((a << 1) ^ (a & 0x80 ? 0x11b : 0)) & 255; b >>= 1; } return r; };
const M9 = new Uint8Array(256), M11 = new Uint8Array(256), M13 = new Uint8Array(256), M14 = new Uint8Array(256);
for (let i = 0; i < 256; i++) { M9[i] = mul(i, 9); M11[i] = mul(i, 11); M13[i] = mul(i, 13); M14[i] = mul(i, 14); }

function expand(key) {
  const nk = key.length / 4, nr = nk + 6, w = new Uint8Array(16 * (nr + 1));
  w.set(key);
  for (let i = nk, rc = 1; i < 4 * (nr + 1); i++) {
    let t = [...w.subarray(4 * i - 4, 4 * i)];
    if (i % nk === 0) { t = [SBOX[t[1]] ^ rc, SBOX[t[2]], SBOX[t[3]], SBOX[t[0]]]; rc = mul(rc, 2); }
    else if (nk > 6 && i % nk === 4) t = t.map((x) => SBOX[x]);
    for (let j = 0; j < 4; j++) w[4 * i + j] = w[4 * (i - nk) + j] ^ t[j];
  }
  return { w, nr };
}
function block({ w, nr }, src, at) {
  let s = new Uint8Array(16);
  const add = (r) => { for (let i = 0; i < 16; i++) s[i] ^= w[16 * r + i]; };
  for (let i = 0; i < 16; i++) s[i] = src[at + i];
  add(nr);
  for (let r = nr - 1; r >= 0; r--) {
    const t = new Uint8Array(16);
    for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) t[4 * ((c + k) % 4) + k] = INV[s[4 * c + k]];
    s = t; add(r);
    if (r) for (let c = 0; c < 16; c += 4) {
      const [a, b, d, e] = [s[c], s[c + 1], s[c + 2], s[c + 3]];
      s[c] = M14[a] ^ M11[b] ^ M13[d] ^ M9[e]; s[c + 1] = M9[a] ^ M14[b] ^ M11[d] ^ M13[e];
      s[c + 2] = M13[a] ^ M9[b] ^ M14[d] ^ M11[e]; s[c + 3] = M11[a] ^ M13[b] ^ M9[d] ^ M14[e];
    }
  }
  return s;
}
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function unb64(t) {
  const out = []; let v = 0, n = 0;
  for (const ch of t) { const i = B64.indexOf(ch); if (i < 0) continue; v = (v << 6) | i; n += 6; if (n >= 8) { n -= 8; out.push((v >> n) & 255); v &= (1 << n) - 1; } }
  return Uint8Array.from(out);
}
const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
function utf8(b) {
  let s = '', i = 0;
  while (i < b.length) {
    const c = b[i++];
    if (c < 0x80) s += String.fromCharCode(c);
    else if (c < 0xe0) s += String.fromCharCode(((c & 31) << 6) | (b[i++] & 63));
    else if (c < 0xf0) s += String.fromCharCode(((c & 15) << 12) | ((b[i++] & 63) << 6) | (b[i++] & 63));
    else s += String.fromCodePoint(((c & 7) << 18) | ((b[i++] & 63) << 12) | ((b[i++] & 63) << 6) | (b[i++] & 63));
  }
  return s;
}
// key·iv는 한투가 준 문자열 그대로(32자·16자), data는 base64
function decrypt(key, iv, data) {
  const k = expand(ascii(key)), src = unb64(data), out = new Uint8Array(src.length);
  if (!src.length || src.length % 16) throw new Error('암호문 길이 오류');
  let prev = ascii(iv);
  for (let at = 0; at < src.length; at += 16) { const p = block(k, src, at); for (let i = 0; i < 16; i++) out[at + i] = p[i] ^ prev[i]; prev = src.subarray(at, at + 16); }
  const pad = out[out.length - 1];
  if (!(pad >= 1 && pad <= 16)) throw new Error('암호 풀기 실패');
  return utf8(out.subarray(0, out.length - pad));
}
module.exports = { decrypt };

});
__def("alloc", function (module, exports, require, __dirname) {
'use strict';
// 계좌 비율(주력 ETF / top5 / 직접·현금)과 '바꾸기 전 비율이었다면' 비교.
//  - 비율은 사용자가 5% 단위로 정한다. top5가 종목을 들고 있으면 다 판 뒤에 적용한다.
//  - 비교선 둘은 같은 방법으로 낸다: 몫별 실제 수익률 × 비율. 과거를 추정하지 않고 바꾼 날부터만 쌓는다.
const M = require('./market');
const KEYS = ['core', 'top5', 'direct'], NAMES = { core: '장타', top5: '단타', direct: '직접·현금' };
const DEFAULT = { core: 0.5, top5: 0.5, direct: 0 };   // 2026-12-28 사용자 결정: ETF 단타 10%를 없애고 주력으로
const same = (a, b) => KEYS.every((k) => Math.abs((a?.[k] || 0) - (b?.[k] || 0)) < 1e-9);

function parse(b) {
  const out = {};
  for (const k of KEYS) { const v = b?.[k]; if (typeof v !== 'number' || !(v >= 0 && v <= 1) || Math.abs(v * 20 - Math.round(v * 20)) > 1e-6) return null; out[k] = Math.round(v * 20) / 20; }
  return Math.abs(KEYS.reduce((a, k) => a + out[k], 0) - 1) < 1e-6 ? out : null;
}

class Alloc {
  // navs(): 몫별 기준가 { core, top5, direct }, flat(): top5가 비었는지, apply(비율)
  constructor({ state, save, navs, flat, apply, total = () => null, now = Date.now }) {
    Object.assign(this, { save, navs, flat, apply, total, now });
    this.s = state && state.v === 1 ? state : { v: 1, cur: { ...DEFAULT }, pending: null, hist: [], days: [] };
  }
  get cur() { return this.s.cur; }
  set(b) {
    const to = parse(b);
    if (!to) throw Object.assign(new Error('비율은 5% 단위로, 합쳐서 100%여야 해요.'), { status: 400 });
    this.s.pending = same(to, this.s.cur) ? null : to;
    this.save(this.s);
    this.tick();
    return this.view();
  }
  tick() {
    const s = this.s;
    if (s.pending && this.flat()) {
      s.hist = [...s.hist, { at: M.isoKst(this.now()), day: M.dayKst(this.now()), from: s.cur, to: s.pending, nav: this.navs(), total: this.total() || null }].slice(-50);
      s.cur = s.pending; s.pending = null; s.days = [];
      this.save(s);
      this.apply(s.cur);
    }
  }
  // 하루 한 점(그날 안에서는 갱신). 매매일에만 부른다
  record() {
    const s = this.s, day = M.dayKst(this.now()), nav = this.navs(), last = s.days.at(-1);
    if (last?.day === day) { if (KEYS.every((k) => Math.abs(last.nav[k] - nav[k]) < 1e-7)) return; last.nav = nav; } else s.days = [...s.days, { day, nav }].slice(-250);
    this.save(s);
  }
  view() {
    const s = this.s, h = s.hist.at(-1) || null, out = { keys: KEYS, names: NAMES, cur: s.cur, pending: s.pending, hist: s.hist.slice(-20).reverse().map(({ at, day, from, to }) => ({ at, day, from, to })), base: null };
    if (!h) return out;
    let prev = h.nav, a = 1, b = 1;
    const peak = Object.fromEntries(KEYS.map((k) => [k, h.nav[k]])), dd = { core: 0, top5: 0, direct: 0 }, line = [{ day: h.day, now: 0, old: 0 }];
    for (const d of s.days) {
      const r = Object.fromEntries(KEYS.map((k) => [k, prev[k] > 0 ? d.nav[k] / prev[k] - 1 : 0]));
      a *= 1 + KEYS.reduce((x, k) => x + h.to[k] * r[k], 0); b *= 1 + KEYS.reduce((x, k) => x + h.from[k] * r[k], 0);
      for (const k of KEYS) { peak[k] = Math.max(peak[k], d.nav[k]); dd[k] = Math.min(dd[k], d.nav[k] / peak[k] - 1); }
      line.push({ day: d.day, now: a - 1, old: b - 1 }); prev = d.nav;
    }
    out.base = { day: h.day, at: h.at, from: h.from, to: h.to, total: h.total ?? null, line, ret: Object.fromEntries(KEYS.map((k) => [k, h.nav[k] > 0 ? prev[k] / h.nav[k] - 1 : 0])), drawdown: dd, days: s.days.length };
    return out;
  }
}
module.exports = { Alloc, parse, DEFAULT };

});
__def("backtest", function (module, exports, require, __dirname) {
'use strict';
const S = require('./strategy');
const { mondayOf, isoKst } = require('./market');

// 전날 종가로 주문을 정하고, 그 주 첫 거래일 시가로 체결한다.
function run(bars, { assets = S.ASSETS.filter((a) => a.base > 0), cash = 10000000, from } = {}) {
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
__def("core-lab", function (module, exports, require, __dirname) {
'use strict';
// 장타 후보 비교(매일 갱신). 장 마감 뒤 하루 한 번, 후보 ETF 일봉을 새로 받아
//   1) 공통 기간 전체 백테스트(최근 자료까지 매일 다시 계산)
//   2) 시작일부터 앞으로만 굴리는 가상 장부(실시간 검증)
// 를 계산한다. 실제 주문은 하지 않는다. 비중만 다르고 매매 규칙은 지금 장타와 같다: 주간 2%p 밴드.
// 비용: 수수료 0.015% + 미끄러짐 0.05%, 해외지수 ETF 매도 차익 15.4%. (research/us-core.js와 같은 금액 기반 모델)
const M = require('./market');
const { parseFchart } = require('./market-gate');

const BOOKS = [
  { id: 'fund', use: true, name: 'S&P500 80 · 금 20', w: { '360750': 0.792, '411060': 0.198 } },
  { id: 'us100', name: 'S&P500만 (예전 장타)', w: { '360750': 0.99 } },
  { id: 'mom', name: 'S&P500 70 · 많이 오른 대형주 10 · 금 20', w: { '360750': 0.693, '0137V0': 0.099, '411060': 0.198 } },
  { id: 'ndx100', name: '나스닥100만', w: { '379810': 0.99 } },
];
const START = '20261230';   // 지금 명단을 정한 날(2027-01-02)의 직전 마감. 명단을 바꾸면 함께 바꾼다
const NAMES = { '360750': 'TIGER 미국S&P500', '411060': 'ACE KRX금현물', '0137V0': 'KIWOOM 미국S&P500모멘텀', '379810': 'KODEX 미국나스닥100' };
const TAXED = new Set(Object.keys(NAMES));
const FEE = 0.00015 + 0.0005, TAX = 0.154, BAND = 0.02, COUNT = 1500;

async function fchart(code, count) {
  const r = await fetch(`https://fchart.stock.naver.com/sise.nhn?symbol=${code}&timeframe=day&count=${count}&requestType=0`, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${code} ${r.status}`);
  return parseFchart(await r.text());
}
const weekKey = (d) => { const t = new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8))); t.setUTCDate(t.getUTCDate() - (t.getUTCDay() + 6) % 7); return t.toISOString().slice(0, 10); };

// rows: [{d, px:{code:close}}] 날짜 오름차순. 첫날 종가에 사서 시작, 매주 첫 거래일 종가에 밴드 리밸런싱.
function simulate(rows, w) {
  const v = {}, basis = {};
  let cash = 1;
  const curve = [];
  for (let i = 0; i < rows.length; i++) {
    const R = rows[i];
    if (i > 0) for (const k of Object.keys(v)) v[k] *= R.px[k] / rows[i - 1].px[k];
    if (i === 0 || weekKey(rows[i - 1].d) !== weekKey(R.d)) {
      const V = cash + Object.values(v).reduce((a, b) => a + b, 0);
      const diff = Object.keys(w).map((k) => [k, w[k] * V - (v[k] || 0)]).filter(([, d]) => Math.abs(d) > BAND * V);
      for (const [k, d] of diff.filter(([, d]) => d < 0)) {
        const sell = -d, frac = sell / v[k], tax = TAXED.has(k) ? Math.max(0, sell - basis[k] * frac) * TAX : 0;
        v[k] -= sell; basis[k] *= 1 - frac; cash += sell * (1 - FEE) - tax;
      }
      for (const [k, d] of diff.filter(([, d]) => d > 0)) {
        const buy = Math.min(d, cash / (1 + FEE)); if (buy <= 0) continue;
        v[k] = (v[k] || 0) + buy; basis[k] = (basis[k] || 0) + buy; cash -= buy * (1 + FEE);
      }
    }
    curve.push([R.d, cash + Object.values(v).reduce((a, b) => a + b, 0)]);
  }
  return curve;
}
function stats(curve) {
  if (curve.length < 2) return null;
  const e = curve.map((x) => x[1]), r = e.slice(1).map((x, k) => x / e[k] - 1), m = r.reduce((a, b) => a + b, 0) / r.length;
  const sd = Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / r.length);
  let pk = e[0], dd = 0; for (const x of e) { pk = Math.max(pk, x); dd = Math.min(dd, x / pk - 1); }
  const years = (e.length - 1) / 250, y1 = e.length > 250 ? e.at(-1) / e.at(-251) - 1 : null;
  return { since: curve[0][0], total: e.at(-1) / e[0] - 1, cagr: years >= 1 ? (e.at(-1) / e[0]) ** (1 / years) - 1 : null, mdd: dd, sharpe: sd ? m / sd * Math.sqrt(250) : 0, y1 };
}

class CoreLab {
  constructor({ state, save, now = Date.now, get = fchart }) {
    Object.assign(this, { save, now, get });
    this.s = state && state.v === 1 ? state : { v: 1, start: null, day: null, checked: null, view: null };
    this.busy = false;
    if (this.s.view?.books?.some((b) => b.use === undefined)) { this.s.view = null; this.s.checked = null; }   // 2027-01-02 전 명단은 버리고 새로 계산한다
  }
  async tick() {
    const t = this.now(), m = M.minuteKst(t), today = M.dayKst(t).replace(/-/g, ''), w = M.weekday(M.dayKst(t));
    if (this.busy || (w >= 1 && w <= 5 && m >= 9 * 60 && m < 15 * 60 + 40)) return;   // 장중에는 안 함
    const slot = today + (m >= 15 * 60 + 40 ? 'pm' : 'am');
    if (this.s.checked === slot) return;
    this.busy = true;
    try { await this.#run(today, m); this.s.checked = slot; this.error = null; this.save(this.s); }
    catch (e) { this.error = e.message; console.error('장타 후보:', e.message); }
    finally { this.busy = false; }
  }
  async #run(today, m) {
    const codes = [...new Set(BOOKS.flatMap((b) => Object.keys(b.w)))], data = {};
    for (const c of codes) {
      let rows;
      try { rows = await this.get(c, COUNT); } catch (e) { if (c === '360750') throw e; continue; }   // 후보 하나를 못 받아도 나머지는 계산한다
      if (rows.at(-1)?.d === today && m < 15 * 60 + 40) rows = rows.slice(0, -1);   // 덜 끝난 오늘 봉 제외
      data[c] = new Map(rows.map((r) => [r.d, r.c]));
    }
    const cal = [...data['360750'].keys()].sort(), last = cal.at(-1);
    if (cal.length < 250) throw new Error('후보 일봉이 부족합니다.');
    // 후보마다 상장일이 달라 자기 종목이 모두 있는 날만 쓴다
    const rowsOf = (w) => { const k = Object.keys(w); return k.every((c) => data[c]) ? cal.filter((d) => k.every((c) => data[c].has(d))).map((d) => ({ d, px: Object.fromEntries(k.map((c) => [c, data[c].get(d)])) })) : []; };
    this.s.start = START;
    this.s.day = last;
    this.s.view = {
      day: last, start: this.s.start, updatedAt: M.isoKst(this.now()),
      books: BOOKS.flatMap((b) => {
        const rows = rowsOf(b.w), fwdRows = rows.filter((r) => r.d >= START);
        if (rows.length < 2 || fwdRows[0]?.d !== START || rows.at(-1).d !== last) return [];   // 시작일이나 마지막 날이 다르면 같은 조건 비교가 아니다
        const back = simulate(rows, b.w), fwd = simulate(fwdRows, b.w);
        return { id: b.id, name: b.name, use: !!b.use, codes: Object.keys(b.w).map((c) => ({ code: c, name: NAMES[c] })),
          back: stats(back), fwd: { since: this.s.start, ret: fwd.at(-1)[1] - 1, mdd: stats(fwd)?.mdd ?? 0, curve: fwd.map(([d, x]) => [d, +x.toFixed(5)]) } };
      }),
    };
  }
  view() { return { ...(this.s.view || { books: [] }), error: this.error || null }; }
}

module.exports = { CoreLab, simulate, stats, BOOKS };

});
__def("day-rules", function (module, exports, require, __dirname) {
'use strict';
// 단타 규칙 설정(2026-12-29 사용자 결정: 순위제, 앱에서 직접 정한다). 규칙은 그날 종목을 정할 때(09:01) 고정되고, 그 뒤에 바꾸면 다음 거래일부터 쓴다.
// 2026-12-30 사용자 요청: 고르는 방법(src)과 사는 시간(from~to)·모두 파는 시간(exit)도 앱에서 정한다. 사는 조건(시가·평균가 위)은 바꿀 수 없다.
const M = require('./market');
// 1위부터의 비중(%). 종목 수를 줄이면 앞에서부터 잘라 합이 100이 되게 늘린다
const SHAPES = { rank: [20, 16, 14, 12, 10, 8, 7, 5, 4, 4], top: [34, 18, 12, 9, 7, 6, 5, 4, 3, 2], even: Array(10).fill(10) };
const NAMES = { rank: '순위대로', top: '1위에 더 많이', even: '똑같이' };
// 고르는 방법: brief 모닝 브리프, mix 어젯밤~아침에 실적을 낸 종목 먼저 + 브리프, earn 실적을 낸 종목만
const SOURCES = { brief: '브리프 추천', mix: '실적 먼저', earn: '실적만' };
// 고를 수 있는 시각(자정부터 분). 마감 동시호가 전에 팔 시간을 남긴다
const TIMES = { from: [541, 545, 550, 555, 560, 570, 580, 590, 600, 630, 660, 720, 780], to: [550, 555, 560, 570, 580, 590, 600, 630, 660, 690, 720, 780, 840], exit: [600, 630, 660, 690, 720, 750, 780, 810, 840, 870, 900, 910] };
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const DEFAULT = { n: 10, shape: 'rank', cap: 0.3, tp1: 0.03, tp: 0.03, sl: -0.02, src: 'brief', from: 541, to: 570, exit: 660 };
const LIMITS = { n: [3, 10, 1], cap: [0.2, 0.5, 0.05], tp1: [0.01, 0.05, 0.005], tp: [0.01, 0.05, 0.005], sl: [-0.04, -0.01, 0.005] };
const COST = 0.0033;   // 사고팔 때 드는 수수료·세금과 체결 차이(하루 시험에 쓴 값)

const whenOf = (r) => ({ from: r?.from ?? DEFAULT.from, to: r?.to ?? DEFAULT.to, exit: r?.exit ?? DEFAULT.exit });
// 그날 실제로 쓰는 시각: 장이 늦게 열리는 날은 모두 그만큼 늦춘다(규칙 번호와 성적은 개장 기준이라 그대로). 마감 전에 팔 시간은 남긴다
const LAST = TIMES.exit.at(-1);
const whenOn = (r, day) => { const w = whenOf(r), L = M.lateOf(day); return L ? { from: w.from + L, to: Math.min(w.to + L, LAST - 30), exit: Math.min(w.exit + L, LAST) } : w; };
// 한계 안, 정해진 간격의 값만. 아니면 null
function parse(b) {
  if (!b || !Object.hasOwn(SHAPES, b.shape)) return null;
  const out = { shape: b.shape, src: b.src ?? DEFAULT.src, ...whenOf(b) };   // 2026-12-30 전에 저장한 규칙에는 고르는 방법과 시각이 없다
  if (typeof out.src !== 'string' || !Object.hasOwn(SOURCES, out.src) || Object.entries(TIMES).some(([k, l]) => !l.includes(out[k])) || out.to <= out.from || out.exit < out.to + 30) return null;
  for (const [k, [lo, hi, step]] of Object.entries(LIMITS)) {
    const v = b[k], i = Math.round((v - lo) / step);
    if (typeof v !== 'number' || !(v >= lo - 1e-9 && v <= hi + 1e-9) || Math.abs(lo + i * step - v) > 1e-6) return null;
    out[k] = +(lo + i * step).toFixed(4);
  }
  return out;
}
const weights = (r) => { const w = SHAPES[r.shape].slice(0, r.n), s = w.reduce((a, x) => a + x, 0); return w.map((x) => x / s); };
// 번호 앞자리: r2 = 09:10부터 매수(2026-12-30 하루), r3 = 09:01부터 매수(2026-12-30 사용자 결정)
const VER = 'r3', verOf = (r) => String(r?.id || '').split('-')[0];
// 고르는 방법·시각이 기본값이면 빈 글자(전부터 쓰던 번호와 같게)
const wayOf = (r) => { const w = whenOf(r), src = r?.src ?? DEFAULT.src; return src === DEFAULT.src && ['from', 'to', 'exit'].every((k) => w[k] === DEFAULT[k]) ? '' : `${src}-${w.from}-${w.to}-${w.exit}`; };
const idOf = (r) => [VER, r.shape, r.n, ...['cap', 'tp1', 'tp', 'sl'].map((k) => +(Math.abs(r[k]) * 100).toFixed(1)), ...(wayOf(r) ? [wayOf(r)] : [])].join('-');

// 1위부터 돈을 떼어 둔다. list: [{ code, px|null }] 순위대로(예비 포함), V: 단타 돈
//  · 한 칸보다 비싼 주식도 1주는 산다. 1주가 한 종목 한도보다 비싸면 빼고 다음 순위를 올린다
//  · 돈이 떨어지면 낮은 순위는 사지 않는다
// → { codes, w: { code: 돈의 비율 }, skip: { code: 까닭 } }
function allot(V, list, r) {
  const ws = weights(r), codes = [], w = {}, skip = {}, all = 0.99;   // 1%는 가격이 움직일 때를 위한 여유
  let left = all, i = 0;
  for (const { code, px } of list) {
    if (i >= r.n) break;
    const one = V > 0 && px > 0 ? px * 1.0035 / V : 0, want = Math.min(ws[i] * all, r.cap);
    if (one > r.cap) { skip[code] = '1주 값이 한 종목 한도보다 커요'; continue; }
    i++;
    const use = one ? Math.max(one, Math.floor(want / one + 1e-9) * one) : want;
    // w는 살 때 가격으로 다시 주식 수를 세므로 자르지 않은 몫을 적고, 남은 돈에서는 실제로 쓸 만큼만 뺀다
    if (use <= left + 1e-9) { codes.push(code); w[code] = Math.max(one, want); left -= use; }
    else if (one && one <= left) { codes.push(code); w[code] = left; left -= Math.floor(left / one) * one; }
    else skip[code] = '앞 순위를 사고 나면 돈이 모자라요';
  }
  return { codes, w, skip };
}

class DayRules {
  constructor({ state, save, now = Date.now }) {
    Object.assign(this, { save, now });
    this.s = state && state.v === 1 && parse(state.cur) ? state : { v: 1, cur: { ...DEFAULT }, hist: [] };
  }
  get cur() { return { ...parse(this.s.cur), id: idOf(this.s.cur) }; }
  set(b) {
    const to = parse(b);
    if (!to) throw Object.assign(new Error('정할 수 있는 범위를 벗어났어요.'), { status: 400 });
    if (idOf(to) === idOf(this.s.cur)) return;
    this.s.hist = [{ at: M.isoKst(this.now()), from: this.s.cur, to }, ...this.s.hist].slice(0, 30);
    this.s.cur = to;
    this.save(this.s);
  }
  view() { return { cur: this.cur, def: DEFAULT, limits: LIMITS, times: TIMES, sources: SOURCES, shapes: SHAPES, names: NAMES, cost: COST, hist: this.s.hist }; }
}
module.exports = { DayRules, parse, allot, weights, idOf, verOf, wayOf, whenOf, whenOn, hhmm, DEFAULT, LIMITS, SHAPES };

});
__def("desk", function (module, exports, require, __dirname) {
'use strict';
// 주식 주문 데스크: top5(자동)와 직접 매매(사용자가 누른 주문)를 한 계좌에서 몫별로 나눠 적는다. 주력 ETF는 KisEngine이 맡는다.
//  - 장부는 주문번호 기준: 어느 몫이 낸 주문인지 알고, 체결은 한투 체결통보(바로)와 주문내역 조회(1분마다 대조) 중 확실한 쪽으로 맞춘다.
//  - top5: 신호가 나면 사고, 체결되면 +3% 지정가 매도를 한투에 걸어 둔다. 손절·11:00이면 그 주문의 가격을 바로 낮춘다(정정 한 번). 정정이 거절되면 취소 → 확인(그 사이 체결 반영) → 남은 수량만 판다.
//  - 직접: 사용자가 두 번 확인한 주문만 낸다. 자동 규칙은 직접 산 주식을 팔지 않는다(사용자가 누른 긴급 전량 매도만 예외).
//  - 손절·청산 주문은 다른 조회보다 먼저 보낸다(kis.js urgent).
const M = require('./market');

const FEE = 0.00015, TAX = 0.002;   // 수수료, 매도 때 거래세(주식)
const UNKNOWN_MS = 300e3;     // 접수됐는지 모르는 주문은 이만큼 같은 종목 새 주문을 막는다
const BUY_STALE = 40e3, EXIT_STALE = 8e3;   // 안 채워진 주문을 취소하고 다시 내는 시간
const TP_GRACE = 10e3;        // +3%에 닿았는데 걸어 둔 매도가 안 채워지면 이만큼 기다렸다 직접 판다
const MISMATCH_MS = 180e3;
const MAX_BUYS = 40, MAX_SELLS = 200;
const SLEEVE_STOP = 0.15;     // top5 몫 고점 대비 손실 한도
const LATE_MIN = 5;           // 사는 시간(기본 09:30까지)에 난 신호만, 늦어도 1분 뒤까지 보낸다(#buyTo)
const LOST_SELL_MS = 30e3;    // 응답을 못 받은 매도가 이만큼 지나고 내역을 세 번 읽어도 없으면 접수 안 된 것으로 본다(손절을 오래 막지 않게). 정정은 원래 주문이 아직 살아 있을 때만
const OPEN = 9 * 60, BUY_FROM = 9 * 60 + 1, END = 15 * 60 + 19, SETTLE = 15 * 60 + 40;
const stockStep = (p) => (p < 2000 ? 1 : p < 5000 ? 5 : p < 20000 ? 10 : p < 50000 ? 50 : p < 200000 ? 100 : p < 500000 ? 500 : 1000);
const up = (x) => { const s = stockStep(x); return Math.ceil(x / s - 1e-9) * s; };
const down = (x) => { const s = stockStep(x); return Math.max(s, Math.floor(x / s + 1e-9) * s); };
const buyPx = (p) => up(p * 1.003);
const sellPx = (p, tries = 0) => down(p * (1 - 0.01 * Math.min(3, 1 + tries)));
const mins = (t) => +t.slice(0, 2) * 60 + +t.slice(2, 4);
const won = (n) => Math.round(n).toLocaleString('ko-KR');
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const newSleeve = () => ({ cash: null, units: 0, nav: 1, peakNav: 1, share: null, pos: {}, days: [], today: null, pnl: 0 });   // pnl: 처음부터의 손익(원). 몫을 다시 잡아 넣고 뺀 돈은 빠진다

class Desk {
  // follow: FocusBook, price(code): 지금 한투 가격(실시간, 끊기면 REST) → 숫자|null, live(code): 실시간 가격만(기다리지 않음)
  constructor({ broker, engine, follow, price, live = () => null, noticeOn = () => false, names = () => null, state, old = null, shares = { top5: 0.5, direct: 0 }, slots = 5, save, now = Date.now, notify = () => {}, later = (fn, ms) => setTimeout(fn, ms) }) {
    Object.assign(this, { broker, engine, follow, price, live, noticeOn, names, shares, slots, save, now, notify, later });
    this.s = state && state.v === 1 ? state : this.#migrate(old);
    for (const i of this.s.intents) i.lost = true;   // 보내던 중에 꺼졌다: 내역에서 찾는다
    this.busy = new Map(); this.loose = []; this.tpWait = {}; this.exitTry = {}; this.nextSync = 0; this.synced = false; this.errors = 0;
    this.#seedFees();
  }
  // 수수료·세금은 손익에서 빼지 않고 따로 보여 준다(사용자 결정 2026-12-29). 돈 계산(cash·nav)은 그대로 뺀 값이고, 여기서는 쓴 비용만 센다
  // fees 처음부터 낸 돈, feeR 그날 몫에 대한 비율의 합(수익률에 되돌려 더할 값), today.fee·days[].fee 그날 낸 돈
  #seedFees() {
    for (const [k, L] of Object.entries(this.s.sleeves)) {
      if (L.fees !== undefined) continue;
      L.fees = 0; L.feeR = 0;
      for (const f of this.s.fills) if ((f.sleeve || 'top5') === k) this.#addFee(L, f.day, f.side, (f.qty || 0) * (f.avg || f.price || 0));
    }
  }
  #addFee(L, day, side, amt) {
    const fee = amt * (side === 'buy' ? FEE : FEE + TAX), d = L.today?.day === day ? L.today : L.days.find((x) => x.day === day), cap = d ? (d.start || 0) + (d.in || 0) : 0;
    L.fees += fee; if (d) d.fee = (d.fee || 0) + fee; if (cap > 0) L.feeR += fee / cap;
  }
  // 2.9까지의 top5 장부(focus-exec.json)를 이어받는다. 그때 들고 있던 주식은 첫 잔고에서 넘겨받는다
  #migrate(old) {
    const s = { v: 1, day: null, orders: {}, intents: [], fills: [], slip: [], nonces: [], halted: null, paused: false, count: { day: null, buys: 0, sells: 0 }, sleeves: { top5: newSleeve(), direct: newSleeve() } };
    if (old && old.v === 1 && old.cash !== null) {
      const t = s.sleeves.top5, nav = old.units ? (old.today?.end ?? old.cash) / old.units : 1;
      Object.assign(t, { cash: old.cash, units: old.units, nav, peakNav: Math.max(old.peakNav || 1, nav), share: old.share, days: old.days || [], today: old.today || null, pnl: [...(old.days || []), ...(old.today ? [old.today] : [])].reduce((a, d) => a + (d.start > 0 && Number.isFinite(d.end) ? d.end - (d.in || 0) - d.start : 0), 0) });
      s.fills = old.fills || []; s.halted = old.halted || null; s.paused = !!old.paused; s.adopt = true;
    }
    return s;
  }

  // ---- 읽기 ----
  #day() { return M.dayKst(this.now()); }
  qty(sleeve, code) { return this.s.sleeves[sleeve].pos[code]?.qty || 0; }
  get codes() { return [...new Set([...Object.keys(this.s.sleeves.top5.pos), ...Object.keys(this.s.sleeves.direct.pos), ...Object.values(this.s.orders).filter((o) => o.open).map((o) => o.code), ...(this.follow?.s?.codes || [])])]; }
  open(sleeve, code) { return Object.values(this.s.orders).filter((o) => o.open && (!sleeve || o.sleeve === sleeve) && (!code || o.code === code)); }
  flat(sleeve) { return !Object.keys(this.s.sleeves[sleeve].pos).length && !this.open(sleeve).length && !this.s.intents.some((i) => i.sleeve === sleeve); }
  // 전량 매도가 끝났는지 주력 엔진이 묻는다: 남은 주식·미체결·확인 대기 수
  left() {
    const all = this.#liqAll();
    return ['top5', 'direct'].reduce((n, k) => n + (k === 'direct' && !all ? 0 : Object.values(this.s.sleeves[k].pos).reduce((a, p) => a + p.qty, 0) + this.open(k).length + this.s.intents.filter((i) => i.sleeve === k).length), 0);
  }
  #liqAll() { return this.engine?.s?.liquidate === '긴급정지'; }   // 손실 한도 정지는 직접 산 주식을 팔지 않는다
  #stopped() { const e = this.engine?.s || {}; return !!this.s.halted || this.s.paused || !!e.liquidate || (e.status && e.status !== 'running') || (e.breaches || 0) > 0; }
  #px(code) { return this.live(code) || this.px?.[code] || null; }
  held(k) { return Object.entries(this.s.sleeves[k].pos).reduce((a, [c, p]) => a + p.qty * (this.#px(c) || p.cost / p.qty), 0); }
  value(k) { return (this.s.sleeves[k].cash || 0) + this.held(k); }
  nav(k) { const s = this.s.sleeves[k]; return s.units > 0 ? this.value(k) / s.units : s.nav; }
  // 아직 안 채워진 매수에 묶인 돈
  reserved(k) {
    return this.open(k).filter((o) => o.side === 'buy').reduce((a, o) => a + (o.qty - o.filled) * o.price * (1 + FEE), 0)
      + this.s.intents.filter((i) => i.sleeve === k && i.side === 'buy').reduce((a, i) => a + i.qty * i.price * (1 + FEE), 0);
  }
  // 지금 쓸 수 있는 돈: 몫 현금·실제 예수금·계좌의 비율(방금 바꾼 비율도 바로) 중 가장 작은 것
  free(k) { return Math.max(0, this.#room(k)); }
  #room(k) { const other = k === 'top5' ? 'direct' : 'top5'; return Math.min(this.s.sleeves[k].cash || 0, (this.bal?.cash ?? Infinity) - this.reserved(other), (this.total ?? Infinity) * (this.shares[k] || 0) - this.held(k)) - this.reserved(k); }

  // ---- 체결 장부 ----
  // 통보로 센 수량(n)과 조회한 수량(r) 중 확실한 쪽. 통보가 끝난 지 20초가 지났으면 조회가 기준이다
  #apply(o) {
    const n = o.nq || 0, r = o.rq || 0, trust = o.rAt && o.rAt - (o.nAt || 0) > 20e3;
    const q = trust ? r : Math.max(n, r), amt = q === r ? o.ra || 0 : o.na || 0, dq = q - o.filled, da = amt - o.amt;
    if (!dq && Math.abs(da) < 1) return false;
    const L = this.s.sleeves[o.sleeve], p = L.pos[o.code] ||= { qty: 0, cost: 0 };
    if (o.side === 'buy') { p.qty += dq; p.cost += da; if (L.cash !== null) L.cash -= da * (1 + FEE); }
    else { const avg = dq < 0 && o.basis ? o.basis : p.qty ? p.cost / p.qty : 0; o.basis ??= avg; p.qty -= dq; p.cost -= avg * dq; if (L.cash !== null) L.cash += da * (1 - FEE - TAX); }
    if (L.cash !== null) this.#addFee(L, this.s.day, o.side, da);
    if (p.qty <= 0) delete L.pos[o.code];
    o.filled = q; o.amt = amt;
    if (q >= o.qty) o.open = false;
    const avg = q ? amt / q : 0, f = this.s.fills.find((x) => x.id === o.id && x.day === this.s.day);
    if (f) Object.assign(f, { qty: q, price: Math.round(avg), avg }); else this.s.fills.unshift({ id: o.id, day: this.s.day, at: M.isoKst(this.now()), code: o.code, side: o.side, qty: q, price: Math.round(avg), avg, sleeve: o.sleeve, kind: o.kind, why: o.ref?.why || null, pnl: null });
    const g = this.s.fills.find((x) => x.id === o.id && x.day === this.s.day);
    if (o.side === 'sell' && o.basis) { g.cost = Math.round(o.basis * q * (1 + FEE)); g.pnl = Math.round(amt * (1 - FEE - TAX) - g.cost); }
    if (!q) this.s.fills = this.s.fills.filter((x) => x !== g);
    this.s.fills.length = Math.min(this.s.fills.length, 1000);   // 기록 탭이 보여 주는 단타·직접 매매 내역
    if (dq > 0 && (q >= o.qty || !o.told)) {   // 한 주문이 여러 번 나뉘어 체결돼도 처음과 끝에만 알린다
      o.told = true;
      this.notify(`${o.sleeve === 'top5' ? '단타' : '직접'} ${o.side === 'buy' ? '매수' : '매도'} 체결`, `${this.names(o.code) || o.code} ${q}${q < o.qty ? `/${o.qty}` : ''}주 · ${won(avg)}원 (모의)`);
    }
    if (o.sleeve === 'top5') this.#toBook(o.code, o);
    if (q >= o.qty) this.#slip(o);
    return true;
  }
  // 신호 장부에 실제 산 값·판 값을 알려 준다(화면·리포트·+3%/−2% 기준이 모두 실제 체결가)
  #toBook(code, o) {
    if (!this.follow?.filled) return;
    const L = Object.values(this.s.orders).filter((x) => x.sleeve === 'top5' && x.code === code && x.filled > 0), sum = (side) => L.filter((x) => x.side === side).reduce((a, x) => [a[0] + x.filled, a[1] + x.amt], [0, 0]);
    const [bq, ba] = sum('buy'), [sq, sa] = sum('sell');
    this.follow.filled(code, { buy: bq ? ba / bq : null, sell: sq ? sa / sq : null, done: !this.qty('top5', code) && sq > 0, why: o.side === 'sell' && o.kind === 'tp' ? '익절' : null });
  }
  // 닿은 가격 → 신호 가격 → 체결 가격 차이 기록(실전 전환 점검용)
  #slip(o) {
    if (!o.ref || o.slipped) return;
    o.slipped = true;
    const avg = o.amt / o.filled;
    this.s.slip.unshift({ day: this.s.day, code: o.code, side: o.side, kind: o.kind, why: o.ref.why || null, aim: o.ref.aim ?? null, touch: o.ref.touch, touchAt: o.ref.at, sentAt: o.at, limit: o.price, fill: +avg.toFixed(2), doneAt: this.now(), diff: +((avg / o.ref.touch - 1) * (o.side === 'buy' ? 1 : -1)).toFixed(6), src: o.ref.src || null });
    this.s.slip.length = Math.min(this.s.slip.length, 300);
  }
  // 한투 체결통보. 우리가 낸 주문이면 바로 반영하고, 아직 번호를 못 받은 주문이면 잠깐 들고 있는다
  onNotice(n) {
    const o = this.s.orders[n.id];
    if (!o) {
      if (this.s.intents.length) this.loose = [...this.loose.filter((x) => this.now() - x.at < 30e3), { ...n, at: this.now() }];   // 정정은 답보다 체결통보가 먼저 올 수 있다
      const own = Object.values(this.s.orders).find((x) => x.id === n.orig);
      if (own) this.#later(own.code, 0);   // 정정·취소 통보
      return;
    }
    if (n.refused) { o.open = false; o.refused = true; const p = this.s.orders[o.from]; if (p?.next === o.id) { delete p.next; p.open = p.filled < p.qty; p.noAmend = true; this.nextSync = 0; } }   // 정정이 거부되면 원래 주문이 살아 있다
    else if (n.filled && n.qty > 0 && n.price > 0) {
      // 같은 통보가 두 번 오면 한 번만 센다. 같은 초에 똑같은 체결이 정말 두 번이었다면 적게 세지만, 곧 조회로 맞춰진다(많이 세면 남의 주식을 팔 수 있다)
      const key = `${n.time}/${n.qty}/${n.price}`;
      if (n.time && (o.nk ||= []).includes(key)) { this.nextSync = 0; return; }
      if (n.time) o.nk = [...o.nk, key].slice(-60);
      const room = o.qty - (o.nq || 0), q = Math.min(room, n.qty);
      if (q <= 0) return;
      o.nq = (o.nq || 0) + q; o.na = (o.na || 0) + q * n.price; o.nAt = this.now();
      this.#apply(o);
    }
    this.save(this.s);
    this.#later(o.code, 0);
  }

  // ---- 주문 ----
  async #place({ sleeve, code, side, qty, price, kind, ref = null, from = null }, { guard = () => true } = {}) {   // from: 이 주문을 정정해서 낸다
    const c = this.s.count, now = this.now();
    if (side === 'buy' && c.buys >= MAX_BUYS) throw bad('오늘 매수 주문 수 한도에 닿았어요.', 409);
    if (side === 'sell' && c.sells >= MAX_SELLS) throw bad('오늘 매도 주문 수 한도에 닿았어요.', 409);
    c[side === 'buy' ? 'buys' : 'sells']++;
    const it = { key: `${now}-${++this.seqNo || (this.seqNo = 1)}`, sleeve, code, side, qty, price, kind, ref, at: now, known: this.seen || [], ...(from ? { from } : {}) }, rank = kind === 'tp' ? 1 : side === 'sell' || sleeve === 'direct' ? 2 : 1.9 - 0.01 * Math.max(0, this.follow?.s?.codes?.indexOf(code) ?? 0);   // 여러 종목이 몰리면: 팔기 → 사기(1위부터) → 익절 걸기
    this.s.intents.push(it);
    this.save(this.s);   // 보내기 전에 기록한다. 저장이 안 되면 예외가 나서 주문하지 않는다
    let id;
    const go = () => { const ok = guard(); if (ok) it.at = this.now(); return ok; };
    try { id = from ? await this.broker.amend(this.s.orders[from], price, go, rank) : await this.broker.order({ side, code, qty, price }, go, rank); }
    catch (e) {
      if (!e.definite) { it.lost = true; this.nextSync = 0; this.save(this.s); this.#find(1500); throw e; }   // 접수됐을 수도 있다: 내역에서 찾는다
      this.s.intents = this.s.intents.filter((x) => x !== it);
      if (e.busy) c[side === 'buy' ? 'buys' : 'sells']--;
      this.save(this.s);
      throw e;
    }
    return this.#bind(it, id, this.broker.sent?.get(id));
  }
  #find(ms) { try { this.later(() => { this.recheck().then(() => { if (this.s.intents.some((i) => i.lost)) this.#find(4000); }); }, ms); } catch { /* 다음 점검 때 */ } }
  #bind(it, id, raw) {
    this.s.intents = this.s.intents.filter((x) => x.key !== it.key);
    const o = this.s.orders[id] = { id, sleeve: it.sleeve, code: it.code, side: it.side, qty: it.qty, price: it.price, kind: it.kind, ref: it.ref, at: it.at, filled: 0, amt: 0, open: true, ...(it.from ? { from: it.from } : {}), ...(raw || {}) };
    const old = this.s.orders[it.from]; if (old) { old.open = false; old.next = id; }
    const mine = this.loose.filter((n) => n.id === id); this.loose = this.loose.filter((n) => n.id !== id);
    for (const n of mine) this.onNotice(n);
    this.save(this.s);
    return o;
  }
  // 취소하고, 내역을 다시 읽어 그 사이 체결까지 반영한다. 다 닫혔으면 true
  async #cancel(list, urgent = false) {
    for (const o of list) {
      try { await this.broker.cancel(o, urgent); } catch (e) { this.error = `주문 취소: ${e.message}`; }   // 이미 체결됐을 수 있다 → 아래 조회로 확인
    }
    await this.#orders({ fresh: true, urgent });
    return list.every((o) => !this.s.orders[o.id]?.open);
  }

  // ---- 대조 ----
  async #orders(opt = {}, day = this.#day()) {
    const at = this.now(), list = await this.broker.orders(day, opt);
    if (day !== this.s.day) return;
    this.seen = list.map((o) => o.id);
    for (const r of list) {
      let o = this.s.orders[r.id];
      if (!o) {   // 응답을 못 받은 주문 찾기: 보내기 전에 이미 있던 주문과는 잇지 않는다
        const it = this.s.intents.find((i) => i.lost && i.code === r.code && i.side === r.side && (i.from && r.orig ? r.orig === i.from : i.qty === r.qty && !r.orig) && !i.known.includes(r.id) && Date.parse(r.at) >= i.at - 60e3);
        if (!it) continue;
        o = this.#bind(it, r.id, { rawId: r.rawId, branch: r.branch });
      }
      if (o.from && r.qty > 0) o.qty = r.qty;   // 정정 직전에 일부가 팔렸으면 그만큼 적다
      Object.assign(o, { rawId: r.rawId, branch: r.branch, rq: r.filled, ra: r.filled * r.avgPrice, rAt: at });
      this.#apply(o);
      if (!r.open && !(o.nq > r.filled && at - (o.nAt || 0) < 20e3)) o.open = false; else if (r.open && o.filled < o.qty && !o.refused && !o.next) o.open = true;
    }
    const row = new Map(list.map((r) => [r.id, r]));
    for (const o of Object.values(this.s.orders)) {   // 정정 거부 통보를 놓쳤다: 새 주문은 안 살아 있고 원래 주문이 살아 있으면 되돌린다
      const b = row.get(o.next); if (!o.next || !row.get(o.id)?.open || b?.open || b?.filled || at - (this.s.orders[o.next]?.at || 0) < (b ? 5e3 : 30e3)) continue;   // 새 주문이 내역에 늦게 뜰 수 있다
      if (this.s.orders[o.next]) this.s.orders[o.next].open = false;
      delete o.next; o.noAmend = true; o.open = o.filled < o.qty;
    }
    for (const o of Object.values(this.s.orders)) if (o.open && !this.seen.includes(o.id) && at - o.at > UNKNOWN_MS) o.open = false;   // 내역에 없는 주문
    for (const i of this.s.intents) if (i.lost) i.looks = (i.looks || 0) + 1;
    this.s.intents = this.s.intents.filter((i) => !i.lost || !(at - i.at >= UNKNOWN_MS || (i.side === 'sell' && at - i.at >= LOST_SELL_MS && i.looks >= 3 && (!i.from || row.get(i.from)?.open))));
  }
  async #balance(opt = {}) {
    const bal = await this.broker.balance(opt), now = this.now(), s = this.s, core = new Set(this.engine?.coreCodes?.() || []);
    this.bal = bal; this.balAt = now;
    this.px = Object.fromEntries(bal.holdings.map((h) => [h.code, h.price]));
    const have = Object.fromEntries(bal.holdings.map((h) => [h.code, h]));
    if (s.adopt) {   // 예전 장부에서 넘어온 첫날: 그 장부가 들고 있던 주식을 top5 몫으로. ETF 단타가 남긴 것도 여기로 와서 팔린다
      for (const h of bal.holdings) if (!core.has(h.code) && (this.follow?.codes?.includes(h.code) || ['122630', '114800'].includes(h.code)) && !this.qty('top5', h.code)) s.sleeves.top5.pos[h.code] = { qty: h.qty, cost: h.qty * h.avgPrice };
      delete s.adopt; s.rebase = true;
    }
    // 장부보다 잔고가 적으면(체결을 놓침) 3분 지켜보고 잔고에 맞춘다. 잔고가 더 많으면 앱 밖에서 산 것이라 손대지 않는다
    this.foreign = {};
    const quiet = (c) => !s.intents.some((i) => i.code === c) && !Object.values(s.orders).some((o) => o.code === c && now - Math.max(o.nAt || 0, o.at) < 15e3);
    for (const c of new Set([...this.#held(), ...bal.holdings.map((h) => h.code).filter((x) => !core.has(x))])) {
      const mine = this.qty('top5', c) + this.qty('direct', c), real = have[c]?.qty || 0;
      if (real > mine) this.foreign[c] = real - mine;
      if (real >= mine) { if (s.miss) delete s.miss[c]; continue; }
      (s.miss ||= {})[c] ||= now;
      if (now - s.miss[c] < MISMATCH_MS || !quiet(c)) continue;
      let cut = mine - real;
      for (const k of ['top5', 'direct']) { const p = s.sleeves[k].pos[c], q = Math.min(cut, p?.qty || 0); if (!q) continue; const px = have[c]?.price || p.cost / p.qty; s.sleeves[k].cash += q * px * (1 - FEE - TAX); this.#addFee(s.sleeves[k], s.day, 'sell', q * px); p.cost -= p.cost / p.qty * q; p.qty -= q; cut -= q; if (!p.qty) delete s.sleeves[k].pos[c]; }
      delete s.miss[c]; s.rebase = true;
      this.notify('주문 장부를 잔고에 맞췄어요', `${this.names(c) || c}: 앱 기록보다 계좌에 ${mine - real}주 적어서 계좌 기준으로 고쳤어요.`);
      if (!this.qty('top5', c)) this.follow?.filled?.(c, { done: true });
    }
    this.#sleeves(bal, now);
  }
  #held() { return [...Object.keys(this.s.sleeves.top5.pos), ...Object.keys(this.s.sleeves.direct.pos)]; }
  // 몫의 현금 맞추기: 하루 한 번(또는 비율이 바뀌면) 계좌 총액 × 비율로 다시 잡는다. 수익률(nav)은 그대로 이어진다
  #sleeves(bal, now) {
    const s = this.s, day = this.#day(), total = bal.cash + bal.holdings.reduce((a, h) => a + h.qty * h.price, 0);
    this.total = total;
    for (const k of ['top5', 'direct']) {
      const L = s.sleeves[k], share = this.shares[k] || 0, busy = this.open(k).length || s.intents.some((i) => i.sleeve === k);
      const pre = Math.round(this.value(k));
      L.pnl += (this.nav(k) - L.nav) * L.units;
      if (L.today?.day !== day) {   // 하루의 시작은 전날 마지막 평가액: 밤사이 오르내린 것도 그날 손익이다
        if (L.today) L.days = [...L.days, { day: L.today.day, start: L.today.start, end: L.today.end ?? L.today.start, in: L.today.in || 0, ...(L.today.fee && { fee: L.today.fee }), ...(Number.isFinite(L.today.ret) ? { ret: L.today.ret } : {}) }].slice(-250);
        L.today = { day, start: L.today ? L.today.end ?? L.today.start : pre, in: 0, nav0: L.nav };   // 하루 수익률은 기준가로: 비율을 바꾼 날에도 맞는다
      }
      const due = L.cash === null || L.share !== share || L.on !== day || s.rebase;
      if (due && !busy && (k === 'direct' || !Object.keys(L.pos).length)) {
        const nav = this.nav(k), first = L.cash === null;
        L.cash = Math.max(0, Math.round(total * share - this.held(k)));
        L.nav = nav; const v = this.value(k); L.units = v > 0 ? v / nav : 0;
        if (k === 'top5' && L.share !== null && L.share !== share) this.notify('단타 몫 다시 잡기', `계좌의 ${Math.round(L.share * 100)}% → ${Math.round(share * 100)}% · ${won(v)}원`);
        else if (k === 'top5' && first && v > 0) this.notify('단타 모의 주문 시작', `단타 몫 ${won(v)}원 (계좌의 ${Math.round(share * 100)}%)`);
        if (L.today.start > 0) L.today.in = (L.today.in || 0) + Math.round(v) - pre; else Object.assign(L.today, { start: Math.round(v), in: 0 });
        L.share = share; L.on = day;
        if (k === 'top5') s.rebase = false;
      }
      const v = Math.round(this.value(k)), nav = this.nav(k);
      if (L.today.nav0 > 0) L.today.ret = nav / L.today.nav0 - 1;
      L.today.end = v; L.nav = nav; L.peakNav = Math.max(L.peakNav || nav, nav);
    }
    const t = s.sleeves.top5;
    if (!s.halted && t.units > 0 && t.nav <= t.peakNav * (1 - SLEEVE_STOP)) {
      s.halted = `단타 몫이 고점 대비 ${Math.round(SLEEVE_STOP * 100)}% 넘게 줄어 멈췄습니다.`;
      this.notify('단타 멈춤', s.halted);
    }
  }
  sync(opt = {}) {
    return this.syncing ||= (async () => { await this.#orders(opt); await this.#balance(opt); this.synced = true; this.updatedAt = M.isoKst(this.now()); this.save(this.s); })().finally(() => { this.syncing = null; });
  }

  // ---- 돌리기 ----
  #session() { const m = M.minuteKst(this.now()), w = M.weekday(this.#day()); return w >= 1 && w <= 5 && m >= OPEN + M.lateOf(this.#day()) && m <= SETTLE; }
  #trading() { return this.#session() && M.minuteKst(this.now()) <= END; }
  // 10초마다: 장부 대조(1분마다, 미체결이 있고 통보가 없으면 10초마다)와 종목별 점검
  async tick({ fresh = true } = {}) {
    this.fresh = fresh;
    const day = this.#day(), now = this.now(), s = this.s;
    if (!this.#session()) { this.why = '장 시간이 아니에요.'; return; }
    if (s.day && s.day !== day && (this.open().length || s.intents.length) && (this.oldTry = (this.oldTry || 0) + 1) <= 5) {   // 어제 끝난 주문의 체결을 마저 적고 하루를 넘긴다
      for (const i of s.intents) i.lost = true;
      try { await this.#orders({ fresh: true }, s.day); for (const o of this.open()) o.open = false; s.intents = []; } catch (e) { this.error = e.message; return; }
    }
    if (s.day !== day) { this.oldTry = 0; Object.assign(s, { day, orders: {}, intents: [], miss: {}, count: { day, buys: 0, sells: 0 } }); this.tpWait = {}; this.exitTry = {}; this.seen = []; this.synced = false; this.nextSync = 0; this.save(s); }
    try {
      const wait = this.open().some((o) => o.kind !== 'tp') || s.intents.length;
      if (now >= this.nextSync || !this.synced) { this.nextSync = now + (wait && !this.noticeOn() ? 9e3 : 55e3); await this.sync(); this.error = null; this.errors = 0; }
    } catch (e) { this.nextSync = 0; if (++this.errors === 3 || this.error !== e.message) console.error('주문 데스크:', e.message); this.error = e.message; }
    await this.kick();
  }
  // 실시간이 다시 붙었을 때: 계좌를 바로 다시 읽고 이어 간다
  async recheck() { if (!this.synced || !this.#session()) return; try { await this.sync({ fresh: true, urgent: true }); this.nextSync = this.now() + 55e3; await this.kick(); } catch (e) { this.nextSync = 0; this.error = e.message; } }
  // 신호·가격·체결이 바뀌면 바로 부른다
  async kick(codes) {
    if (!this.synced || !this.#trading()) return;
    const want = new Set(this.#wants().map((w) => w.code)), all = codes || [...new Set([...want, ...Object.keys(this.s.sleeves.top5.pos), ...this.open('top5').map((o) => o.code), ...(this.#liqAll() ? [...Object.keys(this.s.sleeves.direct.pos), ...this.open('direct').map((o) => o.code)] : [])])];
    await Promise.all(all.map((c) => this.#run(c)));
    this.#explain(want);
  }
  #buyTo() { return (this.follow?.when?.to ?? 570) + 1; }
  #wants() { return this.s.halted || this.engine?.s?.liquidate ? [] : this.follow?.wants(this.#day()) || []; }
  #later(code, ms) { try { this.later(() => { this.kick([code]).catch((e) => console.error('주문 데스크:', e.message)); }, ms); } catch { /* 다음 점검 때 */ } }
  // 종목마다 한 줄로. 도는 중에 또 부르면 끝나고 한 번 더
  #run(code) {
    const b = this.busy.get(code);
    if (b) { b.again = true; return b.p; }
    const x = { again: false };
    x.p = (async () => {
      try { do { x.again = false; await this.#step(code); if (this.#liqAll()) await this.#liqDirect(code); } while (x.again); }
      catch (e) { this.error = e.message; if (!e.quiet) console.error('주문 데스크:', code, e.message); }
      finally { this.busy.delete(code); }
    })();
    this.busy.set(code, x);
    return x.p;
  }
  async #step(code) {
    const s = this.s, now = this.now();
    if (!this.#trading() || s.intents.some((i) => i.sleeve === 'top5' && i.code === code)) return;   // 결과를 모르는 주문이 있으면 기다린다
    const want = this.#wants().find((w) => w.code === code), qty = this.qty('top5', code), open = this.open('top5', code);
    if (!want) {   // 팔 차례(익절·손절·11:00·직접 매도·멈춤)
      const exit = this.follow?.exitOf?.(code) || {}, tp = open.filter((o) => o.kind === 'tp');
      if (exit.why === '익절' && tp.length && qty) {   // 걸어 둔 +3% 매도가 채워지길 잠깐 기다린다
        this.tpWait[code] ||= now;
        if (now - this.tpWait[code] < TP_GRACE) { this.#later(code, TP_GRACE - (now - this.tpWait[code]) + 50); return; }
      }
      const old = open.filter((o) => o.kind !== 'exit' || now - o.at >= EXIT_STALE);
      const why = { why: exit.why || (s.halted ? '멈춤' : this.engine?.s?.liquidate ? '전량 매도' : '남은 주식 정리'), touch: exit.touch, at: exit.at, aim: exit.aim, src: exit.src }, one = open[0];
      if (old.length === 1 && open.length === 1 && one.side === 'sell' && one.rawId && !one.noAmend && one.qty - one.filled === qty) return this.#exit('top5', code, qty, why, one);   // 걸어 둔 매도의 가격만 바로 낮춘다
      if (old.length) { if (!await this.#cancel(old, 2)) { this.#later(code, 1500); return; } this.save(s); }
      if (this.open('top5', code).length) { this.#later(code, EXIT_STALE); return; }
      const left = this.qty('top5', code);
      if (!left) { delete this.exitTry[code]; return; }
      return this.#exit('top5', code, left, why);
    }
    delete this.tpWait[code];
    const buys = open.filter((o) => o.side === 'buy'), sells = open.filter((o) => o.side === 'sell');
    if (buys.length) {
      if (this.#stopped() || now - buys[0].at >= BUY_STALE) { await this.#cancel(buys); this.save(s); this.#later(code, 100); } else this.#later(code, BUY_STALE - (now - buys[0].at) + 50);
      return;
    }
    if (qty) {   // 산 것은 +3% 지정가를 걸어 둔다
      const aim = up(s.sleeves.top5.pos[code].cost / qty * (1 + this.follow.tpOf(code)));
      const ok = sells.length === 1 && sells[0].kind === 'tp' && sells[0].qty - sells[0].filled === qty;
      if (ok || (this.tpFail?.[code] || 0) >= 3) return;
      if (sells.length) { if (!await this.#cancel(sells)) return; }
      const left = this.qty('top5', code);
      if (!left) return;
      try { await this.#place({ sleeve: 'top5', code, side: 'sell', qty: left, price: aim, kind: 'tp', ref: { why: '익절', aim, touch: aim, at: now, src: '걸어 둔 주문' } }, { guard: () => this.qty('top5', code) === left && this.#wants().some((w) => w.code === code) }); }
      catch (e) { if (!e.definite) throw e; (this.tpFail ||= {})[code] = (this.tpFail[code] || 0) + 1; this.error = `익절 매도 걸기: ${e.message}`; this.#later(code, 5000); }
      return;
    }
    // 새로 사기
    const m = M.minuteKst(now), k = `${s.day}-${code}`, sent = Object.values(s.orders).filter((o) => o.sleeve === 'top5' && o.code === code);
    if (sent.some((o) => o.side === 'sell' || o.filled) || this.#stopped() || this.fresh === false) return;
    const no = (this.buyFail ||= {})[k] || { n: 0, at: 0 };
    if (m < BUY_FROM + M.lateOf(this.#day()) || m > this.#buyTo() || m - mins(want.t) > LATE_MIN || sent.length >= 3 || no.n >= 3) { this.follow?.missed?.(code, no.n ? '주문이 거절됐어요' : sent.length ? '주문이 안 채워졌어요' : '신호를 늦게 받았어요'); return; }
    if (now < no.at) return;
    const px0 = await this.price(code);
    if (!px0) { this.error = `${this.names(code) || code}: 증권사 가격을 못 받아 사지 않았어요.`; return; }
    const px = buyPx(px0), one = px * (1 + FEE), V = this.value('top5'), plan = this.follow.s?.plan, slot = plan?.w?.[code] ? V * plan.w[code] : V / this.slots;
    const cap = Math.min(this.free('top5') - this.#ahead(code, V), plan ? V * plan.cap : Infinity);   // 앞 순위가 살 돈은 남겨 둔다
    let n = Math.floor(Math.min(cap, slot) * 0.995 / one);
    if (n === 0 && one > slot * 0.995 && one <= cap * 0.995) n = 1;   // 1주가 한 칸보다 비싸면 남은 돈으로 1주만
    if (n < 1) { this.follow?.missed?.(code, one > cap && plan ? '앞 순위에 쓰고 돈이 모자랐어요' : '1주 값이 몫보다 커요'); return; }
    try {
      await this.#place({ sleeve: 'top5', code, side: 'buy', qty: n, price: px, kind: 'buy', ref: { why: '신호', touch: want.touch || px0, at: want.at || now, src: want.src } },
        { guard: () => !this.#stopped() && M.minuteKst(this.now()) <= this.#buyTo() && M.minuteKst(this.now()) - mins(want.t) <= LATE_MIN && this.#wants().some((w) => w.code === code) });
      this.#later(code, this.noticeOn() ? BUY_STALE : 3000);
      if (!this.noticeOn()) this.nextSync = 0;
    } catch (e) { if (!e.definite) throw e; this.error = `단타 매수 거절: ${e.message}`; this.buyFail[k] = { n: no.n + 1, at: this.now() + 4000 }; this.#later(code, 4100); }
  }
  // 나보다 앞 순위인데 아직 못 산 종목 몫(안 채워져 취소한 주문은 다시 낼 수 있으니 계속 남겨 둔다)
  #ahead(code, V) {
    const { plan, codes = [], pos = {} } = this.follow.s || {}, i = codes.indexOf(code);
    if (!plan || i < 1) return 0;
    const sent = (c) => Object.values(this.s.orders).some((o) => o.sleeve === 'top5' && o.code === c && (o.open || o.filled)) || this.s.intents.some((x) => x.sleeve === 'top5' && x.code === c);
    return codes.slice(0, i).reduce((a, c) => a + (pos[c]?.exit || sent(c) ? 0 : V * (plan.w[c] || 0)), 0);
  }
  // 파는 주문. 거절되면 잔고·주문을 새로 읽고(이미 팔렸으면 거기서 끝) 간격을 늘려 다시 낸다
  async #exit(sleeve, code, qty, ref, from = null) {
    const x = this.exitTry[code] ||= { n: 0, at: 0 }, now = this.now();
    if (now < x.at) { this.#later(code, x.at - now + 50); return; }
    const px = await this.price(code) || this.px?.[code];
    if (!px) { this.error = `${this.names(code) || code}: 가격을 못 받아 다시 시도해요.`; x.at = now + 3000; this.#later(code, 3050); return; }
    let same = true;
    if (from && sellPx(px, x.n) === from.price) { this.nextSync = 0; this.#later(code, EXIT_STALE + 50); return; }   // 바꿀 가격이 없으면 그대로 기다린다(하루 매도 수를 아낀다)
    try {
      await this.#place({ sleeve, code, side: 'sell', qty, price: sellPx(px, x.n), kind: 'exit', ref: { ...ref, touch: ref.touch || px, at: ref.at || now }, from: from?.id },
        { guard: () => (same = this.qty(sleeve, code) === qty && (!from || from.open) && !this.open(sleeve, code).some((o) => o.side === 'sell' && o !== from)) });   // 줄 서는 사이 체결이 더 들어왔으면 다시 센다
      x.n++;
      if (!this.noticeOn()) { this.nextSync = 0; }
      this.#later(code, EXIT_STALE + 50);
    } catch (e) {
      if (!same) { this.#later(code, 50); return; }
      if (from && e.definite) { from.noAmend = true; this.error = `매도 정정 거절: ${e.message}`; this.#later(code, 0); return; }   // 취소하고 새로 파는 길로
      x.n++; x.at = this.now() + Math.min(60e3, 2000 * 2 ** Math.min(5, x.n));
      this.error = `매도 거절: ${e.message}`;
      if (x.n === 3) this.notify('단타 매도 확인 필요', `${this.names(code) || code} 매도가 계속 거절돼요: ${e.message}. 잔고를 확인하며 다시 시도합니다.`);
      try { await this.sync({ fresh: true, urgent: true }); } catch { /* 다음에 다시 */ }
      this.#later(code, Math.max(100, x.at - this.now()));
      if (!e.definite) e.quiet = true;
    }
  }
  async #liqDirect(code) {
    const open = this.open('direct', code).filter((o) => o.kind !== 'exit' || this.now() - o.at >= EXIT_STALE);
    if (open.length && !await this.#cancel(open, 2)) return;
    const q = this.qty('direct', code);
    if (q && !this.open('direct', code).length && !this.s.intents.some((i) => i.code === code)) await this.#exit('direct', code, q, { why: '긴급정지' });
  }
  #explain(want) {
    const s = this.s, pos = Object.keys(s.sleeves.top5.pos), m = M.minuteKst(this.now());
    this.why = s.halted || (this.engine?.s?.liquidate ? '전량 매도 중이에요.' : this.open('top5').some((o) => o.kind === 'exit') ? '파는 주문의 체결을 기다려요.' : this.open('top5').some((o) => o.side === 'buy') ? '사는 주문의 체결을 기다려요.'
      : pos.length ? (this.open('top5').some((o) => o.kind === 'tp') ? '들고 있어요. 익절 매도 주문을 걸어 뒀어요.' : '들고 있어요.') : this.#stopped() ? '일시정지했거나 자동투자가 멈춰 있어 새로 사지 않아요.'
      : m >= (this.follow?.when?.exit ?? 660) || (m >= this.#buyTo() && !want.size) ? '오늘 단타 매매는 끝났어요.' : '오르는 신호가 나면 바로 사요.');
  }

  // ---- 사용자가 누른 매매 ----
  marketOpen() { return this.#trading(); }
  // 비율·가격 확인용: 지금 살 수 있는 돈과 팔 수 있는 수량
  limits(code) {
    const sellable = (k) => Math.max(0, this.qty(k, code) - this.s.intents.filter((i) => i.sleeve === k && i.code === code && i.side === 'sell' && i.kind !== 'tp').reduce((a, i) => a + i.qty, 0) - this.open(k, code).filter((o) => o.side === 'sell' && o.kind !== 'tp').reduce((a, o) => a + o.qty - o.filled, 0));
    return { cash: Math.floor(this.free('direct')), direct: sellable('direct'), top5: this.follow?.exitOf?.(code)?.why ? 0 : sellable('top5'), share: this.shares.direct || 0 };
  }
  async trade({ side, code, qty, price, nonce, sleeve = 'direct' }) {
    const s = this.s, e = this.engine?.s || {};
    if (typeof nonce !== 'string' || nonce.length < 8 || nonce.length > 64) throw bad('잘못된 요청이에요.');
    if (s.nonces.includes(nonce)) throw bad('이미 보낸 주문이에요.', 409);
    if (!['buy', 'sell'].includes(side) || !/^\d{6}$/.test(code)) throw bad('잘못된 주문이에요.');
    if (this.engine?.coreCodes?.().includes(code)) throw bad('장타 ETF는 비율로만 조절해요.');
    if (!this.#trading()) throw bad('장중(' + (M.lateOf(this.#day()) ? '10:00' : '09:00') + '~15:19)에만 주문할 수 있어요.', 409);
    if (!this.synced) throw bad('계좌를 확인하는 중이에요. 잠시 뒤 다시 눌러 주세요.', 409);
    if (e.liquidate) throw bad('전량 매도 중이라 주문할 수 없어요.', 409);
    if (side === 'buy' && e.status === 'halted') throw bad('긴급정지 중에는 살 수 없어요. 자동투자를 다시 시작한 뒤 주문하세요.', 409);
    s.nonces = [nonce, ...s.nonces].slice(0, 100);
    if (sleeve === 'top5') {   // top5 종목은 전량만: 걸어 둔 매도를 취소하고 지금 가격으로 판다. 그날 다시 사지 않는다
      if (side !== 'sell' || !this.limits(code).top5) throw bad('팔 수 있는 단타 보유가 없어요.', 409);
      const px = await this.price(code);
      this.follow.close(code, px, '직접 매도'); this.save(s);
      await this.kick([code]);
      return { ok: true };
    }
    if (!Number.isInteger(qty) || qty < 1 || !Number.isInteger(price) || price < 1 || price % stockStep(price)) throw bad('수량이나 가격 단위가 맞지 않아요.');
    const now = await this.price(code);
    if (s.intents.some((i) => i.sleeve === 'direct' && i.code === code)) throw bad('앞에 낸 주문이 접수됐는지 확인하는 중이에요. 잠시 뒤 다시 눌러 주세요.', 409);
    if (!now) throw bad('증권사 가격을 받지 못해 주문하지 않았어요. 잠시 뒤 다시 해 주세요.', 409);
    if (Math.abs(price / now - 1) > 0.3) throw bad('지금 가격에서 30% 넘게 벗어난 가격이에요.');
    const L = this.limits(code);
    if (side === 'sell' && qty > L.direct) throw bad(`팔 수 있는 수량은 ${L.direct}주예요.`, 409);
    if (side === 'buy' && qty * price * (1 + FEE) > L.cash) throw bad(L.share ? `직접 투자에 쓸 수 있는 돈은 ${won(L.cash)}원이에요.` : '직접 투자 비율이 0%예요. 비율에서 먼저 정해 주세요.', 409);
    try {
      const o = await this.#place({ sleeve: 'direct', code, side, qty, price, kind: 'manual', ref: { why: '직접', touch: now || price, at: this.now(), src: '직접' } }, { guard: () => this.#trading() && !this.engine?.s?.liquidate && (side === 'sell' ? this.qty('direct', code) >= qty : this.engine?.s?.status !== 'halted' && this.#room('direct') >= -1) });   // 기다리는 사이 비율·돈이 바뀌었으면 보내지 않는다
      if (!this.noticeOn()) for (const ms of [1500, 6000]) this.later(() => { if (this.s.orders[o.id]?.open) this.recheck(); }, ms);   // 체결통보가 없으면 곧바로 내역을 읽는다
      return { ok: true, id: o.id };
    } catch (err) { throw bad(err.definite ? `증권사가 주문을 거절했어요: ${err.message}` : '접수됐는지 확인하는 중이에요. 다시 누르지 말고 잠시 기다려 주세요.', err.definite ? 409 : 202); }
  }
  async cancelManual(id) {
    const o = this.s.orders[id];
    if (!o || o.sleeve !== 'direct' || !o.open) throw bad('취소할 주문이 없어요.', 404);
    const ok = await this.#cancel([o]); this.save(this.s);
    if (!ok) throw bad('아직 취소되지 않았어요. 잠시 뒤 다시 확인해 주세요.', 409);
    return { ok: true };
  }

  setShares(sh) { this.shares = { ...sh }; this.nextSync = 0; }
  resume() {
    if (this.engine?.s?.liquidate) throw bad('전량 매도가 끝난 뒤 재개할 수 있어요.', 409);
    const s = this.s, t = s.sleeves.top5; if (s.halted) t.peakNav = this.nav('top5');
    s.halted = null; s.paused = false; this.save(s);
  }
  pause() { this.s.paused = true; this.save(this.s); this.kick().catch((e) => console.error('주문 데스크:', e.message)); }

  // 오늘 산 종목의 손익(수수료 전): 나눠 판 것까지 합친다. 전날 남은 주식이 섞여 수량이 안 맞으면 내지 않는다
  gains(k = 'top5') {
    const out = {}, day = this.follow?.s?.day || this.#day(), fs = this.s.fills.filter((f) => f.day === day && (f.sleeve || 'top5') === k);
    for (const code of new Set(fs.map((f) => f.code))) {
      const sum = (side, v) => fs.filter((f) => f.code === code && f.side === side).reduce((a, f) => a + f.qty * v(f), 0), n = sum('buy', () => 1), paid = sum('buy', (f) => f.avg || f.price), p = this.s.sleeves[k].pos[code], qty = p?.qty || 0;
      if (!n || sum('sell', () => 1) + qty !== n) continue;
      const g = sum('sell', (f) => f.avg || f.price) + (qty ? qty * (this.#px(code) || p.cost / qty) : 0) - paid;
      out[code] = { won: Math.round(g), r: g / paid };
    }
    return out;
  }

  view() {
    const s = this.s;
    const one = (k) => {
      const L = s.sleeves[k], nav = this.nav(k), v = Math.round(this.value(k));
      return { share: this.shares[k] || 0, cash: L.cash === null ? null : Math.round(L.cash), free: Math.floor(this.free(k)), value: v, start: L.cash === null ? null : L.units, ret: L.cash === null ? null : nav - 1, won: L.cash === null ? null : Math.round(L.pnl + (nav - L.nav) * L.units), fees: Math.round(L.fees), feeR: L.feeR, drawdown: L.cash === null ? null : Math.min(0, nav / Math.max(L.peakNav || nav, nav) - 1),
        held: Object.entries(L.pos).map(([code, p]) => ({ code, name: this.names(code) || code, qty: p.qty, avgPrice: p.cost / p.qty, price: this.#px(code) || p.cost / p.qty })),
        open: this.open(k).map((o) => ({ id: o.id, code: o.code, name: this.names(o.code) || o.code, side: o.side, qty: o.qty, filled: o.filled, price: o.price, kind: o.kind, at: M.isoKst(o.at) })),
        today: L.today ? { ...L.today, end: L.cash === null ? L.today.end : v, ...(L.cash !== null && L.today.nav0 > 0 ? { ret: nav / L.today.nav0 - 1 } : {}) } : null, days: L.days.slice(-60), fills: s.fills.filter((f) => (f.sleeve || 'top5') === k).slice(0, 60).map((f) => (f.pnl == null ? f : { ...f, gross: Math.round(f.pnl + f.qty * (f.avg || f.price) * (FEE + TAX) + (f.cost ? f.cost - f.cost / (1 + FEE) : 0)) })) };
    };
    return { ...one('top5'), gains: this.gains(), stop: SLEEVE_STOP, halted: s.halted, paused: s.paused, error: this.error || null, why: this.why || null, updatedAt: this.updatedAt || null, slip: s.slip.slice(0, 60),
      direct: one('direct'), foreign: Object.entries(this.foreign || {}).map(([code, qty]) => ({ code, name: this.names(code) || code, qty })) };
  }
}
module.exports = { Desk, buyPx, sellPx, stockStep, up, down };

});
__def("engine", function (module, exports, require, __dirname) {
'use strict';
const S = require('./strategy');
const M = require('./market');

const OPEN = 9 * 60 + 10, CLOSE = 15 * 60 + 15;   // 개장 직후/마감 직전은 피한다
const CODES = S.ASSETS.map((a) => a.code);
const nameOf = (c) => S.assetOf(c).name;
const BENCH = ['069500', '360750', '143850'];

const s0 = (s, date) => s.bars?.['360750']?.[date];

function newState(now) {
  return {
    version: 1, status: 'running', statusReason: null, liquidate: null,
    initialCash: 10000000, cash: 10000000, holdings: {}, peak: 10000000, breaches: 0,
    maxDrawdown: 0.20, goal: { ...S.GOAL_DEFAULT }, lastWeek: null, lastCheckAt: null, lastError: null,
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
    return w >= 1 && w <= 5 && this.s.marketDate === today && m >= OPEN + M.lateOf(today) && m <= CLOSE;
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
    const bm = this.benchPrices(e.date);
    if (bm) e.bm = bm;
    for (const x of h.slice(-20)) if (x.bm && !(x.bm['360750'] > 0) && s0(this.s, x.date)) x.bm['360750'] = s0(this.s, x.date);   // 2026-12-28 전 기록에는 없던 장타 종목 값: 그날 종가로 채운다
    if (h.length && h.at(-1).date === e.date) h[h.length - 1] = e;
    else if (!h.length || h.at(-1).date < e.date) h.push(e);
  }

  // 비교 기준 가격: 그날 종가(없으면 지금 가격). 모두 있어야 기록. 비교 계산은 server/versus.js
  benchPrices(date) {
    const s = this.s, out = {};
    for (const c of BENCH) { const p = s.bars?.[c]?.[date] ?? s.prices?.[c]; if (!(p > 0)) return null; out[c] = p; }
    return out;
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
      if (s.liquidate) throw Object.assign(new Error('전량 매도가 끝난 뒤 재개할 수 있어요.'), { status: 409 });
      const halted = s.status === 'halted';
      s.status = 'running'; s.statusReason = null; s.liquidate = null; s.breaches = 0;
      if (halted) s.peak = this.equity();   // 정지 후 재개할 때만 손실 기준점을 다시 잡는다
      this.log('info', '자동투자를 재개했습니다.' + (halted ? ' 손실 한도 기준을 현재 금액으로 다시 잡았습니다.' : ''));
    });
  }
  emergency(liquidate) {
    return this.control((s) => {
      s.status = 'halted';
      const keep = !liquidate && s.liquidate;   // 이미 진행 중인 전량 매도는 '정지만'으로 취소되지 않는다
      s.liquidate = liquidate ? '긴급정지' : s.liquidate || null;
      s.statusReason = liquidate ? '긴급정지: 다음 체결 기회에 전량 매도합니다.' : keep ? '긴급정지: 진행 중인 전량 매도는 계속합니다.' : '긴급정지: 보유 종목은 그대로 둡니다.';
      this.log('warn', s.statusReason);
    }, true);
  }
  // 목표 수익률: 화면 표시용. 매매 비중·손실 한도는 그대로다
  setGoal(rate, period) {
    if (!S.goalOk(rate, period)) throw Object.assign(new Error('목표는 0.1~100% 사이, 기간은 주·월·연 중 하나여야 합니다.'), { status: 400 });
    return this.control((s) => { s.goal = { rate, period }; this.log('info', `목표 수익률을 ${({ week: '주', month: '월', year: '연' })[period]} ${+(rate * 100).toFixed(2)}%로 바꿨습니다. 매매 규칙은 그대로입니다.`); });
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
      totalReturn: eq / s.initialCash - 1, weekReturn: prev ? eq / prev.equity - 1 : null, goal: S.goalOf(s), weekTarget: S.weeklyOf(S.goalOf(s)),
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
__def("exits", function (module, exports, require, __dirname) {
'use strict';
// 단타를 판 뒤 돌아보기(읽기 전용, 매매에 영향 없음). 1분봉으로 들고 있던 동안과 판 뒤를 보고,
// 다른 익절·손절이었다면 어땠을지는 매일 적어 두기만 한다. 하루치로 규칙을 바꾸지 않게 20거래일이 쌓여야 비교표를 보여 준다.
const END = '1100', DAYS = 20;
const ALTS = [[0.02, 0.02], [0.04, 0.02], [0.03, 0.015], [0.03, 0.03]];   // [익절, 손절]. 지금 규칙은 따로(now) 계산한다. 바꾸면 지난 기록과 못 섞는다
const pct = (x) => `${x >= 0 ? '+' : '−'}${(Math.abs(x) * 100).toFixed(1)}%`;
const hm = (t) => `${t.slice(0, 2)}:${t.slice(2, 4)}`;
const mins = (t) => +t.slice(0, 2) * 60 + +t.slice(2, 4);

// x: { inT, entry, outT, exit } (실제로 산·판 시각과 가격). 산 분과 판 분은 앞뒤를 알 수 없어 뺀다
function study(bars, x) {
  const held = bars.filter((b) => b.t > x.inT && b.t < x.outT), post = bars.filter((b) => b.t > x.outT);
  let hi = { v: Math.max(x.entry, x.exit), t: x.exit >= x.entry ? x.outT : x.inT }, lo = { v: Math.min(x.entry, x.exit), t: x.exit < x.entry ? x.outT : x.inT };
  for (const b of held) { if (b.h > hi.v) hi = { v: b.h, t: b.t }; if (b.l < lo.v) lo = { v: b.l, t: b.t }; }
  let top = null, low = null;
  for (const b of post) { if (!top || b.h > top.v) top = { v: b.h, t: b.t }; if (!low || b.l < low.v) low = { v: b.l, t: b.t }; }
  const r = (p, base) => p / base - 1, z = post.at(-1);
  return { hi: r(hi.v, x.entry), hiT: hi.t, lo: r(lo.v, x.entry), loT: lo.t,
    ...(z && { up: r(top.v, x.exit), upT: top.t, down: r(low.v, x.exit), downT: low.t, now: r(z.c, x.exit), nowT: z.t, back: x.exit < x.entry ? post.find((b) => b.h >= x.entry)?.t || null : null }) };
}

// 산 때부터 판 때까지(뒤가 더 있으면 끝까지) 분봉이 이어져 있는지(앱이 다시 켜지면 뒤에서부터 다시 받는다). 앞이나 중간이 비면 최고·최저를 잘못 말하게 된다
const whole = (b, inT, outT) => b.length > 0 && mins(b[0].t) <= mins(inT) + 3 && mins(b.at(-1).t) >= mins(outT) - 5 && !b.some((x, i) => i && mins(x.t) - mins(b[i - 1].t) > 5);

// 산 다음 분부터 정리 시각(기본 11:00)까지 익절 tp·손절 sl로 팔았다면(수수료 전). 한 분 안에 둘 다 닿으면 손절로 친다. 분봉이 모자라거나 중간이 5분 넘게 비면 null
function replay(bars, { inT, entry }, tp, sl, end = END) {
  const b = bars.filter((x) => x.t > inT && x.t < end);
  if (!whole(b, inT, end)) return null;
  const T = entry * (1 + tp), S = entry * (1 - sl);
  for (const x of b) {
    if (x.o <= S) return x.o / entry - 1;   // 건너뛰어 열리면 그 값에 팔린다
    if (x.o >= T) return x.o / entry - 1;
    if (x.l <= S) return -sl;
    if (x.h >= T) return tp;
  }
  return b.at(-1).c / entry - 1;
}
const replays = (bars, x, tp, sl, end) => { const now = replay(bars, x, tp, sl, end); return now == null ? null : { now, alts: ALTS.map(([a, b]) => replay(bars, x, a, b, end)) }; };

// 종목 한 줄 설명. 기록에 있는 사실만 쓴다
function line(s, state) {
  if (state === '익절') return !s.nowT ? '팔고 바로라 아직 흐름이 없어요.' : s.up < 0.003 ? '판 뒤 더 오르지 않았어요.' : `판 뒤 ${hm(s.upT)}에 ${pct(s.up)}까지 더 올랐어요.`;
  if (state === '손절') {
    const was = s.hi >= 0.01 ? `산 뒤 ${pct(s.hi)}까지 올랐다가 내려와 손절했어요. ` : '';
    return was + (!s.nowT ? '팔고 바로라 아직 흐름이 없어요.' : s.back ? `손절 뒤 ${hm(s.back)}에 산 가격까지 돌아왔어요.` : s.down < -0.003 ? `손절 뒤 ${pct(s.down)}까지 더 내렸어요.` : '손절 뒤 크게 움직이지 않았어요.');
  }
  return `들고 있는 동안 최고 ${pct(s.hi)}(${hm(s.hiT)}), 최저 ${pct(s.lo)}(${hm(s.loT)})였어요.`;
}

// 여러 날 비교. picks가 들어 있는 리포트들(하루 하나, 맨 앞이 오늘). 오늘과 익절·손절이 같은 날끼리만 센다. 20거래일 전에는 며칠째인지만
const ruleOf = (r) => r.top5?.rule || '0.03/0.03/0.02';
function compare(all0) {
  const reports = all0.filter((r) => ruleOf(r) === ruleOf(all0[0]));
  const day = reports.map((r) => (r.top5?.picks || []).filter((p) => p.sim?.alts.length === ALTS.length && p.sim.alts.every((x) => x != null))).filter((d) => d.length), all = day.flat();
  if (day.length < DAYS) return { days: day.length, need: DAYS };
  const row = (r) => ({ n: r.length, win: r.filter((x) => x > 0).length, avg: r.reduce((a, x) => a + x, 0) / r.length });
  const end = all0[0].top5?.end || END, seen = (t) => mins(t) >= mins(end) - 5;
  const stops = reports.flatMap((r) => (r.top5?.picks || []).filter((p) => p.state === '손절' && p.study?.nowT && seen(p.study.nowT)));
  return { days: day.length, need: DAYS, now: row(all.map((p) => p.sim.now)), alts: ALTS.map(([tp, sl], i) => ({ tp, sl, ...row(all.map((p) => p.sim.alts[i])) })),
    stops: { n: stops.length, back: stops.filter((p) => p.study.back && p.study.back < end).length } };
}
module.exports = { study, whole, replay, replays, line, compare, ALTS, DAYS };

});
__def("focus", function (module, exports, require, __dirname) {
'use strict';
// 단타 (사용자 결정 2026-12-24, 시작 2026-12-26. 2026-12-30부터 순위제, 다음 거래일 2027-01-04부터 09:01에 매수). 업종에 묶지 않고 그날 오를 만한 종목을 매일 고른다(쉬는 날 없이).
// 규칙 값(종목 수·순위별 비중·한도·익절·손절, 2026-12-30부터 고르는 방법·사는 시간·모두 파는 시간)은 사용자가 앱에서 정한다(server/day-rules.js). 09:01에 그날 치로 고정해 기록에 같이 남긴다(rules.id). 결과를 보고 옛 기록의 규칙을 바꿔 적지 않는다.
//  1) 09:01에 오늘 종목을 순위대로 정한다(그날 고정). 1위부터 돈을 떼어 두고, 돈이 모자라면 낮은 순위는 사지 않는다(allot).
//     먼저 모닝 브리프 picks(순위 순서, 최대 12개, 시가총액 1조 이상),
//     브리프가 없거나 비었을 때만 09:10 '장 초반 강세' 순위로 고른다(09:01에는 순위가 아직 뜻이 없다). 하나도 못 고르면 09:30까지 다시 시도: 코스피·코스닥 상승률 순위 중
//     시가총액 1조 이상 · 거래대금 30억 이상 · 상승률 +1~+10%(상한가 추격 금지)를 상승률 높은 순으로.
//  2) 09:01~09:30: '상승 구간'(현재가 > 시가 그리고 > 09:00부터 VWAP)이 된 종목을 바로 산다(2026-12-30 사용자 결정: 장이 열리고 1~2분 안에. 그 전에는 09:10부터였다). 하루 한 번, 공매도는 없음.
//  3) 산 가격(실제 체결 평균, 체결 전에는 신호 가격) 대비 익절(1위와 나머지를 따로 정할 수 있다)·손절, 11:00(개장 2시간)에 남은 것 모두 청산. 판 종목은 그날 다시 사지 않는다.
//  4) 가상 기록(주문 없음, 2026-12-25 사용자 요청 '상승 구간이 아니어도 노려볼 만한지'): 09:30까지 못 산 종목을
//     ① 09:31에 그냥 샀다면(plain) ② 10:30까지 반등(VWAP 위·저점 3봉 상승·당일 저점+1%)에 샀다면(rb), 같은 청산으로 기록.
//     12/16~24 대형주 60종목 시험에선 ②가 평균 −0.46%(1차 −0.15%)라 실제 주문에는 넣지 않았다. 브리프 종목으로 데이터를 더 모은다.
//  5) 가상 기록(2026-12-29 사용자 처음 안): 브리프 1~10위를 09:00 시가에 바로 사서 1위 +3%·나머지 +1.5% 익절, −2% 손절이었다면(early). 11:05에 1분봉으로 한 번 계산한다. 한 봉에서 둘 다 닿으면 손절로 본다.
//  6) 장 초반 정보 기록(2026-12-30 사용자 질문 '정보 수집이 부족한가'): 고른 종목마다 09:01부터 11:00까지 정한 시각(OBS)의 체결강도·매수 비율·호가 잔량·거래량을 적는다(obs). 주문에는 쓰지 않는다. 20거래일 뒤 실제로 오른 종목과 비교한다.
// 아래 시각은 기본값이다. 사용자가 시간을 바꾸면 사는 시간(from~to)과 정리(exit)가 그 값으로 바뀌고, 종목은 그대로 09:01에 정한다. 실적 방식(src mix·earn)은 브리프의 earn(직전 거래일 15:20 뒤~아침에 낸 실적 공시, 시가총액 순)을 쓴다.
// 장이 늦게 열리는 날(market.js LATE, 예: 새해 첫 거래일 10:00)은 위 시각을 모두 그만큼 늦춘다(this.late). obs의 이름은 개장 기준(541 = 개장 1분 뒤) 그대로다.
// 이 장부는 신호만 낸다. 실제 모의 주문은 Desk(server/desk.js)가 wants()/exitOf()를 따라 내고, 체결가를 filled()로 돌려준다.
// 시세는 한투 것만 쓴다(2026-12-28 사용자 결정). 실시간 체결이 올 때마다 onPrice()로 바로 판단하고, tick()은 끊겼을 때를 위한 15초 점검이다.
const M = require('./market');
const { DEFAULT, allot, weights, idOf, verOf, wayOf, whenOn, hhmm } = require('./day-rules');

const TP = 0.03, SL = -0.02;     // 규칙이 안 적힌 옛 기록(2026-12-29까지)의 값
const SPARE = 2;                 // 1주가 너무 비싼 종목을 뺄 때 쓸 예비
const EARLY = { n: 10, shape: 'rank', cap: 0.3, tp1: 0.03, tp: 0.015, sl: -0.02 };
const FROM = 9 * 60 + 1, MOVERS_FROM = 9 * 60 + 10, EXIT = 11 * 60;   // 사는 시간·파는 시간은 규칙(this.when)
const REFRESH_MS = 15e3;
const ALT_MIN = 60;            // 가상 반등 매수는 사는 시간이 끝나고 이만큼까지
const OBS = [541, 545, 550, 555, 560, 570, 580, 600, 630, EXIT], OBS_DAYS = 40;   // 한국 과거 호가는 돈을 내야 살 수 있어 직접 모은다(2027-01-04부터 10번씩). 20일 비교 약속은 처음 네 시각(541·545·550·660) 그대로
const MIN_CAP = 10000;         // 억원(= 1조). universe[3]·순위 API marketValue 단위
const MIN_VALUE = 3000;        // 백만원(= 30억). 순위 API accumulatedTradingValue 단위
const MOVE_LO = 0.01, MOVE_HI = 0.10;

// 오늘 종목(순위대로 n개): 브리프 picks 먼저, 모자라면 장 초반 강세 순위로. 브리프의 피할 종목(avoid, 2027-01-01 사용자 결정)은 어느 길로도 사지 않고 까닭을 남긴다(avoided). movers = [{ code, name, r, value, cap }]
function choose(brief, movers, universe, n = 5, src = 'brief') {
  const cap = new Map((universe || []).map((x) => [x[0], x[3]]));
  const out = [], from = {}, avoided = {}, no = new Map((Array.isArray(brief?.avoid) ? brief.avoid : []).map((x) => [x?.code, x?.why]));
  const take = (c, label) => { if (out.length >= n || out.includes(c)) return; if (no.has(c)) { avoided[c] = `피할 종목: ${no.get(c)}`; return; } out.push(c); from[c] = label; };
  if (src !== 'brief') for (const { code: c } of [...(Array.isArray(brief?.earn) ? brief.earn : [])].sort((a, b) => (cap.get(b.code) || 0) - (cap.get(a.code) || 0))) if (cap.get(c) >= MIN_CAP) take(c, '실적 발표');
  if (src === 'earn') return { codes: out, from, avoided };   // 실적을 낸 종목만: 없으면 쉰다
  for (const c of brief?.picks || []) if (cap.get(c) >= MIN_CAP) take(c, '브리프');
  const rest = (movers || []).filter((x) => cap.has(x.code) && x.cap >= MIN_CAP && x.value >= MIN_VALUE && x.r >= MOVE_LO && x.r <= MOVE_HI)
    .sort((a, b) => b.r - a.r);
  for (const x of rest) take(x.code, `장 초반 +${(x.r * 100).toFixed(1)}%`);
  return { codes: out, from, avoided };
}
// 반등: VWAP 위 + 최근 3봉 저점 상승 + 당일 저점보다 1% 위(가상 기록용)
function rebound(bars) {
  if (bars.length < 10) return false;
  let pv = 0, v = 0;
  for (const b of bars) { pv += b.c * b.v; v += b.v; }
  const last = bars.at(-1), l3 = bars.slice(-3), low = Math.min(...bars.map((b) => b.l));
  return last.c > pv / v && l3[0].l < l3[1].l && l3[1].l < l3[2].l && last.c >= low * 1.01;
}
// 상승 구간: 현재가가 시가와 VWAP 둘 다 위. 분봉으로 모르면(null) 증권사가 주는 시가 o·평균가 vw로 본다(above)
const above = (q, c = q?.c) => q?.o > 0 && q.vw > 0 && c > q.o && c > q.vw;
function rising(bars, now = bars.at(-1)?.c, open = '0900') {   // now: 봉보다 새 체결가가 있으면 그 값으로
  if (bars.length < 5 || bars[0].t > open) return null;   // 봉이 몇 개 안 되거나 앞이 비면(앱을 다시 켠 직후) 분봉으로는 모른다
  let pv = 0, v = 0;
  for (const b of bars) { pv += b.c * b.v; v += b.v; }
  const last = now, vwap = v ? pv / v : last;
  return last > bars[0].o && last > vwap;
}

// 1분봉으로 돌려 보기: 시가에 사서 익절·손절·개장 2시간 뒤(11:00) 정리. 거래가 없으면 null
function early(bars, tp, sl, late = 0) {
  const at = (m) => hhmm(m + late).replace(':', ''), end = at(EXIT), b = bars.filter((x) => x.t >= at(540) && x.t < end);
  if (!b.length || b[0].t > at(545)) return null;
  const e = b[0].o;
  for (const x of b) { if (x.l <= e * (1 + sl)) return { entry: e, r: sl, why: '손절', t: x.t }; if (x.h >= e * (1 + tp)) return { entry: e, r: tp, why: '익절', t: x.t }; }
  return { entry: e, r: b.at(-1).c / e - 1, why: '시간', t: end };
}

class FocusBook {
  // brief(): 받은 모닝 브리프, movers(): 지금 상승률 순위, universe(): 종목 목록, bars(code): 오늘 1분봉 [{t:'HHMM',o,h,l,c,v}]
  // price(code): 지금 체결가(없으면 null). 살지 말지는 분봉으로, 기준가·익절·손절·청산은 체결가로 본다.
  // snap(code): 한투가 주는 { c 현재가, o 시가, vw 거래량가중평균 }. 분봉을 못 받았을 때 같은 규칙을 이 값으로 본다.
  // rules(): 지금 정해 둔 규칙, money(): 단타 돈(원, 모르면 null)
  constructor({ brief, movers = async () => [], universe, bars, price = async () => null, snap = async () => null, rules = () => ({ ...DEFAULT, id: idOf(DEFAULT) }), money = () => null, tape = () => null, signal = () => {}, state, save, now = Date.now }) {
    Object.assign(this, { brief, movers, universe, bars, price, snap, rules, money, tape, signal, save, now });
    this.s = state && state.v === 1 ? state : { v: 1, day: null, sector: null, codes: [], pos: {}, days: [] };
    this.nextAt = 0;
  }
  // 그날 규칙: 1위와 나머지의 익절이 다를 수 있다
  tpOf(code) { const r = this.s.rules; return !r ? TP : code === this.s.codes[0] ? r.tp1 : r.tp; }
  get sl() { return this.s.rules?.sl ?? SL; }
  get late() { return M.lateOf(M.dayKst(this.now())); }   // 오늘 장이 09:00보다 몇 분 늦게 열리나
  get open() { return hhmm(540 + this.late).replace(':', ''); }
  get when() { return whenOn(this.s.rules || (this.s.sector ? null : this.rules()), M.dayKst(this.now())); }   // { from, to, exit } 분
  // 이 몫의 종목: 오늘 고른 것 + 한 번이라도 산 것(전날 못 판 것도 언제든 팔 수 있게)
  get codes() { return [...new Set([...(this.s.codes || []), ...(this.s.owned || [])])]; }
  names() {
    const want = new Set([...this.codes, ...Object.keys(this.s.skip || {}), ...(this.s.days || []).slice(-10).flatMap((d) => d.codes || [])]);
    return { ...(this.s.names || {}), ...Object.fromEntries((this.universe() || []).filter((x) => want.has(x[0])).map((x) => [x[0], x[1]])) };
  }

  // 지금 가격: 체결가 → 3분 안의 분봉 → null. 한 번 실패한 체결가는 이번 차례에 다시 묻지 않는다.
  async #last(code, bars) {
    if (!this.noPrice) try { const c = await this.price(code); if (c > 0) return c; } catch (e) { this.noPrice = true; console.error('단타 체결가:', e.message); }
    bars ||= await this.bars(code);
    return bars.length && !this.#late(bars) ? bars.at(-1).c : null;
  }
  #late(bars) { const t = bars.at(-1).t, d = M.minuteKst(this.now()) - (+t.slice(0, 2) * 60 + +t.slice(2, 4)); return d > 3 ? d : 0; }

  #hm() { const m = M.minuteKst(this.now()); return String(Math.floor(m / 60)).padStart(2, '0') + String(m % 60).padStart(2, '0'); }
  #enter(code, c, src) { const s = this.s; s.pos[code] = { t: this.#hm(), entry: c, sig: c, at: this.now(), src }; s.owned = [...new Set([...(s.owned || []), code])].slice(-300); }
  #leave(p, c, why, src) { Object.assign(p, { exit: c, exitT: this.#hm(), why, r: c / p.entry - 1, xTouch: c, xAt: this.now(), xSrc: src }); }
  // 익절·손절·정리 시각
  #judge(code, p, c) { const r = c / p.entry - 1; return r >= this.tpOf(code) ? '익절' : r <= this.sl ? '손절' : M.minuteKst(this.now()) >= this.when.exit ? '시간' : null; }
  // 신호를 먼저 저장하고 알린다: 주문이 나간 뒤 앱이 꺼져도 다시 켰을 때 왜 샀는지 안다
  #tell(code) { this.save(this.s); this.signal(code); }
  // 실시간 체결이 올 때마다. 살 때·팔 때가 됐으면 true. bars: 지금까지의 1분봉(기다리지 않고 준 것), q: 그 체결에 실려 온 { o 시가, vw 평균가 }
  onPrice(code, c, bars, q = null, src = '실시간') {
    const s = this.s, m = M.minuteKst(this.now()), p = s.pos[code];
    if (s.day !== M.dayKst(this.now()) || !s.codes.includes(code) || !(c > 0)) return false;
    if (p) {
      if (p.exit) return false;
      p.last = c;
      const why = this.#judge(code, p, c);
      if (!why) return false;
      this.#leave(p, c, why, src);
    } else {
      if (m < this.when.from || m > this.when.to || (bars?.length && this.#late(bars)) || !(rising(bars || [], c, this.open) ?? above(q, c))) return false;
      this.#enter(code, c, src);
    }
    this.save(s);
    return true;
  }
  // 실제 체결: 산 평균가를 기준가로 바꾸고, 다 팔렸으면 판 평균가로 결과를 확정한다
  filled(code, { buy, sell, done, why } = {}) {
    const p = this.s.pos[code];
    if (!p) return;
    if (buy) { p.sig ??= p.entry; p.entry = buy; p.real = true; }
    if (done) {
      if (!p.exit) Object.assign(p, { exitT: this.#hm(), why: why || '매도' });
      p.exit = sell || p.exit || p.last || p.entry; p.done = true;
    }
    if (p.exit) p.r = p.exit / p.entry - 1;
    this.save(this.s);
  }
  // 신호는 났지만 사지 못했다
  missed(code, text) { const p = this.s.pos[code]; if (!p || p.real || p.missed) return; Object.assign(p, { missed: text, exit: p.entry, exitT: this.#hm(), why: '못 삼', r: null }); this.save(this.s); }
  close(code, px, why) { const p = this.s.pos[code]; if (!p || p.exit) return; this.#leave(p, px || p.last || p.entry, why, '직접'); this.save(this.s); }
  exitOf(code) { const p = this.s.pos[code]; return p?.exit ? { why: p.why, touch: p.xTouch, at: p.xAt, src: p.xSrc, aim: p.why === '익절' ? p.entry * (1 + this.tpOf(code)) : p.why === '손절' ? p.entry * (1 + this.sl) : null } : null; }

  async tick() {
    const now = this.now(), day = M.dayKst(now), m = M.minuteKst(now), w = M.weekday(day), s = this.s, L = this.late;
    if (s.day !== day) {
      if (s.day && s.sector) s.days = [...s.days, { day: s.day, sector: s.sector, from: s.from, codes: s.codes, alt: s.alt, ...(s.rules && { rules: s.rules, w: s.plan?.w, skip: s.skip, early: s.early }), ...(s.obs && { obs: s.obs }), trades: Object.entries(s.pos).map(([code, p]) => ({ code, ...p })) }].slice(-120).map((d, i, a) => (d.obs && i < a.length - OBS_DAYS ? { ...d, obs: undefined } : d));
      Object.assign(s, { day, sector: null, codes: [], from: {}, pos: {}, alt: {}, note: L ? `오늘은 장이 ${hhmm(540 + L)}에 열려요. ${hhmm(FROM + L)}에 살 종목을 정해요.` : null, rules: null, plan: null, skip: {}, early: null, lead: [], obs: null });
      this.save(s);
    }
    if (w < 1 || w > 5 || m < 9 * 60 + L || now < this.nextAt) return;
    if (s.sector) this.nextAt = now + REFRESH_MS;   // 종목을 정하기 전에는 부를 때마다 본다(09:01을 놓치지 않게)
    this.error = null; this.noPrice = false;
    const t = `${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}`;
    this.#observe(s, m);
    const { from: FR, to: TO, exit: EX } = this.when;
    // 정리 시각(기본 11:00)이 지나면 들고 있던 것은 모두 청산(앱이 늦게 깨어나도, 분봉을 못 받아도)
    if (m >= EX) {
      let changed = false;
      const open = Object.entries(s.pos).filter(([, p]) => !p.exit);
      await Promise.all(open.map(async ([code, p]) => { try { p.last = (await this.#last(code)) ?? p.last; } catch { /* 마지막 가격으로 */ } }));
      for (const [, p] of open) {
        if (!p.exit) this.#leave(p, p.last ?? p.entry, '시간', '점검'); changed = true;
      }
      const alts = Object.entries(s.alt || {}).filter(([, a]) => [a.plain, a.rb].some((v) => v && !v.exit));
      await Promise.all(alts.map(async ([code, a]) => { try { const c = await this.#last(code); if (c) for (const v of [a.plain, a.rb]) if (v && !v.exit) v.last = c; } catch { /* 마지막 가격으로 */ } }));
      for (const [, a] of alts) for (const v of [a.plain, a.rb]) if (v && !v.exit) { Object.assign(v, { exit: v.last ?? v.entry, exitT: t, why: '시간', r: (v.last ?? v.entry) / v.entry - 1 }); changed = true; }
      if (changed) this.save(s);
      if (m >= Math.max(EX, EXIT + L) + 5 && s.lead?.length && !s.early && (this.earlyTry = (this.earlyDay === day ? this.earlyTry : 0) + 1) <= 5) { this.earlyDay = day; await this.#early(s); }
      return;
    }
    if (!s.sector && m < FROM + L) { s.note = `${hhmm(FROM + L)}에 오늘 살 종목과 금액을 정해요.`; this.save(s); return; }
    if (!s.sector && m <= TO) {
      const b = this.brief(), r = s.rules ||= this.rules();   // 순위를 기다리는 사이 규칙을 바꿔도 오늘은 처음 것
      const today = b?.day === day ? b : null;
      let movers = [], c = choose(today, [], this.universe(), r.n + SPARE, r.src);
      if (!c.codes.length && m >= MOVERS_FROM + L && r.src !== 'earn') {
        try { movers = await this.movers(); } catch (e) { this.error = `상승률 순위: ${e.message}`; }
        c = choose(today && { avoid: today.avoid }, movers, this.universe(), r.n + SPARE);
      }
      if (c.codes.length) {
        const px = {}; let end;   // 값을 못 받은 종목은 비중대로만 떼어 둔다
        await Promise.race([Promise.all(c.codes.map(async (k) => { try { px[k] = await this.price(k); } catch { /* 비중대로 */ } })), new Promise((ok) => { end = setTimeout(ok, 8000); })]); clearTimeout(end);
        if (M.minuteKst(this.now()) > TO || s.sector) return;
        const a = allot(this.money(), c.codes.map((code) => ({ code, px: px[code] })), r), nb = a.codes.filter((k) => c.from[k] === '브리프').length, ne = a.codes.filter((k) => c.from[k] === '실적 발표').length;
        s.names = Object.fromEntries(movers.filter((x) => c.codes.includes(x.code)).map((x) => [x.code, x.name]));
        Object.assign(s, { sector: [ne && `실적 발표 ${ne}`, nb && `브리프 ${nb}`, a.codes.length - nb - ne && `장 초반 강세 ${a.codes.length - nb - ne}`].filter(Boolean).join(' · ') || '살 수 있는 종목 없음', codes: a.codes, from: c.from, note: a.codes.length ? null : '단타 돈으로 1주를 살 수 있는 종목이 없어요. 비율이나 한 종목 한도를 올려 주세요.', rules: r, plan: { w: a.w, cap: r.cap }, skip: { ...c.avoided, ...a.skip }, lead: choose(today && { picks: today.picks }, [], this.universe(), EARLY.n).codes });
      } else s.note = r.src === 'earn' ? (Array.isArray(today?.earn) ? Object.keys(c.avoided).length ? '실적을 낸 회사가 모두 피할 종목이라 오늘은 단타를 쉬어요.' : '어제 장 마감 뒤 실적을 낸 큰 회사가 없어 오늘은 단타를 쉬어요.' : `실적 발표 자료를 아직 못 받았어요(${hhmm(TO)}까지 다시 봐요).`) : m < MOVERS_FROM + L ? `모닝 브리프가 없어 ${hhmm(MOVERS_FROM + L)}에 장 초반 강세 종목으로 골라요.` : `고를 종목을 아직 못 찾았어요(${hhmm(TO)}까지 다시 시도해요).`;
    }
    if (!s.sector) { if (m > TO && !/쉬어요/.test(s.note || '')) s.note = `${hhmm(TO)}까지 조건에 맞는 종목이 없어 오늘은 못 샀어요.`; this.save(s); return; }
    this.#observe(s, m);
    if (this.told !== s.codes.join()) { this.told = s.codes.join(); this.#tell(); }   // 정한 종목은 점검 전에 실시간부터 붙인다
    for (const code of s.codes) {
      const p = s.pos[code];
      if (p?.exit) continue;
      if (!p && (m < FR || m > TO)) continue;
      let bars, c;
      try { if (p) c = await this.#last(code); else bars = await this.bars(code); } catch (e) { if (p) { this.error = `${code} 가격: ${e.message}`; continue; } bars = []; this.barErr = e.message; }
      if (s.pos[code] && !p) continue;   // 기다리는 사이 실시간 쪽에서 샀다
      if (!p) {
        const up = rising(bars, undefined, this.open);
        if (up == null) {   // 분봉을 못 받았거나 앞이 비었으면 한투가 주는 시가·평균가로 같은 규칙을 본다
          let q = null;
          try { q = await this.snap(code); } catch (e) { this.error = `${code} 시세: ${e.message}`; }
          if (above(q) && !s.pos[code] && M.minuteKst(this.now()) <= TO) { this.#enter(code, q.c, '조회'); this.#tell(code); }
          continue;
        }
        if (this.#late(bars)) { this.error = `${code} 분봉이 ${this.#late(bars)}분 늦어요`; continue; }   // 오래된 분봉으로는 사지 않음
        if (up) { c = await this.#last(code, bars); if (c && rising(bars, c, this.open) && !s.pos[code] && M.minuteKst(this.now()) <= TO) { this.#enter(code, c, '점검'); this.#tell(code); } }
        continue;
      }
      if (!c) { this.error = `${code} 지금 가격을 못 받았어요`; continue; }   // 오래된 가격으로는 팔지 않음
      if (p.exit) continue;
      p.last = c;
      const why = this.#judge(code, p, c);
      if (why) { this.#leave(p, c, why, '점검'); this.#tell(code); }   // 나머지 종목 점검을 기다리지 않고 바로 주문
    }
    if (m > TO) await this.#alt(s, m, t);
    this.save(s);
  }
  // 정한 시각에서 2분 안에 본 것만 적는다(늦게 켜졌으면 비워 둔다)
  #observe(s, m) {
    const k = m - this.late, at = OBS.find((x) => k >= x && k < x + 2);
    if (!at || !s.sector) return;
    try {   // 기록이 안 돼도 매매는 이어 간다
      const row = Object.fromEntries(s.codes.filter((c) => !s.obs?.[at]?.[c]).map((c) => [c, this.tape(c)]).filter(([, x]) => x));
      if (Object.keys(row).length) { (s.obs ||= {})[at] = { ...s.obs?.[at], ...row }; this.save(s); }
    } catch (e) { console.error('장 초반 정보 기록:', e.message); }
  }
  // 가상 기록: 사는 시간 안에 못 산 종목을 그냥 샀다면(plain) / 반등에 샀다면(rb). 주문과 무관.
  async #alt(s, m, t) {
    const ALT_TO = this.when.to + ALT_MIN;
    for (const code of s.codes) {
      if (s.pos[code]) continue;
      const a = ((s.alt ||= {})[code] ||= {});
      const open = [a.plain, a.rb].some((v) => v && !v.exit);
      if (!open && a.plain && (a.rb || m > ALT_TO)) continue;
      let c, bars;
      try { c = await this.#last(code); } catch { /* 다음 차례에 */ }
      if (!c) continue;
      for (const v of [a.plain, a.rb]) if (v && !v.exit) { const r = c / v.entry - 1, why = r >= this.tpOf(code) ? '익절' : r <= this.sl ? '손절' : null; if (why) Object.assign(v, { exit: c, exitT: t, why, r }); else v.last = c; }
      a.plain ||= { t, entry: c };
      if (a.rb || m > ALT_TO) continue;
      try { bars = await this.bars(code); } catch { continue; }
      if (bars.length && !this.#late(bars) && rebound(bars)) a.rb = { t, entry: c };
    }
  }
  async #early(s) {
    const w = weights(EARLY), list = [];
    for (const [i, code] of s.lead.entries()) {
      let bars; try { bars = await this.bars(code); } catch { return; }   // 다음 차례에 다시
      const x = early(bars, i ? EARLY.tp : EARLY.tp1, EARLY.sl, this.late);
      if (x) list.push({ code, rank: i + 1, w: w[i], ...x });
    }
    const sum = list.reduce((a, x) => a + x.w, 0);
    s.early = { list, avg: sum ? list.reduce((a, x) => a + x.w * x.r, 0) / sum : null };
    this.save(s);
  }
  // 순위별 성적: 지금과 같은 매수 시각(번호 앞자리)·익절·손절로 실제로 산 것만
  ranks() {
    const now = this.rules(), t = { day: this.s.day, codes: this.s.codes, rules: this.s.rules, trades: Object.entries(this.s.pos).map(([code, p]) => ({ code, ...p })) };
    const days = [...this.s.days.filter((d) => d.day !== t.day), t].filter((d) => d.rules && verOf(d.rules) === verOf(now) && wayOf(d.rules) === wayOf(now) && ['tp1', 'tp', 'sl'].every((k) => d.rules[k] === now[k])), by = new Map();
    for (const d of days) for (const x of d.trades) { const i = d.codes.indexOf(x.code); if (i >= 0 && x.exit && !x.missed && Number.isFinite(x.r)) by.set(i, [...(by.get(i) || []), x.r]); }
    return [...by].sort((a, b) => a[0] - b[0]).map(([i, r]) => ({ rank: i + 1, n: r.length, win: r.filter((x) => x > 0).length, avg: r.reduce((a, x) => a + x, 0) / r.length }));
  }
  // 주문 데스크(desk.js)가 따라 들 종목: 산 뒤 아직 안 판 것
  wants(day) {
    if (this.s.day !== day) return [];
    return Object.entries(this.s.pos).filter(([, p]) => !p.exit).map(([code, p]) => ({ code, t: p.t, touch: p.sig, at: p.at, src: p.src }));
  }
  view() { return { ...this.s, obs: undefined, days: this.s.days.map(({ obs, ...d }) => d), names: this.names(), rules: { ...(this.s.rules || (this.s.sector ? { tp: TP, tp1: TP, sl: SL, n: 5 } : this.rules())), from: verOf(this.s.rules || {}) === 'r2' || (this.s.sector && !this.s.rules) ? '09:10' : hhmm(this.when.from), to: hhmm(this.when.to), exit: hhmm(this.when.exit), way: wayOf(this.s.rules || (this.s.sector ? null : this.rules())) }, open: 540 + this.late, ranks: this.ranks(), error: this.error || null }; }
}

// 네이버 상승률 순위(코스피·코스닥) → [{ code, name, r, value(백만원), cap(억원) }]
function parseMovers(json) {
  const n = (x) => +String(x ?? '').replace(/,/g, '');
  return (json?.stocks || []).filter((x) => x.stockEndType === 'stock' && x.tradeStopType?.name === 'TRADING')
    .map((x) => ({ code: x.itemCode, name: x.stockName, r: n(x.fluctuationsRatio) / 100, value: n(x.accumulatedTradingValue), cap: n(x.marketValue) }))
    .filter((x) => /^\d{6}$/.test(x.code) && Number.isFinite(x.r));
}

module.exports = { FocusBook, choose, rising, rebound, early, parseMovers, TP, SL, MIN_CAP };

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
__def("kb", function (module, exports, require, __dirname) {
'use strict';
// KB증권 Open API: 시세를 읽기만 한다(현재가 IVU10140, 차트 IVS11560). KB에는 아직 모의투자가 없고 주소가 실제 계좌용뿐이라,
// 주문·정정·취소·계좌 조회는 일부러 만들지 않았다. 폰 앱(EngineHub)도 아래 주소 셋만 통과시킨다. 사고파는 것은 앱 안의 가상 계좌(paper.js)가 맡는다.
const HOST = 'https://developer.kbsec.com:32484';
const TRS = new Set(['ivu10140', 'ivs11560']);
const NAME = 'KB증권';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (v) => { const s = String(v ?? '').replace(/,/g, '').trim(); return s === '' || !Number.isFinite(+s) ? null : +s; };
const definite = (msg, code) => Object.assign(new Error(msg), { definite: true, code });
const BLOCK_MS = 10 * 60e3;   // 키·권한이 거절되면 쉰다(KB는 잘못된 조회를 되풀이하면 이용을 막을 수 있다고 안내한다)

class KbFeed {
  // market(code): 'P' 코스피·ETF, 'Q' 코스닥. ip: 폰의 내부 주소(요청 머리에 있어야 KB가 받는다)
  constructor({ appKey, appSecret, token = null, ip = '' }, { host = HOST, gapMs = 400, onToken = () => {}, market = () => 'P', now = Date.now } = {}) {
    Object.assign(this, { appKey, appSecret, token, host, gapMs, onToken, market, now });
    this.head = { ipAddr: /^\d+(\.\d+){3}$/.test(ip) ? ip : '127.0.0.1', macAddr: '00-00-00-00-00-00' };
    this.jobs = []; this.last = 0; this.blocked = null;
  }
  // 한 줄로 세워 간격을 지킨다. 급한 것(rank가 큰 것) 먼저
  #line(fn, rank = 0) { return new Promise((ok, no) => { const at = this.jobs.findIndex((j) => j.rank < +rank); this.jobs.splice(at < 0 ? this.jobs.length : at, 0, { fn, rank: +rank, ok, no }); this.#drain(); }); }
  async #drain() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.jobs.length) {
        const wait = this.last + this.gapMs - Date.now();
        if (wait > 0) { await sleep(wait); continue; }
        const j = this.jobs.shift();
        try { j.ok(await j.fn()); } catch (e) { j.no(e); } finally { this.last = Date.now(); }
      }
    } finally { this.running = false; }
  }
  async #post(path, dataBody, headers = {}, dataHeader = this.head) {
    let r, body;
    try { r = await fetch(this.host + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ dataHeader, dataBody }), signal: AbortSignal.timeout(8000) }); } catch { throw new Error(`${NAME} 서버에 연결할 수 없습니다.`); }
    try { body = await r.json(); } catch { if (r.status === 401) throw definite(`${NAME} 토큰이 만료됐습니다.`, 'I445'); throw new Error(`${NAME} 응답을 읽을 수 없습니다(${r.status}).`); }
    // 업무 오류가 HTTP 200으로도, 500으로도 온다: processFlag가 기준(A만 성공)
    const h = body.dataHeader || {}, flag = String(h.processFlag || '').trim().toUpperCase(), code = String(h.processCode || '').trim();
    if (r.status === 401 || code === 'I445') throw definite(`${NAME} 토큰이 만료됐습니다.`, 'I445');
    if (['1861', '2149'].includes(code)) return {};   // 자료 없음
    if ((flag && flag !== 'A') || !r.ok) throw definite(`${NAME} 오류 ${code || r.status}: ${String(h.processMessage || h.resultMessage || '알 수 없는 오류').trim()}`, code || String(r.status));
    return body.dataBody || body;
  }
  #check() { if (this.blocked && this.now() < this.blocked.until) throw definite(this.blocked.msg, this.blocked.code); this.blocked = null; }
  #block(e) { this.blocked = { until: this.now() + BLOCK_MS, msg: e.message, code: e.code }; }
  login() {
    if (this.token && this.token.expires - 6e5 > this.now()) return Promise.resolve();
    return (this.logging ||= this.#issue().finally(() => { this.logging = null; }));
  }
  async #issue() {
    this.#check();
    let b;
    try { b = await this.#line(() => this.#post('/oauth2/token', { appKey: this.appKey, appSecret: this.appSecret, grantType: 'client_credentials' }, {}, { ipAddr: '', macAddr: '' }), 3); }
    catch (e) { if (e.definite) this.#block(e); throw e; }
    const value = b.access_token || b.accessToken;
    if (!value) { const e = definite(`${NAME} 토큰을 받지 못했습니다. 앱키와 앱시크릿을 확인해 주세요.`, 'TOKEN'); this.#block(e); throw e; }
    this.token = { value, expires: this.now() + (num(b.expires_in) > 1200 ? num(b.expires_in) : 86400) * 1000 };
    this.onToken(this.token);
  }
  async #tr(tr, body, rank = 0) {
    if (!TRS.has(tr)) throw definite('이 앱은 KB증권 시세만 읽습니다.', 'READONLY');
    for (let again = false; ; again = true) {
      this.#check();
      await this.login();
      const used = this.token.value;
      try { return await this.#line(() => this.#post(`/api/v1/${tr}`, body, { appKey: this.appKey, Authorization: `bearer ${used}` }), rank); }
      catch (e) {
        if (e.code === 'I445') { if (this.token?.value === used) this.token = null; if (!again) continue; }
        if (['I445', 'I446', 'H049'].includes(e.code)) this.#block(e);   // 새 토큰도 안 되거나 권한이 없다
        throw e;
      }
    }
  }
  // 현재가 c, 어제 종가 대비 r, 시가 o, 거래량가중평균 vw, 매도·매수 1호가 ask·bid
  async quote(code, rank = 0) {
    const b = await this.#tr('ivu10140', { excg_clsf: '1', shrt_cd: code }, rank), n = (k) => { const v = num(b[k]); return v > 0 ? v : null; };
    const c = n('now_prc') || n('bdy_cls_prc'), base = n('sprc') || n('bdy_cls_prc');
    if (!c) throw new Error(`${NAME} 응답에 현재가 값이 없습니다.`);
    return { c, r: base ? +(c / base - 1).toFixed(6) : null, o: n('opn_prc'), vw: n('wt_avr_prc'), ask: n('s_sq1_askprc'), bid: n('b_sq1_askprc') };
  }
  async #chart(code, kind, minute, count) {
    const b = await this.#tr('ivs11560', { info_ccd: kind === 'D' ? '2' : '1', mkt_clsf: this.market(code) === 'Q' ? '1' : '0', chrt_clsf: kind, minute_tck_indx: minute, is_cd: code, inq_clsf: '2', strt_dy: '', inq_cnt: String(count) });
    const rows = Object.values(b).find((v) => Array.isArray(v) && v[0] && 'cls_prc_p2' in v[0]) || [];
    return rows.map((x) => ({ d: String(x.dt ?? '').trim(), t: String(x.tm ?? '').trim().padStart(6, '0').slice(0, 4), o: num(x.opn_prc_p2), h: num(x.hgh_prc_p2), l: num(x.lw_prc_p2), c: num(x.cls_prc_p2), v: num(x.vlm) || 0 }))
      .filter((x) => /^\d{8}$/.test(x.d) && x.c > 0).sort((a, z) => (a.d + a.t < z.d + z.t ? -1 : 1));
  }
  // 오늘 1분봉(시간 순서). hour(HHMMSS)까지
  async todayMinutes(code, day, hour) {
    const d = day.replace(/-/g, '');
    return (await this.#chart(code, 'B', '1', 400)).filter((x) => x.d === d && x.t >= '0900' && x.t <= hour.slice(0, 4) && x.o > 0).map(({ t, o, h, l, c, v }) => ({ t, o, h, l, c, v }));
  }
  async daily(code, count = 30) {
    const rows = (await this.#chart(code, 'D', '', count)).map((x) => ({ date: `${x.d.slice(0, 4)}-${x.d.slice(4, 6)}-${x.d.slice(6)}`, open: x.o > 0 ? x.o : null, close: x.c }));
    if (!rows.length) throw new Error(`${NAME} 일봉 없음`);
    return rows.slice(-count);
  }
}
module.exports = { KbFeed, HOST, TRS };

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
  // share: 계좌 중 장타 ETF 몫(나머지는 top5·직접 몫). 바뀌면 다음 점검에서 바로 리밸런싱한다.
  constructor({ broker, share = 1, label = '한국투자증권 모의계좌', ...rest }) {
    super(rest);
    this.broker = broker;
    this.share = share;
    if (this.s.alloc !== share) {
      if (this.s.alloc !== undefined || share !== 1) { this.s.lastWeek = null; this.log('info', `장타 비중을 계좌의 ${Math.round(share * 100)}%로 맞춥니다.`); }
      this.s.alloc = share;
    }
    // 목표 비중(종목·비율)이 바뀌면 다음 점검에서 바로 맞춘다
    const mix = JSON.stringify(S.targetWeights());
    if (this.s.mix !== mix) {
      if (this.s.mix !== undefined || this.s.synced) { this.s.lastWeek = null; this.log('info', '장타 구성이 바뀌어 바로 비중을 맞춥니다.'); }
      this.s.mix = mix;
    }
    this.brokerName = label;
    this.s.reasons ||= {};
    this.s.rounds ||= { date: null, n: 0 };
    this.s.lastSentAt ||= 0;
    this.s.intents ||= [];
    this.sideLeft = () => 0;   // 주문 데스크(top5·직접)에 남은 주식·미체결 수(폰에서 연결). 전량 매도는 이것까지 0이 돼야 끝난다
    this.s.coreNav ||= 1;
  }
  coreCodes() { return CODES; }
  // 사용자가 비율을 바꾸면 다음 점검에서 바로 맞춘다
  setShare(share) {
    if (this.s.alloc === share) { this.share = share; return; }
    this.share = this.s.alloc = share; this.s.lastWeek = null;
    this.log('info', `장타 비중을 계좌의 ${Math.round(share * 100)}%로 맞춥니다.`);
    this.save(this.s);
  }
  // 한투 실시간 가격(점검 사이에도 화면의 평가금액이 움직이게)
  livePrice(code, c) { if (CODES.includes(code) && c > 0 && this.s.prices?.[code] > 0) { this.#coreStep({ ...this.s.prices, [code]: c }); this.s.prices[code] = c; } }
  // 장타 몫만의 수익률: 들고 있던 수량 × 가격 변화를 이어 붙인다(입출금·비율 변경이 섞이지 않게. 수수료·분배금은 빠져 있다)
  #coreStep(next) {
    const s = this.s; let before = 0, after = 0;
    for (const [c, h] of Object.entries(s.holdings || {})) { const a = s.prices?.[c], b = next[c]; if (a > 0 && b > 0) { before += h.qty * a; after += h.qty * b; } }
    if (before > 0) s.coreNav *= after / before;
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
      try { bars = await this.fetchAll(CODES, 30); this.validate(bars); this.backup = false; } catch (e) {
        // 네이버가 막히면 한투 일봉으로 대신한다(두 곳 비교는 못 하지만 매매는 이어진다)
        try {
          bars = {}; for (const c of CODES) bars[c] = await this.broker.daily(c, 30);
          this.validate(bars);
          if (!this.backup) this.log('warn', `네이버 시세를 못 받아 증권사 시세로 대신합니다: ${e.message}`);
          this.backup = true;
        } catch (e2) { bars = null; err = e; }
      }
      const prices = {};
      for (const c of CODES) {   // 안 가진 종목 시세 조회가 실패해도 보유 감시·청산은 이어간다
        prices[c] = bal.holdings.find((h) => h.code === c)?.price;
        if (!prices[c]) { try { prices[c] = await this.broker.price(c); } catch (e) { prices[c] = this.s.prices[c] > 0 ? this.s.prices[c] : undefined; } }
      }
      if (bars && CODES.some((c) => Math.abs(prices[c] / bars[c].at(-1).close - 1) > 0.05)) { bars = null; err = new Error('시세가 두 곳에서 다름'); }
      this.sync(bars, orders, bal, prices, today);
      if (err) this.softFail('시세 확인 실패: ' + err.message);
      this.save(this.s);
      if (!waiting && settled) await this.trade(today, Boolean(bars));
      if (!err) this.misses = 0;
      this.save(this.s);
    } catch (e) {
      this.softFail('증권사 처리 실패: ' + e.message);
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
    } catch (e) { this.softFail('증권사 조회 실패: ' + e.message); }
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
    for (const c of CODES) s.base.qty[c] ??= held(c) - net(c);   // 그날 새로 넣은 종목: 처음 본 잔고를 기준으로 한 번만 적는다
    let matched = CODES.every((c) => held(c) === s.base.qty[c] + net(c));
    if (matched) s.mismatchAt = null;
    else if (!s.mismatchAt) s.mismatchAt = now;
    else if (now - s.mismatchAt >= UNKNOWN_MS) { this.log('warn', '체결 내역과 잔고가 계속 달라 잔고를 기준으로 맞췄습니다.'); rebase(); matched = true; }
    const sig = today + orders.map((o) => `${o.id}:${o.filled}:${o.remain}:${o.open}`).join();
    const same = this.sig === sig;
    this.sig = sig;
    return same && matched && s.intents.length === 0;
  }

  weights() { return Object.fromEntries(Object.entries(S.targetWeights()).map(([c, w]) => [c, w * this.share])); }
  equity() { return super.equity() + (this.s.other || 0); }
  weeklyOrders() { if (CODES.some((c) => !(this.s.prices?.[c] > 0))) return []; return S.planOrders(this.s, this.s.prices, this.weights(), '주간 리밸런싱', this.s.other || 0, { lots: true }); }
  // 기준가: 입금·출금은 좌수로 바꿔 수익률에서 뺀다(펀드 방식). 시작할 때 1.0
  nav() { return this.equity() / (this.s.units || this.s.initialCash); }
  checkRisk() {
    const s = this.s, nav = this.nav();
    s.peak = Math.max(s.peak, this.equity());
    s.peakNav = Math.max(s.peakNav ?? nav, nav);
    s.breaches = nav / s.peakNav - 1 <= -s.maxDrawdown ? s.breaches + 1 : 0;
    // 고점에서 10% 내려오면 한 번 알린다. 5% 안으로 돌아오면 다시 알릴 수 있다
    const dd = nav / s.peakNav - 1;
    if (dd > -0.05) s.warned = false;
    else if (dd <= -0.10 + 1e-9 && !s.warned) { s.warned = true; this.log('warn', `계좌가 가장 높았던 때보다 ${(-dd * 100).toFixed(1)}% 내려왔어요. ${(s.maxDrawdown * 100).toFixed(0)}%가 두 번 연속 확인되면 모두 팔고 멈춰요.`); }
    if (s.breaches >= 2 && s.status !== 'halted') {
      s.status = 'halted';
      s.statusReason = '손실 한도에 도달해 멈췄습니다. 보유 종목은 전량 매도합니다.';
      s.liquidate = '손실 한도';
      this.log('error', s.statusReason);
    }
  }
  resume() {
    const halted = this.s.status === 'halted', r = super.resume();
    if (halted && this.s.status === 'running') { this.s.peakNav = this.nav(); this.save(this.s); }
    return r;
  }
  recordEquity() { super.recordEquity(); const e = this.s.equityHistory.at(-1); if (e) e.nav = +this.nav().toFixed(6); }
  // 매매로 설명되지 않는 예수금 변화를 입금·출금으로 본다. 체결 직후엔 잔고 반영이 늦을 수 있어
  // 체결·미체결 변화가 없는 점검이 두 번 이어졌을 때만 판정하고, 1천원 단위로 딱 떨어지는 1만원 이상만 인정(분배금 등은 수익).
  // 해외지수 ETF 매도(세금 원천징수)가 낀 구간은 판정하지 않고 기준만 다시 잡는다.
  detectFlows(orders, bal, today) {
    const s = this.s, f = s.flow ||= { date: null, seen: {}, cash: null, pend: 0, tol: 100, taxed: false, quiet: 0 };
    const qtyNow = Object.fromEntries(bal.holdings.map((h) => [h.code, h.qty]));
    if (f.date !== today) { f.date = today; f.seen = {}; }
    f.dq ||= {};
    let moved = orders.some((o) => o.open);
    for (const o of orders) {
      const prev = f.seen[o.id] || { q: 0, amt: 0 };
      if (!(o.filled > prev.q)) continue;
      const amt = o.filled * o.avgPrice, d = amt - prev.amt;
      f.pend += o.side === 'buy' ? -d : d;
      f.dq[o.code] = (f.dq[o.code] || 0) + (o.side === 'buy' ? 1 : -1) * (o.filled - prev.q);
      f.tol += d * 0.0005;
      if (o.side === 'sell' && !CODES.includes(o.code)) f.fuzz = (f.fuzz || 0) + d * 0.0025;   // 주식 매도 거래세는 정확히 모른다: 그만큼은 출금으로 보지 않는다
      if (o.side === 'sell' && S.assetOf(o.code)?.gainTax) f.taxed = true;
      f.seen[o.id] = { q: o.filled, amt };
      moved = true;
    }
    const base = () => Object.assign(f, { cash: bal.cash, qty: qtyNow, dq: {}, pend: 0, tol: 100, fuzz: 0, taxed: false, peakNav: s.peakNav ?? null });
    if (f.cash === null || !f.qty) { base(); f.quiet = 0; return; }
    f.quiet = moved ? 0 : f.quiet + 1;
    if (f.quiet < 2) return;
    // 잔고 수량이 체결을 다 반영했을 때만(늦게 반영된 매수를 입금으로 오해하지 않게)
    const codes = new Set([...Object.keys(f.qty), ...Object.keys(qtyNow), ...Object.keys(f.dq)]);
    if ([...codes].some((c) => (f.qty[c] || 0) + (f.dq[c] || 0) !== (qtyNow[c] || 0))) return;
    const resid = bal.cash - f.cash - f.pend, lump = Math.round(resid / 1000) * 1000;
    if (!f.taxed && Math.abs(lump) >= 10000 + (f.fuzz || 0) && Math.abs(resid - lump) <= f.tol) this.addFlow(lump, today);
    base();
  }
  addFlow(amount, today) {
    const s = this.s, before = this.equity() - amount, units = s.units || s.initialCash;
    s.units = before > 0 ? units + amount / (before / units) : 0;
    if (!(s.units > 0)) { s.units = Math.max(1, this.equity()); s.peakNav = this.nav(); }   // 전액 출금 뒤 입금: 새 출발
    // 입금이 판정되기 전 점검들에서 기준가 고점이 부풀었을 수 있다 → 마지막 기준 시점 고점으로 되돌린다(가짜 손실 한도 방지)
    else if (s.flow?.peakNav != null) s.peakNav = Math.max(s.flow.peakNav, this.nav());
    s.breaches = 0;
    (s.flows ||= []).push({ date: today, at: M.isoKst(this.now()), amount });
    s.lastWeek = null;   // 입금은 이번 점검에 바로 나눠 산다
    this.log('info', `${amount > 0 ? '입금' : '출금'} ${Math.abs(amount).toLocaleString('ko-KR')}원을 확인했습니다. 수익률에서는 빼고, 정한 비율대로 나눠 넣습니다.`);
  }
  view() {
    const v = super.view(), w = this.weights(), s = this.s;
    for (const h of v.holdings) h.targetWeight = w[h.code];
    const nav = this.nav(), monday = M.mondayOf(M.dayKst(this.now()));
    const prev = s.equityHistory.filter((e) => e.date < monday && e.nav).at(-1);
    const flows = s.flows || [], deposits = flows.reduce((a, x) => a + x.amount, 0);
    return { ...v, coreShare: this.share, other: Math.round(s.other || 0), nav, totalReturn: nav - 1,
      weekReturn: prev ? nav / prev.nav - 1 : v.weekReturn, drawdown: Math.min(0, nav / (s.peakNav || nav) - 1),
      deposits, invested: s.initialCash + deposits, flows: flows.slice(-20) };
  }

  sync(bars, orders, bal, prices, today) {
    const s = this.s;
    s.cash = bal.cash;
    s.other = bal.holdings.filter((h) => !CODES.includes(h.code)).reduce((a, h) => a + h.qty * h.price, 0);
    this.#coreStep(prices);
    s.holdings = Object.fromEntries(bal.holdings.filter((h) => CODES.includes(h.code)).map((h) => [h.code, { qty: h.qty, avgPrice: h.avgPrice }]));
    s.prices = prices;
    if (s.synced) this.detectFlows(orders, bal, today);
    if (bars) s.marketDate = bars[CODES[0]].at(-1).date;
    s.lastCheckAt = M.isoKst(this.now());
    s.lastError = null;
    if (!s.synced) {
      s.synced = true; s.initialCash = s.peak = Math.round(this.equity()); s.units = s.initialCash;
      this.detectFlows(orders, bal, today);
      this.log('info', `${this.brokerName}에 연결했습니다.`);
    }
    for (const o of [...orders].reverse()) {
      if (!o.filled || !CODES.includes(o.code)) continue;
      const id = `${today}-${o.id}`;
      const t = { id, at: o.at, code: o.code, name: nameOf(o.code), side: o.side, qty: o.filled, price: Math.round(o.avgPrice), fee: null, reason: s.reasons[id] || '' };
      const i = s.trades.findIndex((x) => x.id === id);
      if (i >= 0) s.trades[i] = t; else s.trades.unshift(t);
    }
    s.trades.length = Math.min(s.trades.length, 500);
    s.sideQty = this.sideLeft();   // 0이어야 전량 매도 끝
    // 손실 감시는 일봉이 없어도 장중이면 증권사 잔고로 한다
    const mk = M.minuteKst(this.now()), wd = M.weekday(today);
    if (s.marketDate === today || (wd >= 1 && wd <= 5 && mk >= 9 * 60 + M.lateOf(today) && mk <= 15 * 60 + 30)) this.checkRisk();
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
    const sellOnly = this.s.liquidate && w >= 1 && w <= 5 && m >= OPEN + M.lateOf(today) && m <= CLOSE;
    if (!(quotesOk && this.canTrade()) && !sellOnly) return;
    const want = this.wants();
    if (!want || this.now() - this.s.lastSentAt < SETTLE_MS) return;
    if (want !== 'liquidate' && CODES.some((c) => !(this.s.prices[c] > 0))) return;   // 시세 없는 종목이 있으면 리밸런싱은 미룸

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
      if (want === 'liquidate') {
        if (this.s.sideQty > 0) return;   // top5·직접 주식이 아직 남아 있으면 그쪽 매도를 기다린다
        this.s.liquidate = null; this.log('warn', '전량 매도를 마쳤습니다.');
      }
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
        const id = await this.broker.order({ side: o.side, code: o.code, qty: o.qty, price: o.price }, () => this.wants() === want && M.minuteKst(this.now()) <= CLOSE);   // 대기·재시도로 주문 시간을 넘기면 안 보냄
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
const BUSY = ['EGW00201', 'EGW00215'];   // 초당 한도 초과: 접속 창구(201), 모의투자 원장(215)
const plainId = (v) => String(v).replace(/^0+/, '');
// definite: 증권사가 분명히 거절했거나 보내지 않은 경우. 그 외 실패는 접수됐을 수도 있다.
const definite = (msg) => Object.assign(new Error(msg), { definite: true });
const num = (v, what) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isFinite(n)) throw new Error(`한투 응답에 ${what} 값이 없습니다.`);
  return n;
};

class Kis {
  constructor({ appKey, appSecret, account, token = null }, { host = HOST, gapMs = 1100, retryMs = 1000, cacheMs = 4000, onToken = () => {} } = {}) {
    Object.assign(this, { appKey, appSecret, account, token, host, gapMs, retryMs, cacheMs, onToken });
    this.last = 0; this.cache = new Map();
    this.jobs = []; this.sent = new Map();   // sent: 낸 주문의 취소용 번호
  }
  // 모의투자는 호출 제한이 낮아 간격을 둔다.
  // 주력 엔진과 단타 주문기가 같이 부르므로 한 줄로 세워 간격을 지킨다.
  // urgent: 2 팔기·사기 → 1(true) +3% 걸기·다시 확인 → 0 보통 조회 순으로 먼저 나간다. 간격은 줄을 서기 전에 기다려, 그 사이 들어온 급한 주문이 앞선다.
  #request(path, init, guard, urgent = false) {
    return new Promise((ok, no) => {
      const job = { path, init, guard, urgent, ok, no }, at = this.jobs.findIndex((j) => +j.urgent < +urgent);
      if (at >= 0) this.jobs.splice(at, 0, job); else this.jobs.push(job);
      this.#drain();
    });
  }
  async #drain() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.jobs.length) {
        const wait = Math.max(this.last + this.gapMs, this.jobs[0].after || 0) - Date.now();
        if (wait > 0) { await sleep(Math.min(wait, 100)); continue; }   // 짧게 끊어 자서, 쉬는 동안 들어온 급한 주문이 앞서게 한다
        const j = this.jobs.shift();
        try { j.ok(await this.#send(j)); }
        catch (e) {
          if (!e.busy || (j.tries = (j.tries || 0) + 1) > 3) { j.no(e); continue; }
          j.after = Date.now() + this.retryMs * j.tries;
          const at = this.jobs.findIndex((x) => +x.urgent <= +j.urgent);   // 같은 급끼리는 원래 순서대로
          this.jobs.splice(at < 0 ? this.jobs.length : at, 0, j);
        }
      }
    } finally { this.running = false; }
  }
  // 간격은 보낸 때와 응답 받은 때 둘 다에서 잰다(응답이 늦으면 다음 요청이 바로 붙어 초당 한도에 걸린다).
  // 초당 한도 초과(BUSY)는 증권사가 받지 않은 요청이라, 쉬었다 다시 보내도 중복 주문이 되지 않는다.
  async #send({ path, init, guard }) {
    if (guard && !guard()) throw definite('정지되어 주문을 보내지 않았습니다.');
    this.last = Date.now();
    try { return await this.#once(path, init); } finally { this.last = Math.max(this.last, Date.now()); }
  }
  async #once(path, init) {
    let r, body;
    try { r = await fetch(this.host + path, { ...init, signal: AbortSignal.timeout(8000) }); } catch { throw new Error('한투 서버에 연결할 수 없습니다.'); }
    try { body = await r.json(); } catch { throw new Error(`한투 응답을 읽을 수 없습니다(${r.status}).`); }
    if (!r.ok || (body.rt_cd !== undefined && body.rt_cd !== '0')) {
      const code = body.error_code || body.msg_cd || r.status;
      if (['EGW00121', 'EGW00123'].includes(code)) this.token = null;   // 만료된 토큰은 다음에 새로 받는다
      const msg = `한투 오류 ${code}: ${(body.error_description || body.msg1 || '알 수 없는 오류').trim()}`;
      throw Object.assign(body.rt_cd || body.error_code ? definite(msg) : new Error(msg), { code, busy: BUSY.includes(code) });
    }
    return { body, more: ['M', 'F'].includes(r.headers.get('tr_cont')) };
  }
  // 토큰은 1분에 한 번만 발급되므로 만료 10분 전까지 다시 쓴다.
  async login() {
    if (this.token && this.token.expires - 6e5 > Date.now()) return;
    // 주력·단타가 동시에 불러도 발급은 한 번만
    return (this.logging ||= this.#issue().finally(() => { this.logging = null; }));
  }
  async #issue() {
    const { body } = await this.#request('/oauth2/tokenP', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant_type: 'client_credentials', appkey: this.appKey, appsecret: this.appSecret }),
    }, undefined, 2);   // 토큰이 없으면 급한 매도도 못 나간다
    if (!body.access_token || !(body.expires_in > 0)) throw new Error('한투 토큰을 받지 못했습니다.');
    this.token = { value: body.access_token, expires: Date.now() + body.expires_in * 1000 };
    this.onToken(this.token);
  }
  #headers(trId, cont) {
    return { 'Content-Type': 'application/json', authorization: `Bearer ${this.token.value}`,
      appkey: this.appKey, appsecret: this.appSecret, tr_id: trId, custtype: 'P', tr_cont: cont };
  }
  async #get(path, trId, params, cont = '', urgent = false) {
    await this.login();
    return this.#request(`${path}?${new URLSearchParams(params)}`, { headers: this.#headers(trId, cont) }, undefined, urgent);
  }
  async #post(path, trId, body, guard, urgent) {
    await this.login();
    return (await this.#request(path, { method: 'POST', headers: this.#headers(trId, ''), body: JSON.stringify(body) }, guard, urgent)).body;
  }
  // 주력 엔진과 단타 주문기가 같은 분에 잔고·주문을 각각 읽으므로 몇 초간 결과를 나눠 쓴다(호출 수 절반).
  // 주문·취소를 보내면 바로 비운다. 실패한 조회는 남기지 않는다. 받은 쪽이 고쳐도 서로 영향 없게 복사해서 준다.
  #cached(key, fn) {
    const hit = this.cache.get(key), now = Date.now();
    if (!hit || now - hit.at > this.cacheMs) {
      if (this.cache.size > 20) this.cache.clear();   // 날짜별 주문 키가 쌓이지 않게
      const p = fn(); this.cache.set(key, { at: now, p });
      p.catch(() => { if (this.cache.get(key)?.p === p) this.cache.delete(key); });
      return p.then((v) => JSON.parse(JSON.stringify(v)));
    }
    return hit.p.then((v) => JSON.parse(JSON.stringify(v)));
  }
  get #acct() { return { CANO: this.account.slice(0, 8), ACNT_PRDT_CD: this.account.slice(8) }; }
  // 웹소켓 접속키(24시간). 토큰과 따로 받는다
  async approval() {
    const { body } = await this.#request('/oauth2/Approval', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant_type: 'client_credentials', appkey: this.appKey, secretkey: this.appSecret }) });
    if (!body.approval_key) throw new Error('한투 실시간 접속키를 받지 못했습니다.');
    return body.approval_key;
  }
  // 현재가, 어제보다 등락률, 시가, 거래량가중평균가(실시간이 끊겼을 때 대신 쓴다)
  async quote(code, urgent = false) {
    const { body } = await this.#get('/uapi/domestic-stock/v1/quotations/inquire-price', 'FHKST01010100', { FID_COND_MRKT_DIV_CODE: 'J', FID_INPUT_ISCD: code }, '', urgent);
    const o = body.output || {};
    return { c: num(o.stck_prpr, '현재가'), r: Number.isFinite(+o.prdy_ctrt) ? +(+o.prdy_ctrt / 100).toFixed(6) : null, o: +o.stck_oprc || null, vw: +o.wghn_avrg_stck_prc || null };
  }
  // 오늘 1분봉. hour(HHMMSS)부터 거슬러 최대 30개, 시간 오름차순
  async todayMinutes(code, day, hour) {
    const d = day.replace(/-/g, '');
    const { body } = await this.#get('/uapi/domestic-stock/v1/quotations/inquire-time-itemchartprice', 'FHKST03010200', {
      FID_ETC_CLS_CODE: '', FID_COND_MRKT_DIV_CODE: 'J', FID_INPUT_ISCD: code, FID_INPUT_HOUR_1: hour, FID_PW_DATA_INCU_YN: 'N' });
    return (body.output2 || []).filter((r) => r.stck_bsop_date === d && /^\d{6}$/.test(r.stck_cntg_hour || '') && +r.stck_prpr > 0)
      .map((r) => ({ t: r.stck_cntg_hour.slice(0, 4), o: +r.stck_oprc, h: +r.stck_hgpr, l: +r.stck_lwpr, c: +r.stck_prpr, v: +r.cntg_vol || 0 })).reverse();
  }
  async price(code) {   // 지정가 계산에 쓰이므로 캐시하지 않는다
    const { body } = await this.#get('/uapi/domestic-stock/v1/quotations/inquire-price', 'FHKST01010100',
      { FID_COND_MRKT_DIV_CODE: 'J', FID_INPUT_ISCD: code });
    return num(body.output?.stck_prpr, '현재가');
  }
  // 일봉(수정주가) 최근 count개, 날짜 오름차순 [{date, open, close}]. 네이버 시세가 막혔을 때 대신 쓴다.
  async daily(code, count = 30) {
    const end = new Date(Date.now() + 9 * 3600e3), start = new Date(end - Math.ceil(count * 1.6 + 10) * 864e5);
    const f = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');
    const { body } = await this.#get('/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice', 'FHKST03010100', {
      FID_COND_MRKT_DIV_CODE: 'J', FID_INPUT_ISCD: code, FID_INPUT_DATE_1: f(start), FID_INPUT_DATE_2: f(end), FID_PERIOD_DIV_CODE: 'D', FID_ORG_ADJ_PRC: '0' });
    const rows = (body.output2 || []).filter((r) => /^\d{8}$/.test(r.stck_bsop_date || '') && +r.stck_clpr > 0)
      .map((r) => ({ date: `${r.stck_bsop_date.slice(0, 4)}-${r.stck_bsop_date.slice(4, 6)}-${r.stck_bsop_date.slice(6)}`, open: +r.stck_oprc > 0 ? +r.stck_oprc : null, close: +r.stck_clpr })).reverse();
    if (!rows.length) throw new Error('한투 일봉 없음');
    return rows.slice(-count);
  }
  // 오늘(지금까지)을 포함한 일봉 [날짜8, 시, 고, 저, 종, 거래량] 날짜순(수정주가). 밤 단타가 종목마다 한 번씩 부른다
  async candles(code) {
    const f = (ms) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10).replace(/-/g, ''), now = Date.now();
    const { body } = await this.#get('/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice', 'FHKST03010100', {
      FID_COND_MRKT_DIV_CODE: 'J', FID_INPUT_ISCD: code, FID_INPUT_DATE_1: f(now - 120 * 864e5), FID_INPUT_DATE_2: f(now), FID_PERIOD_DIV_CODE: 'D', FID_ORG_ADJ_PRC: '0' }, '', -1);   // 수백 번 부르므로 다른 조회보다도 뒤에
    return (body.output2 || []).filter((r) => /^\d{8}$/.test(r.stck_bsop_date || '') && +r.stck_clpr > 0)
      .map((r) => [r.stck_bsop_date, +r.stck_oprc, +r.stck_hgpr, +r.stck_lwpr, +r.stck_clpr, +r.acml_vol]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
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
  // fresh: 방금 상태가 꼭 필요할 때(캐시 안 씀), urgent: 청산 중이라 먼저
  balance({ fresh = false, urgent = false } = {}) { if (fresh) this.cache.delete('bal'); return this.#cached('bal', () => this.#balance(urgent)); }
  async #balance(urgent) {
    const { body, more } = await this.#get('/uapi/domestic-stock/v1/trading/inquire-balance', 'VTTC8434R', {
      ...this.#acct, AFHR_FLPR_YN: 'N', OFL_YN: '', INQR_DVSN: '02',
      UNPR_DVSN: '01', FUND_STTL_ICLD_YN: 'N', FNCG_AMT_AUTO_RDPT_YN: 'N', PRCS_DVSN: '00', CTX_AREA_FK100: '', CTX_AREA_NK100: '' }, '', urgent);
    if (more) throw new Error('보유 종목이 너무 많아 잔고를 다 읽지 못했습니다. 자동투자 전용 계좌를 쓰세요.');
    const sum = body.output2?.[0];
    return {
      cash: num(sum?.prvs_rcdl_excc_amt, 'D+2 예수금'), total: num(sum?.tot_evlu_amt, '총평가금액'),
      holdings: (body.output1 || []).map((h) => ({ code: h.pdno, name: h.prdt_name, qty: num(h.hldg_qty, '보유수량'),
        avgPrice: num(h.pchs_avg_pric, '매입가'), price: num(h.prpr, '현재가') })).filter((h) => h.qty > 0),
    };
  }
  // 하루치 주문 내역. day: YYYY-MM-DD
  orders(day, { fresh = false, urgent = false } = {}) { if (fresh) this.cache.delete(`o${day}`); return this.#cached(`o${day}`, () => this.#orders(day, urgent)); }
  async #orders(day, urgent) {
    const d = day.replace(/-/g, ''), out = [];
    let fk = '', nk = '', cont = '';
    for (let page = 0; page < 10; page++) {
      const { body, more } = await this.#get('/uapi/domestic-stock/v1/trading/inquire-daily-ccld', 'VTTC0081R', {
        ...this.#acct, INQR_STRT_DT: d, INQR_END_DT: d, SLL_BUY_DVSN_CD: '00', PDNO: '', CCLD_DVSN: '00', INQR_DVSN: '00', INQR_DVSN_3: '00',
        ORD_GNO_BRNO: '', ODNO: '', INQR_DVSN_1: '', CTX_AREA_FK100: fk, CTX_AREA_NK100: nk, EXCG_ID_DVSN_CD: 'KRX' }, cont, urgent);
      for (const o of body.output1 || []) {
        const t = String(o.ord_tmd).padStart(6, '0'), remain = num(o.rmn_qty, '잔여수량');
        out.push({ id: plainId(o.odno), orig: o.orgn_odno === o.odno ? '' : plainId(o.orgn_odno || ''), rawId: o.odno, branch: o.ord_gno_brno, code: o.pdno, side: o.sll_buy_dvsn_cd === '01' ? 'sell' : 'buy', qty: num(o.ord_qty, '주문수량'),
          filled: num(o.tot_ccld_qty, '체결수량'), avgPrice: num(o.avg_prvs, '체결가'), remain, open: remain > 0 && o.cncl_yn !== 'Y',
          at: `${day}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}+09:00` });
      }
      if (!more) return out;
      fk = body.ctx_area_fk100; nk = body.ctx_area_nk100; cont = 'N';
    }
    throw new Error('오늘 주문이 너무 많아 다 읽지 못했습니다.');
  }
  // 지정가 주문. 자동 재시도하지 않는다(중복 주문 방지). guard는 전송 직전에 다시 확인한다.
  async order({ side, code, qty, price }, guard, urgent = false) {
    if (!Number.isInteger(qty) || qty <= 0 || !Number.isInteger(price) || price <= 0) throw definite('잘못된 주문');
    this.cache.clear();
    const body = await this.#post('/uapi/domestic-stock/v1/trading/order-cash', side === 'sell' ? 'VTTC0011U' : 'VTTC0012U', {
      ...this.#acct, PDNO: code, ORD_DVSN: '00', ORD_QTY: String(qty), ORD_UNPR: String(price), EXCG_ID_DVSN_CD: 'KRX', SLL_TYPE: side === 'sell' ? '01' : '', CNDT_PRIC: '' }, guard, urgent);
    this.cache.clear();
    if (!body.output?.ODNO) throw new Error('주문번호를 받지 못했습니다.');
    const id = plainId(body.output.ODNO);
    if (this.sent.size > 300) this.sent.clear();
    this.sent.set(id, { rawId: body.output.ODNO, branch: body.output.KRX_FWDG_ORD_ORGNO });
    return id;
  }
  // 정정: 남은 수량 전부의 가격만 바꾼다. 취소 → 확인 → 새 주문(3번)을 한 번에 끝낸다. 새 주문번호를 돌려준다
  async amend(o, price, guard, urgent = false) {
    if (!Number.isInteger(price) || price <= 0) throw definite('잘못된 주문');
    this.cache.clear();
    const { output = {} } = await this.#post('/uapi/domestic-stock/v1/trading/order-rvsecncl', 'VTTC0013U', {
      ...this.#acct, KRX_FWDG_ORD_ORGNO: o.branch, ORGN_ODNO: o.rawId, ORD_DVSN: '00', RVSE_CNCL_DVSN_CD: '01', ORD_QTY: '0', ORD_UNPR: String(price), QTY_ALL_ORD_YN: 'Y', EXCG_ID_DVSN_CD: 'KRX' }, guard, urgent);
    this.cache.clear();
    const raw = output.ODNO || output.odno;
    if (!raw) throw new Error('정정 주문번호를 받지 못했습니다.');
    this.sent.set(plainId(raw), { rawId: raw, branch: output.KRX_FWDG_ORD_ORGNO || output.krx_fwdg_ord_orgno || o.branch });
    return plainId(raw);
  }
  cancel(o, urgent = false) {
    this.cache.clear();
    return this.#post('/uapi/domestic-stock/v1/trading/order-rvsecncl', 'VTTC0013U', {
      ...this.#acct, KRX_FWDG_ORD_ORGNO: o.branch, ORGN_ODNO: o.rawId, ORD_DVSN: '00', RVSE_CNCL_DVSN_CD: '02', ORD_QTY: '0', ORD_UNPR: '0', QTY_ALL_ORD_YN: 'Y', EXCG_ID_DVSN_CD: 'KRX' }, undefined, urgent);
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
const BASE = { id: 'base', name: '반반 방식(이전 장타)', idea: '국장과 미장을 반씩 사서 계속 보유하고 비중이 벌어지면 맞춤', risk: '시장이 내리면 그대로 함께 내림',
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
      for (const d of days.filter((x) => x > from && x >= b.start && (x < today || (x === today && minute >= FILL_AT + M.lateOf(today))))) {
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
__def("live", function (module, exports, require, __dirname) {
'use strict';
// 한투 모의투자 실시간(웹소켓). 체결가 H0STCNT0, 내 주문 체결통보 H0STCNI9.
// 통신선은 host(폰 Kotlin)가 열고 닫기만 하고, 규약은 모두 여기서 처리한다(앱을 다시 깔지 않고 고칠 수 있게).
//   send({ op: 'open'|'send'|'pong'|'close', id, url?, text? }) : host에 부탁
//   event({ id, op: 'open'|'msg'|'close', data? })              : host가 알려 줌
// 값은 한투 것만 쓴다. 끊기면 price()가 null이 되고, 부르는 쪽이 한투 REST 현재가로 대신한다.
const M = require('./market');
const { decrypt } = require('./aes');

const URLS = ['ws://ops.koreainvestment.com:31000/tryitout', 'ws://ops.koreainvestment.com:31000/'];   // 한투 예제에 둘 다 있다. 등록 하나 못 하고 끊기면 번갈아 쓴다
const GAP_MS = 120, REPLY_MS = 1500, SKIP_MS = 30 * 60e3;   // 등록은 하나씩: 답을 받고(없으면 1.5초 뒤) 다음 것을 보낸다. 한꺼번에 보내면 한투가 끊을 수 있다
const TICK = 'H0STCNT0', NOTICE = 'H0STCNI9';
const TICK_N = 46;                 // 체결가 한 건의 칸 수(건수로 나눠 확인)
const MAX_CODES = 35;              // 한 접속 등록 한도 41건보다 여유 있게
const DEAD_MS = 45e3;              // 이만큼 아무 신호가 없으면 끊긴 것으로 본다(PINGPONG은 약 10초마다)
const FROM = 8 * 60 + 50, TO = 15 * 60 + 35, OPEN = 9 * 60, CLOSE = 15 * 60 + 30;
const KEY_MS = 12 * 3600e3;
const hhmm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + String(m % 60).padStart(2, '0');
const mins = (t) => +t.slice(0, 2) * 60 + +t.slice(2, 4);

class KisLive {
  // approval(): 접속키, minutes(code, day, 'HHMMSS'): 한투 1분봉(빈 곳 채우기)
  constructor({ approval, minutes, send = null, htsId = '', now = Date.now, onTick = () => {}, onNotice = () => {}, onReady = () => {}, later = (fn, ms) => setTimeout(fn, ms) }) {
    Object.assign(this, { approval, minutes, send, htsId: String(htsId || '').replace(/[\s\u200b-\u200d\ufeff]/g, ''), now, onTick, onNotice, onReady, later });
    this.want = []; this.codes = new Map();   // code → { ok, c, r, o, vw, at, bars: Map }
    this.id = 0; this.state = send ? 'idle' : 'off'; this.fails = 0; this.retryAt = 0; this.echo = false; this.lastAt = 0;
    this.notice = false; this.error = null; this.filling = new Map();
    this.queue = []; this.pend = null; this.okN = 0; this.path = 0; this.first = 0; this.blame = new Map(); this.skip = new Map();
  }
  get alive() { return this.state === 'open' && this.now() - this.lastAt < DEAD_MS; }
  get noticeOn() { return this.alive && this.notice; }

  #inHours(now = this.now()) { const w = M.weekday(M.dayKst(now)), m = M.minuteKst(now); return w >= 1 && w <= 5 && m >= FROM && m <= TO; }
  #open() { return OPEN + M.lateOf(M.dayKst(this.now())); }   // 오늘 장이 열리는 분
  // 볼 종목. 앞에 있는 것이 먼저다. hot: 1분봉까지 미리 채울 종목(한투 조회를 아끼려고 필요한 것만)
  setCodes(list, hot = list) {
    this.hot = hot;
    const want = [...new Set(list)].slice(0, MAX_CODES);
    if (want.join() === this.want.join()) return;
    const add = want.filter((c) => !this.want.includes(c)), del = this.want.filter((c) => !want.includes(c));
    this.want = want;
    if (this.state !== 'open') return;
    for (const c of del) { this.#ask(TICK, c, false); const b = this.codes.get(c); if (b) b.ok = false; }
    for (const c of add) this.#ask(TICK, c, true);
  }
  // 10초마다(또는 더 자주) 부른다: 붙이기·끊긴 것 알아채기·하루 넘어가면 비우기
  tick() {
    const now = this.now(), day = M.dayKst(now);
    if (this.day !== day) { this.day = day; this.codes = new Map(); this.filling.clear(); if (this.state === 'open') this.#drop('날짜 바뀜', 0); }
    if (!this.send) return;
    if (!this.#inHours(now)) { if (this.state !== 'idle') { this.#close(); this.state = 'idle'; } return; }
    if (this.state === 'open' && now - this.lastAt > DEAD_MS) this.#drop('신호 없음');
    if (this.state === 'opening' && now - this.openAt > 20e3) this.#drop('접속 시간 초과');
    if (this.state === 'open') for (const [k, until] of this.skip) if (until <= now) {   // 빼 두었던 것을 다시 등록해 본다
      this.skip.delete(k);
      if (k === NOTICE + this.htsId) this.#ask(NOTICE, this.htsId, true); else if (this.want.includes(k.slice(TICK.length))) this.#ask(TICK, k.slice(TICK.length), true);
    }
    if ((this.state === 'idle' || this.state === 'wait') && now >= this.retryAt) this.#connect();
  }
  async #connect() {
    this.state = 'opening'; this.openAt = this.now();
    const id = ++this.id;
    try {
      if (!this.key || this.now() - this.keyAt > KEY_MS) { this.key = await this.approval(); this.keyAt = this.now(); }
    } catch (e) { if (id === this.id) this.#drop(e.message); return; }
    if (id !== this.id) return;
    this.openAt = this.now();
    this.send({ op: 'open', id, url: URLS[this.path] });
  }
  #close() { if (this.id) this.send({ op: 'close', id: this.id }); this.id++; this.notice = false; this.queue = []; this.pend = null; for (const b of this.codes.values()) { b.ok = false; b.c = null; } }
  #drop(why, wait) {
    if (this.ponged && this.state === 'open' && this.now() - this.ponged < 60e3 && this.now() - this.openedAt < 180e3) this.echo = !this.echo;   // 응답 방식이 안 맞아 끊겼을 수 있다
    if (this.state === 'open') {
      if (this.unanswered) this.pend = { tr: NOTICE, key: this.htsId };   // 체결 알림에 답이 없어 다음 것으로 넘어갔어도 까닭은 그것으로 본다
      if (this.now() - this.openedAt > 60e3) this.fails = 0;
      else if (!this.okN) { this.path = 1 - this.path; this.key = null; this.first++; }   // 하나도 등록하지 못했다: 주소·접속키·처음 등록할 종목을 바꿔 본다
      else if (this.pend) {   // 등록에 답 없이 끊겼다. 같은 것에서 두 번이면 빼고 붙어서 나머지 실시간을 살린다
        const k = this.pend.tr + this.pend.key, n = (this.blame.get(k) || 0) + 1; this.blame.set(k, n);
        if (n >= 2) { this.blame.delete(k); this.skip.set(k, this.now() + SKIP_MS); if (this.pend.tr === NOTICE) this.noticeError = `${this.said ? `한투 답: ${this.said}` : '한투가 답 없이 연결을 끊었어요'} (앱에 넣은 ID는 ${this.htsId.length}자). HTS ID를 확인해 주세요.`; }
      }
      if (/EOF|reset|closed|abort|닫음/i.test(why)) why = [this.said, `한투가 연결을 끊었어요(${this.okN}개 등록${this.pend ? `, ${this.pend.tr === NOTICE ? '체결 알림' : this.pend.key} 등록 중` : ''})`].filter(Boolean).join(' · ');
    }
    this.#close();
    this.error = why; this.fails++;
    this.state = 'wait'; this.retryAt = this.now() + (wait ?? Math.min(30e3, 1500 * 2 ** Math.min(this.fails, 5)));
    if (this.fails === 3) console.error('한투 실시간 연결:', why);
    try { setTimeout(() => this.tick(), Math.max(0, this.retryAt - this.now()) + 50); } catch { /* 다음 점검 때 */ }
  }
  #ask(tr, key, on) {
    if (on && this.skip.get(tr + key) > this.now()) return;
    if (on) this.skip.delete(tr + key);
    this.queue.push({ tr, key, on });
    if (!this.pend && !this.gap) this.#next();
  }
  #next() {
    const q = this.pend = this.queue.shift() || null, id = this.id; if (!q) return;
    if (q.tr === NOTICE) this.unanswered = true;
    this.#sub(q.tr, q.key, q.on);
    this.later(() => { if (id === this.id && this.pend === q) this.#next(); }, REPLY_MS);
  }
  #replied(tr, key) {
    if (this.pend?.tr !== tr || (key && String(key).trim() !== this.pend.key)) return;   // 늦게 온 앞 종목의 답에 넘어가지 않는다
    const id = this.id; this.pend = null; this.gap = true;
    this.later(() => { this.gap = false; if (id === this.id) this.#next(); else if (this.state === 'open' && !this.pend) this.#next(); }, GAP_MS);
  }
  #sub(tr, key, on) {
    this.send({ op: 'send', id: this.id, text: JSON.stringify({ header: { approval_key: this.key, custtype: 'P', tr_type: on ? '1' : '2', 'content-type': 'utf-8' }, body: { input: { tr_id: tr, tr_key: key } } }) });
  }

  event(ev) {
    if (ev.id !== this.id) return;   // 이미 버린 접속
    if (ev.op === 'open') {
      this.state = 'open'; this.lastAt = this.openedAt = this.now(); this.ponged = 0;
      this.okN = 0; this.said = null; this.unanswered = false; if (!(this.skip.get(NOTICE + this.htsId) > this.now())) this.noticeError = null;
      const s = this.first % (this.want.length || 1);
      [...this.want.slice(s), ...this.want.slice(0, s)].forEach((c, i) => { this.#ask(TICK, c, true); if (!i && this.htsId) this.#ask(NOTICE, this.htsId, true); });   // 종목 하나를 먼저 등록해 접속이 되는지 본다
      if (!this.want.length && this.htsId) this.#ask(NOTICE, this.htsId, true);
      return;
    }
    if (ev.op === 'close') { this.#drop(ev.data || '끊김'); return; }
    if (ev.op !== 'msg' || this.state !== 'open') return;
    this.lastAt = this.now();
    const s = String(ev.data || '');
    try { if (s[0] === '0' || s[0] === '1') this.#data(s); else this.#system(s); } catch (e) { this.bad = (this.bad || 0) + 1; if (this.bad <= 3) console.error('한투 실시간 해석:', e.message); }
  }
  #system(s) {
    const j = JSON.parse(s), h = j.header || {}, b = j.body || {};
    if (h.tr_id === 'PINGPONG') { this.ponged = this.now(); this.send({ op: this.echo ? 'send' : 'pong', id: this.id, text: s }); return; }
    const msg = String(b.msg1 || '').trim(), ok = b.rt_cd === '0' || /ALREADY IN SUBSCRIBE/i.test(msg);
    this.#replied(h.tr_id, h.tr_key);
    const mine = h.tr_id === NOTICE || (!h.tr_id && this.unanswered); if (h.tr_id === NOTICE) this.unanswered = false;
    if (ok) {
      this.okN++; this.error = null;
      if (h.tr_id === NOTICE && b.output?.key) { this.cipher = { key: b.output.key, iv: b.output.iv }; const first = !this.notice; this.notice = !/UNSUBSCRIBE/i.test(msg); if (first) this.onReady(); }
      if (h.tr_id === TICK && !/UNSUBSCRIBE/i.test(msg) && this.want.includes(h.tr_key)) { const x = this.#book(h.tr_key); x.ok = true; x.subAt = this.now(); x.c = null; if (M.minuteKst(x.subAt) < this.#open()) x.full = { day: this.day, to: this.#open() }; else if (this.hot.includes(h.tr_key)) this.fill(h.tr_key); }
      if (h.tr_id === TICK && /UNSUBSCRIBE/i.test(msg)) Object.assign(this.#book(h.tr_key), { ok: false, c: null });
      return;
    }
    if (h.tr_id === TICK && this.codes.has(h.tr_key)) Object.assign(this.codes.get(h.tr_key), { ok: false, c: null });
    this.error = this.said = msg || '한투 실시간 오류';
    if (/approval/i.test(msg)) { this.key = null; this.#drop(msg); } else if (/ALREADY IN USE/i.test(msg)) this.#drop('같은 키로 다른 곳이 접속해 있어요.', 20e3);
    else if (/htsid/i.test(msg)) {   // 이 답에는 tr_id가 비어 올 수 있다
      const low = this.htsId.toLowerCase();
      if (low !== this.htsId) this.htsId = low;   // 자판이 첫 글자를 대문자로 바꿨을 수 있다: 소문자로 한 번 더
      else { this.noticeError = `한투 답: ${msg} (앱에 넣은 ID는 ${this.htsId.length}자). 설정 → 폰 설정에서 고쳐 주세요.`; this.skip.set(NOTICE + this.htsId, Infinity); }
      this.pend = null; this.unanswered = false; this.#drop(this.noticeError || msg, 1000);
    }   // 한투는 이 답 뒤에 접속을 끊는다: 먼저 끊고 알림만 빼고 바로 붙는다. ID를 고치면 엔진이 새로 뜬다
    else { if (mine) this.noticeError = msg; console.error('한투 실시간:', h.tr_id, msg); }
  }
  #data(s) {
    const a = s.indexOf('|'), b = s.indexOf('|', a + 1), c = s.indexOf('|', b + 1);
    const tr = s.slice(a + 1, b), n = +s.slice(b + 1, c) || 1;
    let body = s.slice(c + 1);
    if (tr === NOTICE) {
      if (s[0] === '1' || !body.includes('^')) { if (!this.cipher) return; body = decrypt(this.cipher.key, this.cipher.iv, body); }
      const f = body.split('^');
      this.onNotice({ id: f[2].replace(/^0+/, ''), orig: (f[3] || '').replace(/^0+/, ''), side: f[4] === '01' ? 'sell' : 'buy', code: f[8], qty: +f[9] || 0, price: +f[10] || 0,
        time: f[11], refused: f[12] === '1', filled: f[13] === '2', amend: f[5], orderQty: +f[16] || 0 });
      return;
    }
    if (tr !== TICK) return;
    const f = body.split('^'), w = f.length % n === 0 && f.length / n >= 40 ? f.length / n : TICK_N;
    for (let i = 0; i + 14 <= f.length && i < w * n; i += w) this.#trade(f.slice(i, i + w));
  }
  #book(code) { let x = this.codes.get(code); if (!x) this.codes.set(code, x = { ok: false, c: null, bars: new Map() }); return x; }
  #trade(f) {
    const code = f[0], t = f[1], c = +f[2], v = +f[12] || 0, day = M.dayKst(this.now()).replace(/-/g, '');
    if (!(c > 0) || !/^\d{6}$/.test(t || '') || (f[33] && f[33] !== day)) return;
    if (!this.want.includes(code)) return;   // 뺀 종목의 늦은 체결
    const k = t.slice(0, 4);
    if (k < hhmm(this.#open())) return;   // 장 시작 전 시간외 체결(전날 종가)은 가격으로도 봉으로도 쓰지 않는다
    const x = this.#book(code);
    if (x.t && t < x.t) return;   // 순서가 뒤바뀐 오래된 체결
    Object.assign(x, { ok: true, c, t, at: this.now(), r: Number.isFinite(+f[5]) ? +(+f[5] / 100).toFixed(6) : null, vw: +f[6] || null, o: +f[7] || null, tape: [18, 22, 38, 39, 42].map((i) => (f[i] !== '' && Number.isFinite(+f[i]) ? +f[i] : null)) });   // 체결강도, 매수 비율, 매도 잔량, 매수 잔량, 전일 같은 시각 대비 거래량(%)
    if (k <= '1530') {
      const b = x.bars.get(k);
      if (!b) x.bars.set(k, { t: k, o: c, h: c, l: c, c, v }); else { b.h = Math.max(b.h, c); b.l = Math.min(b.l, c); b.c = c; b.v += v; }
    }
    this.onTick(code, x);
  }
  // 등록 전·끊긴 동안의 1분봉을 한투 REST로 채운다. 등록한 그 분은 다 지난 뒤 한 번 더 받아 덮는다
  fill(code) {
    if (this.filling.has(code)) return this.filling.get(code);
    const p = this.#fill(code).catch((e) => { this.fillError = e.message; }).finally(() => this.filling.delete(code));
    this.filling.set(code, p);
    return p;
  }
  async #fill(code) {
    const day = M.dayKst(this.now()), x = this.#book(code);
    let hour = Math.min(M.minuteKst(this.now()), CLOSE), now0 = hour;
    const open = this.#open();
    if (hour < open) return;
    const have = x.full && x.full.day === day ? x.full.to : null;   // 이 분까지는 이미 다 받았다
    for (let page = 0; page < 14; page++) {
      const add = await this.minutes(code, day, hhmm(hour) + '00');
      const live = x.subAt && x.ok ? M.minuteKst(x.subAt) : 9999;    // 등록한 다음 분부터는 실시간 봉이 맞다
      for (const b of add) if (mins(b.t) >= open && (mins(b.t) <= live || !x.bars.has(b.t))) x.bars.set(b.t, b);
      if (!add.length || mins(add[0].t) <= open || (have != null && mins(add[0].t) <= have)) break;
      hour = mins(add[0].t) - 1;
    }
    x.full = { day, to: now0 - 1 }; x.fillAt = this.now();
  }

  // 지금 믿을 수 있는 실시간 가격(없으면 null). 거래가 뜸해도 접속이 살아 있으면 마지막 체결가가 지금 가격이다
  price(code) { const x = this.codes.get(code); return this.alive && x?.ok && x.c > 0 ? { c: x.c, r: x.r, o: x.o, vw: x.vw, at: x.at, src: 'live' } : null; }
  // 지금 체결에 실려 온 장중 정보(기록용): [가격, 전일 대비, 시가, 체결강도, 매수 비율, 매도 잔량, 매수 잔량, 거래량 비율]
  tape(code) { const x = this.price(code) && this.codes.get(code); return x?.tape && x.o > 0 ? [x.c, x.r, x.o, ...x.tape] : null; }
  // 오늘 1분봉. 시간 순서
  async bars(code) {
    const x = this.#book(code), now = this.now(), m = Math.min(M.minuteKst(now), CLOSE);
    const live = this.alive && x.ok;
    // 실시간이면: 등록한 분이 끝난 뒤 한 번 더 채운다. 아니면: 15초마다 REST로 새로 받는다
    const need = live ? !x.full || (x.subAt && x.full.to < M.minuteKst(x.subAt) && m > M.minuteKst(x.subAt)) : !x.fillAt || now - x.fillAt > 15e3;
    if (need) { this.fillError = null; await this.fill(code); if (this.fillError && !x.full) throw new Error(this.fillError); }
    return this.barsNow(code);
  }
  barsNow(code) {
    const x = this.codes.get(code);
    if (!x) return [];
    const out = [...x.bars.values()].sort((a, b) => (a.t < b.t ? -1 : 1)), last = out.at(-1), m = Math.min(M.minuteKst(this.now()), CLOSE);
    if (last && this.alive && x.ok && mins(last.t) < m) out.push({ t: hhmm(m), o: last.c, h: last.c, l: last.c, c: last.c, v: 0 });   // 이번 분에 거래가 없었다
    return out;
  }
  view() {
    const up = this.alive && [...this.codes.values()].some((x) => x.ok);   // 붙기만 하고 등록된 종목이 없으면 실시간이 아니다
    return { state: this.state === 'off' ? 'off' : up ? 'live' : 'rest', notice: this.noticeOn, hts: !!this.htsId, error: up ? this.noticeError || null : this.error || null, last: this.lastAt ? M.isoKst(this.lastAt) : null };
  }
}
module.exports = { KisLive, hhmm, mins };

});
__def("market-gate", function (module, exports, require, __dirname) {
'use strict';
// gate-overlay-v1 드라이런(3단계). 매일 장 마감 뒤(15:35~) 또는 다음 날 장 전(~09:00)에
// 전 종목(server/universe.json) 일봉을 조금씩 받아 시장 폭·분배일·바닥 확인으로 시장 게이트를 계산하고,
// 가상 장부 두 개를 굴린다: 게이트(차단이면 현금, 아니면 KODEX 200) / 그냥 KODEX 200 보유. 실제 주문은 하지 않는다.
// 계산식은 server/swing.js(백테스트와 같은 식). 일봉은 네이버 fchart(가벼운 형식).
const S = require('./swing');
const M = require('./market');

const IX = '069500';
const KEEP_C = 200, KEEP_TV = 20, KEEP_IX = 80, BOOT = 280, CHUNK = 120, PARALLEL = 8;
const START_CASH = 10_000_000;

function parseFchart(xml) {
  const out = [];
  for (const m of xml.matchAll(/data="(\d{8})\|(\d+)\|(\d+)\|(\d+)\|(\d+)\|(\d+)"/g)) {
    const [, d, o, h, l, c, v] = m;
    if (+o > 0) out.push({ d, o: +o, h: +h, l: +l, c: +c, v: +v });
  }
  return out;
}
async function fchart(code, count) {
  const r = await fetch(`https://fchart.stock.naver.com/sise.nhn?symbol=${code}&timeframe=day&count=${count}&requestType=0`, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${code} ${r.status}`);
  return parseFchart(await r.text());
}

class MarketGate {
  // universe: [[code, name, mkt, cap]...], state: 저장된 값, save(state), now() 시각(ms), get(code, count) 일봉
  constructor({ universe, state, save, now = Date.now, get = fchart }) {
    Object.assign(this, { universe, save, now, get });
    this.s = state && state.v === 1 ? state : { v: 1, per: {}, ix: [], target: null, day: null, history: [], book: null };
    this.busy = false;
  }

  // 지금 계산할 날(마감이 끝난 마지막 거래일)과 할 수 있는 시간인지
  #window() {
    const t = this.now(), m = M.minuteKst(t), w = M.weekday(M.dayKst(t));
    return !(w >= 1 && w <= 5 && m >= 9 * 60 && m < 15 * 60 + 35);   // 장중에는 하지 않는다
  }

  // 10초마다 불러도 된다. 한 번에 CHUNK 종목만 받는다.
  async tick() {
    if (this.busy || !this.#window()) return;
    this.busy = true;
    try { await this.#tick(); } finally { this.busy = false; }
  }

  async #tick() {
    const s = this.s, today = M.dayKst(this.now()).replace(/-/g, '');
    // 1) 기준일: 069500의 마지막 완성 봉
    if (!s.target || s.checkedAt !== today + (M.minuteKst(this.now()) >= 15 * 60 + 35 ? 'pm' : 'am')) {
      const rows = await this.get(IX, KEEP_IX);
      let fin = rows;
      if (rows.at(-1)?.d === today && M.minuteKst(this.now()) < 15 * 60 + 35) fin = rows.slice(0, -1);
      if (fin.length < 60) throw new Error('069500 일봉이 부족합니다.');
      s.ix = fin.slice(-KEEP_IX);
      s.target = fin.at(-1).d;
      s.checkedAt = today + (M.minuteKst(this.now()) >= 15 * 60 + 35 ? 'pm' : 'am');
    }
    if (s.day === s.target) return;   // 이미 계산함

    // 2) 기준일까지 안 받은 종목을 조금씩
    const todo = this.universe.filter(([code]) => s.per[code]?.d !== s.target && !s.per[code]?.dead?.includes(s.target)).slice(0, CHUNK);
    if (todo.length) {
      const queue = [...todo];
      await Promise.all(Array.from({ length: PARALLEL }, async () => {
        while (queue.length) {
          const [code] = queue.shift();
          try { this.#merge(code, await this.get(code, s.per[code]?.c.length ? 8 : BOOT)); }
          catch (e) { (s.per[code] ||= { c: [], tv: [], d: null, n: 0 }).dead = [s.target]; }
        }
      }));
      this.save(s);
      if (this.universe.some(([code]) => s.per[code]?.d !== s.target && !s.per[code]?.dead?.includes(s.target))) return;
    }

    // 3) 다 받았으면 게이트 계산 + 가상 장부
    this.#compute();
    this.save(s);
  }

  // p.d = 어디까지 확인했는지, p.last = 실제 마지막 봉 날짜(거래정지면 p.d보다 이르다)
  #merge(code, rows) {
    const s = this.s;
    rows = rows.filter((r) => r.d <= s.target);
    let p = s.per[code];
    // 8일치로는 이어 붙일 수 없을 만큼 비었으면 다음 차례에 처음부터 다시 받는다
    if (p && p.last && rows.length && rows[0].d > p.last && p.c.length) { s.per[code] = { c: [], tv: [], d: null, last: null, n: 0 }; return; }
    p = s.per[code] ||= { c: [], tv: [], d: null, last: null, n: 0 };
    delete p.dead;
    for (const r of rows) if (!p.last || r.d > p.last) { p.c.push(r.c); p.tv.push(r.c * r.v); p.n++; p.last = r.d; }
    if (p.c.length > KEEP_C) p.c.splice(0, p.c.length - KEEP_C);
    if (p.tv.length > KEEP_TV) p.tv.splice(0, p.tv.length - KEEP_TV);
    p.d = s.target;
  }

  #compute() {
    const s = this.s, R = S.RULE;
    let n = 0, a50 = 0, a200 = 0, ar = 0;
    for (const [code] of this.universe) {
      const p = s.per[code];
      if (!p || p.last !== s.target || p.n < R.minBars || p.c.length < KEEP_C || p.tv.length < KEEP_TV) continue;
      const c = p.c.at(-1), tv20 = p.tv.reduce((x, y) => x + y, 0) / KEEP_TV;
      if (!(tv20 >= R.minTradeValue && c >= R.minPrice)) continue;
      const ma = (k) => p.c.slice(-k).reduce((x, y) => x + y, 0) / k;
      n++; if (c > ma(50)) a50++; if (c > ma(200)) a200++; if (c > p.c.at(-21)) ar++;
    }
    const br = n ? 100 * (a50 + a200 + ar) / (3 * n) : null;
    const g = S.gate(s.ix, s.ix.length - 1, br);
    const day = s.target, bar = s.ix.at(-1);
    s.history = [...s.history.filter((h) => h.day !== day), { day, breadth: br == null ? null : Math.round(br * 10) / 10, count: n,
      dist: g.dist, below50: g.below50, ftd: g.ftd, weak: g.weak, top: g.top, block: g.block }].slice(-250);

    // 가상 장부: 전날 판단을 오늘 시가에 실행하고 오늘 종가로 평가(백테스트와 같은 순서)
    const b = (s.book ||= { start: day, cash: 0, qty: START_CASH / bar.c, hold: START_CASH / bar.c, want: true, curve: [], switches: 0 });
    if (b.last && b.last !== day) {
      if (!b.want && b.qty > 0) { b.cash += b.qty * S.down(bar.o) * (1 - S.FEE); b.qty = 0; b.switches++; }
      else if (b.want && b.qty === 0) { const px = S.up(bar.o); b.qty = b.cash / (px * (1 + S.FEE)); b.cash = 0; b.switches++; }
    }
    b.last = day;
    b.want = !g.block;
    b.curve = [...b.curve.filter((x) => x[0] !== day), [day, Math.round(b.cash + b.qty * bar.c), Math.round(b.hold * bar.c), g.block ? 1 : 0]].slice(-500);
    s.day = day;
  }

  view() {
    const s = this.s, last = s.history.at(-1) || null, b = s.book;
    const pending = this.universe.filter(([code]) => s.per[code]?.d !== s.target && !s.per[code]?.dead?.includes(s.target)).length;
    return {
      day: s.day, target: s.target, progress: { done: this.universe.length - pending, total: this.universe.length },
      gate: last, history: s.history.slice(-60),
      book: b && { start: b.start, startCash: START_CASH, holding: b.qty > 0 ? IX : 'cash', next: b.want ? IX : 'cash', switches: b.switches, curve: b.curve },
    };
  }
}

module.exports = { MarketGate, parseFchart };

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

// 정규장이 09:00보다 늦게 열리는 날과 늦춰지는 분. 마감은 15:30 그대로인 날만 넣는다(수능일처럼 마감도 바뀌는 날은 따로 다뤄야 한다)
// 2027-01-04: 한국거래소 2026-12-17 발표, 개장식으로 10:00 개장·15:30 마감. 새해 첫 거래일은 해마다 발표를 보고 넣는다
const LATE = { '2027-01-04': 60 };
const lateOf = (day) => LATE[day] || 0;
const lateSoon = (day) => Object.keys(LATE).sort().find((d) => d >= day && d <= addDays(day, 7)) || null;   // 일주일 안에 있으면 미리 알려 준다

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

module.exports = { isoKst, dayKst, minuteKst, addDays, weekday, mondayOf, lateOf, lateSoon, parseBars, fetchAll };

});
__def("night-model.json", function (module) { module.exports = {"id":"night-v1","u":200,"to":"2026-12-21","trees":[[16,0.720812201,[10,0.470588237,[8,0.13131313,[16,0.181818187,-0.00015666,[34,0.016071476,-0.000072423,-0.00010934]],[15,0.127551019,[17,0.18877551,0.000023817,-0.000012087],[16,0.428571433,-0.000069719,-0.000029327]]],[1,0.934210539,[16,0.368686855,[17,0.630136967,-0.0000072289,-0.000044593],[8,0.727272749,0.0000053132,0.00005613]],[21,0.74242425,0.000038983,0.00015307]]],[1,0.812182724,[9,0.512953341,[24,0.592964828,[8,0.264900655,-0.000033325,0.00002174],[16,0.936305761,0.000029533,0.000096251]],[16,0.874172211,[17,0.720812201,0.000060148,0.0000031162],[2,0.784615397,0.000085317,0.00013421]]],[10,0.682432413,[8,0.264900655,0.0000213,[24,0.683098614,0.000067695,0.00012123]],[12,0.714285731,0.000090787,[36,3,0.00014559,0.00023338]]]]],[11,0.461928934,[15,0.563451767,[17,0.461928934,[9,0.195945948,[11,0.0606060624,-0.000077373,-0.000016809],[9,0.817258894,0.000006635,0.000051243]],[27,0.628140688,[4,0.185929641,-0.000023143,-0.000057976],[17,0.720812201,0.000017699,-0.000028197]]],[27,0.782828271,[11,0.160804018,[24,0.279187828,-0.00013241,-0.000085557],[15,0.842639565,-0.000046087,-0.000086594]],[8,0.569230795,[35,0.460000008,-0.000027291,-0.000072595],[24,0.463541657,-0.000027133,0.000037677]]]],[27,0.782828271,[17,0.781725883,[27,0.477157354,[35,0.58227849,-0.0000016927,0.000027502],[15,0.781725883,0.000049809,-0.000011896]],[35,0.460000008,[32,0.619289339,-0.000023428,-0.000072919],[11,0.740259767,-0.000032517,0.000018688]]],[22,0.938775539,[11,0.934343457,[15,0.310344815,0.00011643,0.000041236],[35,0.460000008,0.00010864,0.00014228]],[32,0.588832498,0.00019604,[9,0.847715735,0.00009677,0.00014785]]]]],[16,0.720812201,[11,0.431472093,[10,0.228187919,[15,0.248730958,[3,0.221105531,-0.000077589,-0.000016718],[2,0.847715735,-0.000092649,-0.000039322]],[16,0.273333341,[15,0.463087261,-0.000025683,-0.000084797],[2,0.527397275,-0.000036805,-0.0000060334]]],[12,0.844594598,[16,0.428571433,[15,0.187817261,0.000012694,-0.000031083],[11,0.679487169,-0.0000056577,0.000027785]],[11,0.773869336,[16,0.207253888,-0.000038648,0.000037167],[30,0.616161644,0.000046714,0.00012919]]]],[11,0.340000004,[16,0.905405402,[12,0.744897962,[15,0.248730958,0.0000025077,-0.000037249],[23,0.557788968,0.00003141,-0.0000032993]],[30,0.815068483,[2,0.527397275,-0.0000033277,0.000053762],0.000083512]],[2,0.651041687,[16,0.936305761,[30,0.24242425,0.000010478,0.000049316],[36,3,0.00010827,0.000052597]],[16,0.936305761,[12,0.809210539,0.000063862,0.00012925],[11,0.708542705,0.00012161,0.00018565]]]]],[11,0.586206913,[11,0.216560513,[15,0.622448981,[8,0.162436545,[1,0.314720809,-0.000090205,-0.00002778],[15,0.127551019,0.0000141,-0.000031362]],[33,0.0064696474,[12,0.908629417,-0.000069596,0.0000030166],[8,0.264900655,-0.00015025,-0.000075928]]],[15,0.532663345,[12,0.523489952,[15,0.187817261,0.000019656,-0.000020685],[18,0.612500012,0.000013803,0.00009098]],[1,0.842639565,[15,0.90322578,-0.000032948,-0.000080879],[8,0.787878811,-0.0000038291,0.000064869]]]],[1,0.776649773,[12,0.0603015088,[21,0.872448981,[33,0.00161554618,-0.000036196,0.0000241],-0.000079454],[15,0.463087261,[12,0.405405402,0.000018461,0.00007417],[12,0.493150681,-0.000036329,0.000015151]]],[12,0.939393938,[15,0.75252527,[12,0.744897962,0.000055031,0.00013776],[24,0.403061211,-0.00002144,0.000052716]],[6,0.769633532,0.000096736,0.00018142]]]],[16,0.748743713,[11,0.523316085,[16,0.273333341,[12,0.432160795,[11,0.0964467004,-0.000080063,-0.000036686],[1,0.344370872,-0.00012231,-0.000079946]],[11,0.0964467004,[31,0.189473689,-0.000096839,-0.000050659],[1,0.721088409,-0.000026523,0.0000050054]]],[0,0.937931061,[16,0.428571433,[14,0.680203021,-0.000012332,-0.000042901],[1,0.594736814,-0.0000028337,0.000051647]],[19,0.775510192,0.000053932,0.00015062]]],[0,0.720812201,[11,0.523316085,[19,0.84353739,[11,0.0964467004,-0.000051974,0.0000082878],0.00004546],[16,0.969849229,[0,0.185430467,0.000003292,0.000053377],0.00012267]],[36,4,[11,0.679487169,[16,0.905405402,0.000032659,0.000093285],[20,0.876712322,0.00013156,0.000063008]],[0,0.878172576,0.000094734,0.0001942]]]],[9,0.698492467,[19,0.680203021,[9,0.195945948,[34,0.0423599929,[15,0.463087261,-0.000025606,-0.000064514],-0.00012086],[17,0.720812201,[19,0.366492152,-0.000016046,0.00001327],[19,0.248730958,-0.000071873,-0.000037937]]],[12,0.714285731,[36,4,[34,-0.0434697755,0.00009829,-0.0000016027],[28,0.383838385,-0.000094391,-0.000026215]],[21,0.772020698,[15,0.722222209,0.000060736,-0.000029464],[6,0.868020296,0.000066103,0.0001266]]]],[12,0.744897962,[17,0.565517247,[8,0.65989846,[17,0.371859282,0.00002875,-0.000003111],[19,0.18274112,0.000014997,0.000062674]],[33,-0.0120056281,-0.000080879,[17,0.969543159,0.0000095511,-0.000058565]]],[36,4,[8,0.65989846,[6,0.561290324,-0.000011644,0.000049491],[21,0.839195967,0.000073527,0.00015352]],0.00015619]]],[16,0.720812201,[9,0.350993365,[16,0.304568529,[9,0.0645161271,-0.00011468,[34,0.0345157124,-0.000053617,-0.00010532]],[21,0.872448981,[9,0.162436545,-0.00005811,-0.000020628],[15,0.563451767,-0.000019138,0.000057774]]],[0,0.937931061,[16,0.401273876,[15,0.187817261,0.000016613,-0.000034002],[2,0.527397275,-0.0000064795,0.00002336]],[24,0.774193525,[6,0.703448296,-0.0000075559,0.000063075],0.00014914]]],[0,0.812903225,[16,0.874172211,[9,0.228187919,[24,0.683098614,-0.000032042,0.000021925],[8,0.695431471,0.000014678,0.00004801]],[0,0.43877551,[24,0.49494949,0.0000010268,0.000059523],[15,0.187817261,0.00011883,0.000062198]]],[24,0.864321589,[9,0.666666687,[35,0.397350997,0.000088439,0.000037233],[5,0.559210539,0.000076848,0.00012069]],0.00016881]]],[11,0.619289339,[15,0.90322578,[10,0.28930819,[1,0.656565666,[15,0.401015222,-0.000023336,-0.000063549],[21,0.772020698,-0.000018581,0.000052902]],[17,0.720812201,[2,0.816753924,0.0000049411,0.000054617],[12,0.523489952,-0.000046389,-0.0000047645]]],[12,0.844594598,[11,0.160804018,-0.00012578,[6,0.561290324,-0.000072588,-0.0001021]],[22,0.808917224,[24,0.49494949,-0.000081867,-0.000039777],-7.2883e-7]]],[1,0.656565666,[17,0.525252521,[12,0.0603015088,-0.00001681,[10,0.903553307,0.000020018,0.000060194]],[36,3,[19,0.305699468,-0.000044549,0.000015741],[1,0.187096775,-0.000063826,-0.000010616]]],[12,0.939393938,[19,0.428571433,[22,0.808917224,0.0000048248,0.000062465],[17,0.751269042,0.000092882,0.000043613]],[24,0.774193525,0.000077345,0.00018648]]]],[0,0.843434334,[15,0.622448981,[9,0.350993365,[0,0.344827592,[15,0.127551019,-0.0000090426,-0.000046262],[15,0.373417735,0.00002318,-0.000020204]],[0,0.65989846,[15,0.158227846,0.00003684,-0.0000025646],[18,0.49494949,0.000032557,0.000080032]]],[0,0.690355301,[9,0.228187919,[36,4,-0.000068583,-0.00012805],[12,0.493150681,-0.00006633,-0.000037837]],[15,0.871621609,[9,0.634482741,-0.0000049808,0.00002754],[15,0.934010148,-0.000030322,-0.000067731]]]],[36,4,[30,0.93589741,[15,0.871621609,[36,2,0.000067531,0.000030138],[37,0,-0.000027592,0.000037513]],[9,0.847715735,[8,0.65989846,0.000021575,0.000079634],0.00013207]],[9,0.785714269,[22,0.778894484,0.000036382,0.00010397],0.00017059]]],[11,0.647435904,[11,0.0964467004,[9,0.126903549,[33,-0.00206812192,-0.000040778,[11,0.0304568522,-0.00014085,-0.000087298]],[19,0.305699468,[14,0.680203021,-0.000040178,-0.000085133],[4,0.813333333,-0.000020469,-0.000059194]]],[9,0.385786802,[19,0.84353739,[34,0.0423599929,-0.000028713,-0.000073948],[21,0.808080792,-0.000012255,0.000066978]],[0,0.843434334,[10,0.28930819,-0.000020539,-0.0000017132],[34,0.0234590657,0.000022088,0.000070419]]]],[0,0.720812201,[27,0.540404022,[33,-0.00576421525,[12,0.523489952,-0.00003205,0.000030778],[10,0.441379309,-0.000016025,0.000018468]],[14,0.74666667,[19,0.738853514,0.000026938,0.000081905],[9,0.817258894,0.000020675,-0.000033493]]],[0,0.967741907,[31,0.435374141,[19,0.428571433,-0.000013816,0.000041323],[21,0.714285731,0.000056847,0.00011995]],[6,0.836734712,0.000068322,0.00020938]]]],[16,0.591836751,[11,0.397959173,[8,0.230263159,[15,0.781725883,[31,0.189473689,-0.000086747,-0.000049879],[24,0.279187828,-0.00013414,-0.000078264]],[15,0.217616573,[33,0.00324085774,0.000019674,-0.000031939],[34,-0.0434697755,-0.00010096,-0.000042844]]],[9,0.634482741,[16,0.336683422,[9,0.350993365,-0.000049431,-0.000020808],[24,0.832487285,-0.000013071,0.000038212]],[33,-0.00709997024,[21,0.238578677,-0.000066787,-0.0000086696],[11,0.870466292,0.0000064772,0.000043786]]]],[16,0.936305761,[8,0.264900655,[24,0.525252521,[9,0.228187919,-0.000053335,-0.0000085905],[34,-0.0234674979,0.000080933,-0.0000017352]],[27,0.65989846,[9,0.126903549,-0.000023775,0.000026152],[11,0.556122422,0.000031435,0.000079258]]],[27,0.717171729,[10,0.622448981,[28,0.416243643,0.000056028,0.0000057673],0.000086511],[11,0.431472093,0.000063014,[32,0.588832498,0.00017058,0.00011393]]]]],[16,0.64974618,[11,0.619289339,[17,0.781725883,[11,0.188311681,[35,0.345360816,-0.000023704,-0.000063988],[15,0.248730958,0.0000050159,-0.000024559]],[16,0.0867346972,-0.00012025,[24,0.309644669,-0.000089737,-0.00004441]]],[0,0.909090936,[16,0.368686855,[18,0.874371886,-0.0000047127,-0.000063774],[0,0.65989846,0.0000083035,0.000038779]],[19,0.680203021,0.000035058,0.00012166]]],[0,0.812903225,[11,0.431472093,[17,0.692307711,[8,0.474747479,-0.0000038407,0.000032332],[24,0.370558381,-0.000066738,-0.0000036379]],[16,0.969849229,[17,0.781725883,0.000040865,-3.8685e-7],0.00010686]],[24,0.802030444,[36,4,[16,0.936305761,0.000030497,0.000075319],0.00012278],[35,0.397350997,0.00016979,0.000095519]]]],[16,0.748743713,[10,0.346666664,[16,0.401273876,[8,0.162436545,[10,0.101351351,-0.0001204,-0.000068355],[17,0.565517247,-0.000030762,-0.000066333]],[1,0.691780806,[15,0.127551019,0.000016605,-0.000041016],[21,0.685279191,-0.0000032567,0.000043857]]],[1,0.812182724,[17,0.720812201,[9,0.605263174,-0.00001228,0.000014836],[18,0.874371886,-0.000026674,-0.000080044]],[21,0.74242425,[36,4,-0.000001087,0.000066409],[12,0.588832498,-0.0000085416,0.0001172]]]],[10,0.778523505,[24,0.774193525,[1,0.411167502,[17,0.316326529,0.000021487,-0.000021804],[6,0.121212125,0.000069807,0.000028336]],[12,0.844594598,[15,0.310344815,0.000074132,0.000030586],0.0001142]],[12,0.744897962,[29,0.837563455,[16,0.841059625,0.000035591,0.000099533],[27,0.717171729,-0.000016183,0.000050501]],[10,0.903553307,0.000063732,0.00016662]]]],[16,0.841059625,[11,0.28061223,[9,0.195945948,[11,0.0304568522,-0.00011343,[15,0.310344815,-0.000021048,-0.000066017]],[16,0.368686855,[17,0.565517247,-0.000027884,-0.000075505],[8,0.569230795,-0.000024877,0.000015003]]],[16,0.368686855,[27,0.934010148,[15,0.0608108118,0.000033865,-0.000026586],0.000053842],[27,0.6875,[8,0.352564096,-0.000014332,0.000012728],[12,0.744897962,0.000017604,0.000056934]]]],[12,0.744897962,[8,0.264900655,[33,-0.00263432064,0.000038755,[25,0.347150266,0.00002154,-0.000037775]],[18,0.940397322,[11,0.740259767,0.000040263,0.000095294],-0.000014712]],[11,0.492385775,[33,0.00324085774,0.000066275,0.000011078],[16,0.969849229,[10,0.778523505,0.000069002,0.00011537],0.00015416]]]],[16,0.748743713,[8,0.296482414,[16,0.181818187,[8,0.162436545,[22,0.622516572,-0.00011816,-0.000064795],[31,0.404040396,-0.000070971,-0.000030844]],[15,0.0932642519,0.000013239,[1,0.691780806,-0.000043418,-0.0000097588]]],[16,0.336683422,[34,-0.0607080199,-0.00011551,[20,0.939393938,-0.000022657,0.000051813]],[0,0.909090936,[15,0.127551019,0.000042657,-0.0000023498],[31,0.688775539,0.000034646,0.000077864]]]],[0,0.812903225,[14,0.973509908,[8,0.13131313,[21,0.74242425,-0.000025449,0.000026583],[1,0.411167502,0.00002017,0.000048848]],-0.000046856],[36,4,[16,0.905405402,[13,0.568527937,0.000069996,0.000029365],[32,0.778894484,0.00010685,0.000047366]],0.00013304]]],[16,0.621212125,[11,0.619289339,[34,-0.0607080199,-0.00010735,[9,0.162436545,[11,0.0606060624,-0.00010052,-0.000047998],[17,0.876712322,-0.000016077,-0.000067232]]],[1,0.656565666,[21,0.904522598,[17,0.492385775,0.000011911,-0.000017395],[2,0.219387755,-0.000094314,-0.0000043309]],[21,0.74242425,[36,4,0.0000014773,0.000055139],[0,0.909090936,0.000037718,0.00012596]]]],[0,0.720812201,[11,0.340000004,[17,0.565517247,[8,0.162436545,-0.000023512,0.00001525],[24,0.279187828,-0.000064461,-0.000020835]],[16,0.936305761,[8,0.230263159,-0.0000067773,0.000026261],[22,0.715736032,0.000047228,0.0001037]]],[11,0.900662243,[24,0.683098614,[36,4,0.000021099,0.000074452],[0,0.909090936,0.000058676,0.00011158]],[31,0.593908608,0.000068444,0.00014601]]]],[16,0.874172211,[9,0.785714269,[16,0.368686855,[9,0.28859061,[8,0.100000001,-0.000099703,-0.000045882],[15,0.401015222,-0.0000026455,-0.000033244]],[24,0.652849734,[9,0.162436545,-0.000045153,-0.000004026],[0,0.537688434,2.0698e-7,0.000034775]]],[0,0.937931061,[18,0.910344839,[16,0.336683422,0.0000018818,0.000032567],-0.000052509],[33,0.00104125461,0.000038671,0.00012108]]],[22,0.938775539,[24,0.49494949,[8,0.598984778,[1,0.287671238,-0.000022371,0.000018564],0.000052181],[33,-0.0120056281,0.00012563,[1,0.152631581,0.0000048263,0.000062662]]],[36,3,0.00006961,0.00014312]]],[16,0.748743713,[11,0.310344815,[15,0.622448981,[34,0.0298723411,[17,0.565517247,-0.0000073282,-0.000041472],[29,0.341935486,-0.000033039,-0.000082028]],[2,0.55276382,[24,0.652849734,-0.000084806,-0.000031234],[35,0.478260875,-0.000018745,-0.000058825]]],[12,0.939393938,[16,0.336683422,[17,0.937931061,-0.000012599,-0.000074173],[24,0.558375657,-0.0000035741,0.000018426]],[11,0.647435904,0.0000069568,0.000078271]]],[12,0.680555582,[17,0.907284796,[8,0.727272749,[36,4,0.000024797,-0.000027237],[17,0.343434334,0.00007859,0.000043682]],[35,0.460000008,-0.000077676,3.1281e-8]],[24,0.802030444,[22,0.808917224,[16,0.874172211,0.0000039896,0.000039385],[36,3,0.000035711,0.000097082]],[12,0.908629417,0.000082859,0.00013812]]]],[16,0.841059625,[10,0.503448248,[17,0.781725883,[16,0.456852794,[15,0.336683422,-0.0000055502,-0.000040814],[8,0.474747479,-0.000013244,0.000013303]],[31,0.158940405,[6,0.527918756,-0.00010096,-0.000050831],[0,0.812903225,-0.00005013,7.4742e-8]]],[0,0.909090936,[17,0.937931061,[16,0.456852794,-0.0000044664,0.00002197],[28,0.446700513,-5.2212e-8,-0.00006582]],[19,0.84353739,[16,0.525510192,0.000028475,0.000078389],0.00011207]]],[16,0.969849229,[0,0.65989846,[14,0.712121189,[19,0.811224461,0.000023029,0.000060408],[17,0.751269042,0.0000091625,-0.000039861]],[10,0.622448981,[24,0.683098614,0.000012873,0.000080746],[19,0.84353739,0.000095392,0.000046877]]],[30,0.908629417,[17,0.692307711,0.000082187,0.000024812],0.00012801]]],[10,0.563451767,[8,0.296482414,[10,0.0264900662,-0.000079145,[24,0.309644669,[9,0.0913705602,-0.000073414,-0.000034632],[34,-0.0350371189,0.000037339,-0.000023784]]],[24,0.932432413,[22,0.839195967,[9,0.350993365,-0.000027654,-0.0000036909],[8,0.65989846,-0.000001257,0.000034621]],[2,0.527397275,0.000013331,0.000077302]]],[2,0.246153846,[36,4,[9,0.727848113,[25,0.318749994,0.000026479,-0.000010388],[24,0.718592942,-5.9206e-7,-0.000033077]],[14,0.284263968,-0.000066649,-0.00001457]],[33,-0.0276746545,0.00009198,[18,0.49494949,[14,0.152317882,0.000033569,0.0000023587],[4,0.937931061,0.000041168,-0.0000020222]]]]],[16,0.780645132,[11,0.340000004,[17,0.565517247,[33,0.00324085774,[9,0.727848113,-0.0000076019,0.000033527],[15,0.279187828,-0.0000065926,-0.000051702]],[17,0.876712322,[1,0.776649773,-0.000054185,-0.0000025732],[8,0.296482414,-0.0001019,-0.000067219]]],[17,0.781725883,[1,0.90476191,[9,0.419191927,-0.0000091882,0.000011685],[21,0.493750006,0.000010203,0.00008579]],[12,0.493150681,[14,0.680203021,-0.000023082,-0.000068477],[11,0.900662243,-0.000019572,0.00004526]]]],[0,0.720812201,[24,0.896774173,[9,0.126903549,[17,0.431472093,9.5715e-7,-0.000047049],[8,0.162436545,-0.0000055399,0.000027918]],[4,0.497487426,0.000087295,0.000019359]],[17,0.847715735,[24,0.558375657,[22,0.904522598,0.000021806,0.00006862],[1,0.934210539,0.000074772,0.00013286]],0.000013562]]],[16,0.591836751,[10,0.318181813,[8,0.162436545,[2,0.185929641,-0.00010956,[34,0.016071476,-0.000032782,-0.000088535]],[17,0.781725883,[34,0.0234590657,-0.000021118,-0.000049719],[2,0.717171729,-0.000073832,-0.000029664]]],[17,0.781725883,[10,0.873096466,[15,0.127551019,0.000022073,-0.0000088855],[0,0.812903225,0.000021331,0.000082641]],[28,0.187817261,0.000015455,[0,0.878172576,-0.000045945,0.000020823]]]],[27,0.65989846,[34,-0.0607080199,0.000069833,[17,0.692307711,[8,0.162436545,-0.000012079,0.000021586],[11,0.586206913,-0.000033309,0.0000028859]]],[11,0.679487169,[17,0.907284796,[8,0.824120581,0.000022078,0.000067525],-0.000039875],[16,0.936305761,[17,0.876712322,0.000074189,0.000023201],[24,0.718592942,0.00010264,0.00013876]]]]],[16,0.525510192,[11,0.647435904,[9,0.228187919,[10,0.062827222,[16,0.273333341,-0.00011165,-0.000051843],[12,0.493150681,-0.000026782,-0.000053658]],[24,0.932432413,[35,0.108843535,-0.000062183,-0.000020211],0.000027824]],[0,0.937931061,[29,0.872611463,[33,-0.0149582196,-0.00004109,0.0000072386],[12,0.588832498,-0.000070074,0.00001757]],0.000083982]],[27,0.6875,[11,0.247474745,[16,0.841059625,[11,0.0304568522,-0.000075558,-0.000020016],[24,0.341708541,-0.000023958,0.00003077]],[1,0.344370872,[28,0.75,0.0000086184,-0.000027355],[10,0.592964828,0.0000096112,0.000042832]]],[11,0.619289339,[11,0.0606060624,-0.000024487,[22,0.839195967,0.000011626,0.000049751]],[3,0.972413778,[10,0.812182724,0.000051347,0.000099395],0.000013553]]]],[16,0.6875,[11,0.523316085,[15,0.401015222,[29,0.0558375642,-0.000054632,[15,0.0932642519,0.000025645,-0.0000080175]],[0,0.65989846,[15,0.75252527,-0.000036758,-0.000070178],[16,0.207253888,-0.000049102,-0.000008913]]],[0,0.967741907,[1,0.656565666,[29,0.937931061,-0.0000061198,-0.000066171],[16,0.368686855,6.7037e-7,0.000037043]],0.000096829]],[22,0.938775539,[11,0.0606060624,[23,0.409090906,-4.3532e-7,-0.00006006],[1,0.411167502,[24,0.558375657,-0.000006384,0.000019537],[14,0.187817261,0.000067013,0.000027882]]],[12,0.493150681,0.000021455,[10,0.778523505,[29,0.710659921,0.00009656,0.000032506],0.00013915]]]],[16,0.720812201,[10,0.258883238,[1,0.691780806,[10,0.0264900662,-0.000082967,[16,0.621212125,-0.000039722,-0.0000062854]],[21,0.74242425,[16,0.428571433,-0.000035514,-0.0000048994],0.000030591]],[9,0.785714269,[16,0.181818187,[28,0.75,-0.000021032,-0.000051609],[34,-0.0607080199,-0.000050216,7.3942e-7]],[12,0.939393938,[18,0.844594598,0.000016046,-0.000032674],0.000070773]]],[34,-0.0607080199,0.00011412,[16,0.969849229,[12,0.556291401,[9,0.126903549,-0.000038917,0.000010053],[10,0.778523505,0.000018976,0.000052485]],[10,0.592964828,0.000033659,[33,0.00104125461,0.000065112,0.000097628]]]]],[11,0.586206913,[17,0.847715735,[9,0.419191927,[15,0.842639565,[34,0.0345157124,-0.0000093632,-0.000045202],[8,0.264900655,-0.000068608,-0.000032881]],[8,0.65989846,[15,0.934010148,-0.0000015078,-0.000044871],[36,3,0.0000066669,0.000043469]]],[36,3,[5,0.443877548,[21,0.590909064,-0.000031888,0.000027787],[34,0.0140860379,-0.000029289,-0.000070323]],[3,0.788079441,[31,0.316901416,-0.000098263,-0.000058062],-0.00001943]]],[0,0.878172576,[1,0.287671238,[36,4,[30,0.878172576,0.000003003,0.000047211],[18,0.524999976,-0.000014795,-0.000087388]],[15,0.622448981,[20,0.435064942,0.000014497,0.00003709],[0,0.690355301,-0.000019468,0.000015402]]],[6,0.903553307,[30,0.93589741,[15,0.842639565,0.000057777,-0.0000025675],0.000086605],[3,0.910828054,0.000062948,0.00015112]]]],[10,0.563451767,[10,0.062827222,[2,0.681818187,[36,4,[21,0.839195967,-0.000048431,-0.0000078434],-0.000090895],[28,0.602040827,0.000018638,-0.000030412]],[21,0.714285731,[17,0.751269042,[22,0.873737395,-0.000011172,0.000021101],[31,0.126666665,-0.000067581,-0.000030893]],[1,0.842639565,[36,3,0.000024772,-0.00002555],[5,0.621212125,0.000074105,0.000033855]]]],[1,0.375634521,[17,0.692307711,[36,4,[6,0.0918367356,-0.000023569,0.000013338],[21,0.530201316,0.0000077406,-0.00003759]],[36,3,[36,2,-0.000027182,0.000011149],[21,0.714285731,-0.000023262,-0.000075537]]],[10,0.903553307,[17,0.907284796,[20,0.563291132,0.0000081939,0.00003873],[3,0.690322578,0.0000076634,-0.000042069]],[33,0.0064696474,[17,0.812182724,0.000053953,-0.00001707],[22,0.622516572,0.0000607,0.00014211]]]]],[16,0.874172211,[10,0.503448248,[17,0.751269042,[16,0.181818187,[8,0.230263159,-0.000075013,-0.000022048],[33,-0.0276746545,-0.000056361,-0.0000039757]],[17,0.969543159,[16,0.304568529,-0.000053495,-0.000022075],-0.000086749]],[1,0.375634521,[17,0.781725883,[33,-0.0149582196,-0.00004346,3.7426e-7],[28,0.75,-0.000021366,-0.000075222]],[10,0.873096466,[16,0.368686855,-0.0000059416,0.000017472],[33,0.00576347345,0.000024698,0.000079568]]]],[16,0.969849229,[28,0.904522598,[1,0.445026189,[6,0.304635763,-0.000010807,0.000039498],[19,0.84353739,0.000049397,0.000097234]],[17,0.692307711,0.000022217,-0.000026197]],[17,0.812182724,[2,0.717171729,0.00006513,0.00012817],0.000023789]]],[16,0.720812201,[11,0.188311681,[9,0.162436545,[10,0.0264900662,-0.000099161,[15,0.5,-0.000019363,-0.000065631]],[33,0.00750454422,[34,-0.00606815191,0.0000038035,-0.000026136],[6,0.246231154,-0.000021258,-0.000069969]]],[17,0.781725883,[9,0.847715735,[16,0.207253888,-0.000016052,0.0000022622],[32,0.125,-0.0000054935,0.000034166]],[11,0.773869336,[16,0.336683422,-0.000056116,-0.000017417],[12,0.493150681,-0.000021799,0.000027317]]]],[34,-0.0607080199,0.00012473,[16,0.936305761,[10,0.28930819,[24,0.802030444,-0.000018104,0.000042911],[17,0.876712322,0.000024514,-0.000017555]],[11,0.523316085,[5,0.776649773,0.000038154,-0.000013254],[12,0.744897962,0.000047709,0.000098903]]]]],[16,0.6875,[11,0.188311681,[35,0.58227849,[17,0.565517247,[10,0.062827222,-0.00004455,-0.0000029239],[24,0.652849734,-0.000051173,-0.000020288]],[24,0.525252521,[29,0.463576168,-0.00005355,-0.000091926],-0.000020273]],[17,0.492385775,[11,0.647435904,[35,0.155000001,-0.000030591,0.000001706],[35,0.256281406,-0.000012461,0.000026263]],[11,0.802547753,[16,0.304568529,-0.000036629,-0.0000095972],[35,0.460000008,-0.000014087,0.000027761]]]],[11,0.247474745,[29,0.651612878,[24,0.49494949,[35,0.58227849,-0.0000037425,-0.000038641],[16,0.874172211,0.0000056407,0.00007012]],[35,0.397350997,-0.0000013104,-0.000055232]],[16,0.936305761,[17,0.751269042,[10,0.873096466,0.000018883,0.000069658],[4,0.937931061,0.0000052312,-0.000050942]],[30,0.303030312,0.000013294,[35,0.397350997,0.0000865,0.000049627]]]]],[11,0.647435904,[8,0.381909549,[24,0.341708541,[14,0.839999974,[34,-0.0350371189,-0.00006908,-0.000021188],[11,0.13131313,-0.000085844,-0.000047526]],[34,-0.0434697755,0.000065352,[1,0.628140688,-0.000021058,0.000002111]]],[22,0.808917224,[31,0.435374141,[28,0.777777791,-0.000010465,-0.000041168],[21,0.772020698,0.0000020042,0.000023761]],[36,4,[34,0.0234590657,0.0000016334,0.000048783],0.000056196]]],[12,0.714285731,[12,0.0603015088,[21,0.904522598,[35,0.478260875,-0.000042915,0.000025548],-0.000079703],[35,0.460000008,[10,0.318181813,-0.000043509,0.0000047694],[29,0.710659921,0.000032208,0.0000021483]]],[19,0.939698517,[24,0.832487285,[22,0.715736032,-0.0000044736,0.000042393],[4,0.623115599,0.00009369,0.000047037]],0.00012755]]],[10,0.470588237,[24,0.932432413,[31,0.126666665,[21,0.808080792,[34,0.0234590657,-0.000041855,-0.0000814],-9.9567e-8],[8,0.65989846,[17,0.283870965,-0.0000010414,-0.000026173],[22,0.684931517,-0.0000065609,0.000029883]]],[20,0.662162185,-0.0000042618,0.00007651]],[0,0.909090936,[17,0.720812201,[2,0.527397275,[21,0.904522598,0.000007698,-0.000029694],[10,0.903553307,0.000018969,0.000056232]],[29,0.968354404,[24,0.341708541,-0.000030405,0.0000019366],-0.000067989]],[24,0.864321589,[34,-0.0108329896,-0.000018357,[22,0.873737395,0.000006074,0.000069512]],0.000090463]]],[16,0.591836751,[1,0.965517223,[15,0.248730958,[21,0.904522598,[15,0.0608108118,0.000029798,0.0000060424],-0.000036019],[11,0.773869336,[34,-0.0607080199,-0.00010538,-0.000022107],[33,-0.00263432064,-0.000022648,0.000023348]]],0.000060793],[0,0.720812201,[16,0.969849229,[17,0.316326529,[14,0.807106614,0.000028113,-0.0000093215],[17,0.969543159,-0.000006377,-0.000063429]],0.000060293],[10,0.812182724,[33,-0.0149582196,0.00006036,[13,0.939597309,0.000022253,-0.000018636]],[31,0.557692289,0.000030057,[17,0.751269042,0.00010904,0.000047248]]]]],[16,0.841059625,[15,0.0932642519,[8,0.13131313,-0.000010554,[32,0.874172211,[17,0.25252524,0.000031845,-3.5091e-7],0.000063737]],[1,0.721088409,[11,0.0964467004,[33,0.00324085774,-0.000025732,-0.000067228],[16,0.153333336,-0.000028831,-0.0000069214]],[24,0.967741907,[24,0.150684938,-0.000036122,0.000010485],0.00010814]]],[33,-0.01974288,0.000093921,[8,0.13131313,[12,0.744897962,[34,0.0000846498078,-0.000053633,-0.000013472],0.000024758],[33,0.00750454422,[14,0.941558421,0.000030525,-0.000017581],[37,0,0.000076702,0.000011504]]]]],[16,0.525510192,[17,0.937931061,[8,0.381909549,[15,0.968586385,[22,0.808917224,-0.000026141,0.0000098278],-0.00007136],[19,0.248730958,[15,0.532663345,0.0000017814,-0.000035023],[17,0.22292994,0.000032592,0.0000012139]]],[4,0.497487426,-0.000020946,[19,0.680203021,-0.000057732,-0.000091984]]],[17,0.969543159,[27,0.281407028,[12,0.0927152336,[10,0.622448981,-0.000014462,-0.000054212],[19,0.775510192,-0.0000080351,0.000027263]],[10,0.812182724,[25,0.131944448,0.000048558,0.000011356],[12,0.714285731,0.000031678,0.000065945]]],[20,0.843434334,-0.000015739,-0.000082348]]],[16,0.525510192,[11,0.0606060624,[35,0.345360816,-0.000010213,[16,0.207253888,-0.000090318,-0.000044703]],[15,0.401015222,[21,0.839195967,[2,0.55276382,0.0000018647,0.000026775],[36,3,-0.0000068155,-0.000080996]],[11,0.773869336,[16,0.0867346972,-0.000049018,-0.000019121],[2,0.246153846,-0.000040955,0.000019679]]]],[11,0.647435904,[11,0.0304568522,[31,0.283783793,-0.000067007,-0.000016188],[15,0.127551019,[2,0.382653058,0.000015992,0.000047544],[16,0.874172211,-0.000004486,0.00002005]]],[2,0.28061223,[30,0.212121218,[35,0.460000008,-0.000061374,0.0000084837],[30,0.751269042,0.000009113,0.000049292]],[22,0.938775539,[33,0.0064696474,0.00002402,0.000055434],0.000075801]]]],[11,0.310344815,[33,0.00161554618,[17,0.751269042,[6,0.214285716,[34,-0.0234674979,-0.000061971,0.0000015814],[33,-0.0149582196,0.000050822,0.0000050381]],[2,0.681818187,[33,-0.00850567687,-0.000060656,-0.000028464],-0.000003436]],[8,0.296482414,[14,0.807106614,[17,0.595959604,-0.00002669,-0.000067403],-0.000090355],[6,0.246231154,[24,0.279187828,-0.000021311,0.000030212],[11,0.0964467004,-0.000059913,-0.00001704]]]],[0,0.909090936,[17,0.937931061,[27,0.445026189,[36,4,0.0000052403,-0.000030694],[21,0.464968145,-7.6156e-7,0.000028452]],[32,0.812182724,[18,0.777777791,-0.000040069,0.0000020762],-0.000070776]],[36,4,[36,2,[33,0.00501149753,0.000024268,0.000075039],[17,0.371859282,0.000019883,-0.000025624]],0.00011584]]],[0,0.937931061,[9,0.228187919,[24,0.558375657,[34,0.0423599929,[34,-0.0350371189,-0.000069197,-0.000022434],-0.000093358],[34,-0.0350371189,0.00006445,[36,3,0.000009047,-0.000031193]]],[17,0.720812201,[15,0.127551019,[1,0.344370872,0.000012107,0.000038715],[19,0.366492152,-0.0000066603,0.000010886]],[14,0.973509908,[14,0.0913705602,0.00002651,-0.000015544],-0.000092337]]],[36,4,[24,0.864321589,[9,0.878172576,[33,0.00750454422,1.0238e-7,-0.000060939],0.00003329],0.000082427],0.0001115]],[8,0.569230795,[24,0.434343427,[15,0.588832498,[10,0.062827222,-0.000046237,[34,0.0298723411,0.0000024196,-0.000030407]],[17,0.751269042,[35,0.460000008,-0.000015511,-0.000042605],[21,0.653266311,-0.000068955,-0.000022433]]],[34,-0.0607080199,0.0001239,[1,0.656565666,[35,0.728643239,-0.0000098922,0.000024262],[35,0.324999988,0.000043179,3.5745e-7]]]],[17,0.937931061,[22,0.808917224,[17,0.461928934,[10,0.778523505,0.000012619,0.000039523],[19,0.248730958,-0.000027763,0.0000040985]],[34,0.0263215061,[37,0,0.000016416,0.000077219],0.00010023]],[19,0.907284796,[22,0.746192873,-0.000032131,0.000013931],-0.000087113]]],[16,0.368686855,[0,0.967741907,[15,0.622448981,[28,0.878787875,[33,-0.01974288,-0.000036983,0.0000026867],-0.000054526],[24,0.279187828,[36,4,-0.000054474,-0.000017903],[21,0.305732489,-0.00003611,-0.0000061877]]],0.00005192],[0,0.65989846,[36,4,[15,0.463087261,[13,0.469696969,0.000024101,0.0000028954],[24,0.592964828,-0.000025297,0.0000096364]],[9,0.0913705602,-0.000089926,[1,0.375634521,-0.000035718,0.0000045494]]],[24,0.864321589,[28,0.969849229,[22,0.461928934,0.0000022728,0.000028869],-0.000041897],[12,0.908629417,[1,0.656565666,0.000024792,0.000057782],0.000099788]]]],[16,0.591836751,[8,0.230263159,[11,0.0606060624,-0.000075741,[1,0.474999994,[22,0.746192873,-0.000044453,-0.0000066322],[21,0.74242425,-0.000018742,0.000018847]]],[11,0.679487169,[17,0.630136967,[15,0.248730958,0.000011548,-0.0000087349],[16,0.304568529,-0.000036886,-0.00001432]],[35,0.256281406,[24,0.683098614,-0.000054452,0.000012893],[22,0.904522598,0.000013259,0.000073411]]]],[16,0.936305761,[24,0.434343427,[8,0.162436545,[17,0.431472093,-0.0000073747,-0.000053673],[31,0.465753436,-0.0000084948,0.000017426]],[1,0.505102038,[36,4,0.000017931,-0.000035979],[21,0.74242425,0.000022141,0.000048449]]],[35,0.230000004,0.000090345,[24,0.896774173,[8,0.13131313,-0.000018084,0.00003608],0.000073857]]]],[16,0.621212125,[9,0.0913705602,[8,0.0615384616,-0.000086973,[11,0.28061223,[33,0.000309717318,-0.00002135,-0.000069704],[21,0.714285731,-0.000031587,0.000015962]]],[8,0.569230795,[15,0.934010148,[17,0.343434334,0.0000013666,-0.000017571],[16,0.120603018,-0.000051892,-0.000027019]],[35,0.281407028,[21,0.177631572,-0.000055199,-0.0000064247],[11,0.900662243,0.000003303,0.000048219]]]],[16,0.969849229,[11,0.431472093,[33,-0.01974288,0.000053741,[31,0.25252524,-0.000025212,0.0000036118]],[17,0.969543159,[10,0.935483873,0.000016998,0.000056934],-0.000038307]],[32,0.812182724,[13,0.342465758,-0.0000030678,0.000049494],0.000089535]]],[10,0.503448248,[21,0.808080792,[31,0.126666665,[5,0.776649773,[18,0.684563756,-0.000021264,-0.000050904],-0.000062186],[35,0.108843535,-0.000050423,[6,0.59375,-0.0000035467,-0.000019079]]],[27,0.540404022,[35,0.256281406,0.000050852,[12,0.212500006,-0.000061769,-0.0000042025]],[4,0.656565666,0.000083745,0.000011723]]],[12,0.939393938,[18,0.940397322,[8,0.538461566,[8,0.031413611,-0.000034813,0.0000028113],[35,0.281407028,-0.0000040087,0.000023105]],[24,0.802030444,-0.0000067271,-0.000073488]],[24,0.832487285,[22,0.873737395,-0.000010639,0.000044005],0.0001149]]],[16,0.874172211,[17,0.461928934,[8,0.506329119,[16,0.0558375642,-0.000045398,[31,0.0536912754,-0.000031354,0.0000010689]],[24,0.832487285,[19,0.0573248416,-0.000012417,0.000018191],[1,0.691780806,0.000019943,0.000077279]]],[17,0.969543159,[21,0.464968145,[16,0.153333336,-0.000037006,-0.000014467],[22,0.808917224,-0.0000062777,0.000029007]],[4,0.78125,-0.000025481,-0.000089282]]],[31,0.527397275,[24,0.896774173,[17,0.127388537,0.000029723,[8,0.230263159,-0.000033093,0.0000072088]],0.00004494],[13,0.538071036,[0,0.720812201,[22,0.558441579,0.000057148,0.000020089],0.000092552],[12,0.844594598,[31,0.838383853,0.000031033,-0.000022227],0.000058388]]]],[16,0.874172211,[8,0.296482414,[35,0.281407028,[30,0.186528504,-0.000036633,[21,0.772020698,0.0000012304,0.000068258]],[33,-0.00709997024,-0.000065402,[14,0.344594598,-4.7607e-7,-0.000024154]]],[34,-0.0607080199,[21,0.431472093,-0.00013143,0.000019888],[17,0.343434334,[33,-0.00483904406,0.000027406,0.0000077156],[31,0.654450238,-0.0000080578,0.0000095053]]]],[34,-0.0434697755,0.00010747,[12,0.121827409,-0.000034646,[16,0.969849229,[14,0.941558421,0.000018146,-0.000040445],[30,0.585492253,0.000023816,0.000069188]]]]],[10,0.778523505,[16,0.336683422,[8,0.162436545,[10,0.165829152,-0.000080864,[33,0.00104125461,-0.000010221,-0.000047142]],[9,0.28859061,[34,0.0298723411,-0.000019187,-0.00006564],[34,-0.0434697755,-0.000044563,-0.0000015744]]],[31,0.283783793,[36,4,[19,0.84353739,-0.000011797,0.00003445],[19,0.738853514,-0.000014837,-0.000087932]],[8,0.100000001,[34,0.0209761448,-0.0000049948,-0.000046416],[19,0.775510192,0.0000060203,0.000023858]]]],[12,0.623287678,[6,0.969230771,[33,0.00104125461,[14,0.0561224483,-0.000039076,0.0000018691],[16,0.874172211,0.000015033,0.00005612]],-0.000056884],[10,0.935483873,[36,4,[9,0.512953341,0.000040113,-0.0000058491],0.000052869],[6,0.903553307,0.000038196,0.00012387]]]],[16,0.874172211,[8,0.100000001,[24,0.279187828,[12,0.653333306,-0.000019397,-0.000071859],[15,0.436548233,[21,0.808080792,-0.0000075263,-0.00010392],[21,0.808080792,-0.000017912,0.000037518]]],[16,0.238578677,[0,0.937931061,[15,0.0608108118,0.00001935,-0.000017636],0.000039961],[1,0.445026189,[36,4,0.0000016509,-0.000027326],[36,4,0.0000028917,0.000035553]]]],[24,0.864321589,[9,0.323232323,[21,0.685279191,[8,0.296482414,-0.000043717,0.0000034059],0.000019916],[5,0.939393938,[22,0.839195967,0.000022359,0.000058315],-0.0000080238]],[12,0.744897962,0.000033054,0.00008833]]],[16,0.720812201,[1,0.691780806,[8,0.031413611,-0.000066788,[10,0.19480519,[23,0.841025651,-0.000029023,0.000012015],[18,0.684563756,-0.0000014478,-0.000019857]]],[36,4,[25,0.131944448,0.000065391,[24,0.210884348,-0.000033602,0.0000027894]],[0,0.909090936,[34,-0.0132501805,0.000049107,0.0000087026],0.000079778]]],[33,-0.01974288,[21,0.621212125,-0.0000077213,0.00010612],[8,0.031413611,-0.000034905,[14,0.941558421,[10,0.812182724,0.000011765,0.000033988],[30,0.616161644,0.000013153,-0.000041001]]]]],[16,0.841059625,[11,0.188311681,[33,-0.00206812192,[2,0.152866244,-0.000051897,[17,0.371859282,0.000029746,-0.0000087982]],[31,0.126666665,[2,0.382653058,-0.000073161,-0.000044062],[6,0.214285716,0.0000018308,-0.000029689]]],[22,0.778894484,[17,0.937931061,[10,0.903553307,-0.0000032699,0.000017357],[18,0.648241222,-0.0000058684,-0.000044094]],[21,0.74242425,[36,3,-0.0000059456,0.000023254],[12,0.461538464,0.0000049056,0.000079534]]]],[33,-0.01974288,0.000072082,[30,0.908629417,[17,0.812182724,[11,0.679487169,0.0000052465,0.000035334],[0,0.748743713,2.9225e-7,-0.000058912]],[36,3,0.00001531,0.000091729]]]],[17,0.283870965,[1,0.0580645166,-0.000033997,[20,0.939393938,[15,0.657718122,[15,0.127551019,0.000030185,0.000012834],[24,0.802030444,-0.00001632,0.000039506]],0.000068243]],[8,0.538461566,[24,0.434343427,[34,-0.0434697755,-0.000082746,[17,0.751269042,-0.000014141,-0.000040523]],[34,-0.0434697755,0.000053599,[3,0.0303030312,0.000024193,-0.000010711]]],[17,0.969543159,[22,0.873737395,[24,0.932432413,-0.0000025457,0.00003126],[24,0.309644669,-0.0000010465,0.000051236]],[33,0.00104125461,-0.000071714,-0.000013856]]]],[16,0.809523821,[11,0.247474745,[8,0.100000001,[11,0.0606060624,-0.0000827,[6,0.465277791,-0.000015082,-0.000041315]],[33,0.000309717318,[35,0.155000001,-0.000029349,0.0000059886],[6,0.149350643,0.000011225,-0.000028077]]],[16,0.181818187,[33,-0.0149582196,-0.000053585,[11,0.900662243,-0.00001104,0.000026032]],[31,0.688775539,[25,0.375796169,0.0000094766,-0.0000058333],[12,0.714285731,0.0000043686,0.000037212]]]],[12,0.121827409,-0.000037434,[11,0.369426757,[25,0.53103447,[8,0.13131313,-0.000011696,0.000029821],[6,0.493670881,-4.1787e-7,-0.000034491]],[16,0.969849229,[23,0.0959595963,-0.000013953,0.000029157],[20,0.755102038,0.000026413,0.000083106]]]]],[16,0.207253888,[9,0.939698517,[33,-0.01974288,-0.00006389,[15,0.622448981,[2,0.0580645166,-0.000050905,-0.0000019517],[11,0.773869336,-0.000036556,0.0000065358]]],0.00004248],[16,0.969849229,[28,0.969849229,[1,0.594736814,[10,0.19480519,-0.000017883,0.0000010373],[25,0.097402595,0.000057139,0.000010911]],[17,0.720812201,-0.0000023407,-0.000080701]],[35,0.493421048,[27,0.751269042,0.000024665,0.000081192],0.000017116]]],[10,0.0264900662,[1,0.445026189,-0.00006044,-0.000012338],[16,0.64974618,[34,-0.0607080199,[21,0.464968145,-0.00010131,0.000023709],[8,0.381909549,[15,0.0932642519,0.000017879,-0.000015537],[10,0.346666664,-0.0000077424,0.0000066314]]],[34,-0.0284196716,[21,0.714285731,[36,2,-0.000035442,0.00004062],0.000088278],[22,0.715736032,[35,0.67005074,-0.0000061235,0.000021707],[5,0.939393938,0.000026861,-0.000018963]]]]],[0,0.937931061,[17,0.781725883,[8,0.629441619,[22,0.715736032,[34,0.0298723411,-0.0000054083,-0.000025597],[31,0.873096466,0.0000041595,0.000036083]],[16,0.456852794,[35,0.230000004,-0.000021728,0.0000072981],[2,0.185929641,-0.0000054513,0.00002709]]],[18,0.972972989,[24,0.245161295,[9,0.195945948,-0.000075156,-0.000030827],[28,0.969849229,-0.0000049695,-0.000063968]],-0.000081328]],[36,4,[24,0.832487285,[17,0.751269042,[16,0.492385775,-0.000041396,-0.0000015455],0.000026975],0.000055616],0.00009669]],[31,0.557692289,[11,0.0964467004,[33,0.000309717318,[6,0.214285716,-0.000045116,[36,2,0.000037626,-0.0000046621]],[9,0.126903549,-0.000064352,[30,0.36125654,0.0000022779,-0.000040197]]],[22,0.969543159,[36,4,[28,0.75,0.0000040369,-0.000020362],[3,0.25170067,-0.000056659,-0.000006799]],0.000041028]],[10,0.228187919,[18,0.812182724,[34,-0.0038747536,[33,-0.00359914941,0.000040405,-0.000010443],[29,0.5,-0.0000023925,-0.000038888]],-0.000041137],[30,0.969696999,[17,0.371859282,[18,0.844594598,0.00001861,0.00005507],[28,0.187817261,0.000027821,2.231e-7]],0.00006196]]],[16,0.591836751,[34,-0.0607080199,[24,0.434343427,-0.00012083,0.0000044758],[31,0.126666665,[32,0.309644669,[34,0.00538992044,-0.000071034,-0.000028326],[19,0.811224461,-0.000022581,0.000013854]],[17,0.492385775,[8,0.196969703,-0.000012755,0.000011005],[12,0.18274112,-0.000028151,-0.0000056252]]]],[34,-0.0607080199,0.000067993,[1,0.411167502,[17,0.343434334,[5,0.34673366,-0.00000759,0.000025324],[35,0.67005074,-0.00001949,0.000016174]],[11,0.838383853,[14,0.90625,0.000014738,-0.000016487],[12,0.335526317,-0.000019774,0.000049597]]]]],[16,0.368686855,[22,0.969543159,[34,-0.0607080199,-0.00006326,[18,0.874371886,[31,0.25252524,-0.000020555,-0.0000014214],[36,3,-0.000013529,-0.000085245]]],0.000047973],[16,0.936305761,[9,0.0913705602,[19,0.878172576,[18,0.49494949,-0.0000064399,-0.000040406],0.000018112],[2,0.617449641,[18,0.940397322,0.0000024959,-0.000038076],[34,-0.0234674979,0.0000397,0.0000085268]]],[36,1,-0.000014995,[30,0.908629417,[14,0.807106614,0.000035504,-0.00001084],0.000080361]]]],[11,0.188311681,[4,0.904109597,[33,0.0064696474,[9,0.228187919,[33,-0.00709997024,0.0000051287,-0.000025655],[2,0.784615397,-0.000001953,0.000020771]],[24,0.592964828,[15,0.588832498,-0.000027347,-0.000066603],0.000012551]],-0.000056532],[30,0.969696999,[16,0.304568529,[9,0.939698517,[14,0.90625,-0.0000075877,-0.000047351],0.000030752],[9,0.969543159,[10,0.935483873,0.0000051619,0.000028774],[18,0.812182724,0.0000060181,-0.000072566]]],[16,0.874172211,[2,0.784615397,-0.000013442,0.00004638],0.000094083]]],[16,0.969849229,[17,0.847715735,[2,0.717171729,[11,0.0304568522,[35,0.478260875,-0.000014486,-0.000056134],[17,0.595959604,0.0000033989,-0.0000091423]],[19,0.84353739,[35,0.478260875,0.000021284,-0.0000065567],[17,0.525252521,0.000020687,0.000063907]]],[14,0.152317882,[34,0.00860737171,-0.0000022329,0.000043088],[12,0.523489952,[21,0.872448981,-0.000020799,-0.000082046],[24,0.210884348,-0.000052764,0.0000037356]]]],[24,0.525252521,0.0000052334,[2,0.717171729,0.000029688,0.000096424]]],[16,0.969849229,[17,0.937931061,[16,0.368686855,[2,0.0264900662,-0.000069655,[20,0.939393938,-0.000010056,0.000061931]],[22,0.778894484,[24,0.896774173,-9.5914e-7,0.000025536],[1,0.965517223,0.000025679,-0.000012968]]],[14,0.617346942,[24,0.403061211,-0.000047393,[14,0.284263968,0.000034661,-0.000012269]],[13,0.695945919,-0.000024862,[17,0.969543159,-0.000038195,-0.000092054]]]],[10,0.840764344,[31,0.375634521,0.00004807,0.0000094056],0.000072446]],[2,0.753768861,[36,4,[16,0.558375657,[14,0.74666667,[33,-0.0276746545,-0.000075535,1.7542e-7],[34,0.0183922928,-0.000011448,-0.000067826]],[19,0.907284796,[10,0.101351351,-0.0000195,0.0000076388],[8,0.13131313,0.000081899,0.000020152]]],[27,0.348993301,[34,-0.0284196716,-0.00010749,[37,0,-0.000015456,-0.00006608]],[8,0.569230795,[1,0.628140688,-0.000029818,0.0000032833],[9,0.543147206,-0.0000037739,0.000042906]]]],[36,4,[21,0.74242425,[34,-0.0284196716,[16,0.525510192,-0.000072579,0.0000027528],[2,0.96482414,0.0000050647,-0.000027598]],[34,-0.0196481161,0.000088781,[14,0.941558421,0.000021497,-0.000037307]]],[22,0.904522598,[34,-0.0162159801,0.00006035,[22,0.622516572,-0.000013873,0.000020169]],0.00010919]]],[11,0.0606060624,[8,0.0615384616,-0.000082434,[29,0.463576168,[19,0.738853514,[22,0.429292917,-0.000026706,-0.0000029195],0.00001041],[12,0.588832498,-0.000021546,-0.000058208]]],[22,0.873737395,[16,0.273333341,[15,0.187817261,[9,0.847715735,0.0000017559,0.000038346],[10,0.165829152,-0.000034754,-0.000012405]],[13,0.939597309,[19,0.878172576,0.0000023573,0.00002313],[28,0.937172771,0.0000022189,-0.000068692]]],[36,4,[28,0.969849229,[11,0.802547753,0.0000061809,0.000045804],-0.000025538],[28,0.660256386,0.000011715,0.000093326]]]],[17,0.595959604,[8,0.506329119,[10,0.0264900662,-0.000043438,[15,0.0932642519,[30,0.212121218,-0.0000075747,0.000027874],[19,0.939698517,-0.0000061964,0.000035459]]],[10,0.903553307,[15,0.336683422,[11,0.900662243,0.000019293,-0.000020239],[21,0.305732489,-0.000010694,0.0000088942]],[33,0.00501149753,[22,0.401273876,-0.0000038223,0.000032683],0.000070461]]],[12,0.653333306,[3,0.939086318,[36,4,[19,0.775510192,-0.000017298,0.000014917],[3,0.157360405,-0.000082374,-0.00002075]],[10,0.778523505,-0.000022543,-0.000082068]],[11,0.900662243,[30,0.93589741,[17,0.937931061,-0.0000027809,-0.000046111],0.000048876],[21,0.839195967,0.000021961,0.000065746]]]],[11,0.340000004,[33,0.000309717318,[6,0.0606060624,-0.000040258,[34,-0.0132501805,[6,0.338383824,-0.0000058736,0.000037756],[15,0.310344815,0.00002069,-0.000011422]]],[29,0.341935486,[24,0.802030444,[25,0.131944448,0.000015762,-0.000012458],0.000043219],[13,0.939597309,[11,0.0606060624,-0.000055792,-0.000025218],-0.000078829]]],[27,0.477157354,[36,4,[13,0.226130649,[35,0.67005074,0.0000072872,0.00003983],[8,0.0615384616,-0.000038081,-0.0000015705]],[34,-0.0234674979,-0.00007952,[37,0,-0.000011508,-0.000054105]]],[11,0.870466292,[4,0.967532456,[24,0.932432413,0.0000055898,0.000040196],-0.00002905],[33,0.00237247045,[36,2,-0.0000071721,0.000031101],[34,-0.00219677365,0.000099407,0.000034571]]]]],[16,0.492385775,[15,0.0608108118,[9,0.323232323,-0.0000084183,[11,0.679487169,0.00002235,0.000051769]],[32,0.0606060624,[21,0.714285731,-0.000016807,-0.000061823],[0,0.937931061,[28,0.937172771,-0.0000066158,-0.000051692],[21,0.621212125,-0.000011342,0.000054585]]]],[24,0.49494949,[36,3,[11,0.0964467004,[24,0.178571433,-0.000065179,-0.000025169],[19,0.775510192,-0.000011897,0.000020146]],[1,0.540000021,[36,4,0.000015891,-0.000021266],[21,0.305732489,0.000062432,0.000026825]]],[25,0.811518312,[19,0.939698517,[22,0.778894484,0.0000081077,0.000037481],[9,0.698492467,0.000061534,0.000014456]],[0,0.601265848,-0.000032431,[11,0.740259767,0.000025241,-0.000021197]]]]],[11,0.0304568522,[33,-0.00576421525,0.0000058278,[19,0.558375657,-0.000024074,-0.000064624]],[30,0.969696999,[13,0.939597309,[15,0.90322578,[27,0.6875,-0.0000014032,0.000012037],[11,0.740259767,-0.000029111,0.000018634]],[36,4,[30,0.783783793,-0.000023666,-0.000070265],0.000025124]],[6,0.836734712,[15,0.690355301,-0.000009555,0.000020276],0.000084802]]],[17,0.937931061,[20,0.939393938,[31,0.221105531,[3,0.663265288,[1,0.375634521,-0.000013851,0.0000057423],[35,0.478260875,-0.000011626,-0.000047911]],[16,0.238578677,[34,0.00186100812,-0.000014919,5.8243e-7],[27,0.598984778,2.3509e-7,0.000013538]]],[35,0.256281406,0.00010917,[34,0.0234590657,[35,0.564766824,0.000013454,-0.000042131],0.00006811]]],[14,0.941558421,[35,0.345360816,-0.000040674,[20,0.5,0.000015315,[23,0.78061223,-0.000037354,0.0000016483]]],-0.000061417]],[17,0.400000006,[16,0.368686855,[12,0.523489952,[29,0.117647059,-0.000022653,[17,0.22292994,0.000024986,0.0000049841]],[16,0.120603018,[8,0.44559586,-0.000064506,-0.000015278],[24,0.49494949,-0.000025871,0.0000075517]]],[31,0.527397275,[13,0.939597309,[16,0.905405402,0.0000036152,0.000033052],-0.00003466],[27,0.316582918,[17,0.283870965,0.000015002,-0.000014357],[15,0.812182724,0.000025888,0.000056176]]]],[30,0.969696999,[17,0.969543159,[24,0.896774173,[27,0.184931502,-0.000023569,-0.000006319],[25,0.131944448,0.000057273,-4.8752e-7]],[3,0.441624373,7.1992e-7,[13,0.847715735,-0.000039595,-0.000081411]]],[24,0.592964828,-0.0000063981,0.000069361]]],[11,0.523316085,[8,0.031413611,[30,0.55440414,-0.000061933,-0.000022866],[15,0.0932642519,[27,0.152284265,0.0000029997,[30,0.459595948,0.000040588,0.000018881]],[24,0.932432413,[27,0.966887414,-0.0000068101,-0.000050184],[23,0.557788968,0.0000090468,0.000055448]]]],[30,0.93589741,[18,0.940397322,[1,0.411167502,[30,0.126903549,-0.000023376,0.0000019939],[25,0.097402595,0.00005031,0.000010902]],[8,0.857142866,[12,0.493150681,-0.000023564,0.000017667],-0.000094214]],[32,0.844221115,[23,0.906735778,0.000029859,0.000094982],-0.0000062124]]],[12,0.0603015088,[21,0.938775539,[33,-0.000485068216,[14,0.219999999,-0.000072778,-0.000009514],[15,0.0608108118,0.000042374,[16,0.207253888,-0.000029382,0.0000061066]]],-0.000078078],[21,0.74242425,[15,0.463087261,[36,3,[33,-0.01974288,-0.000043287,-8.9713e-8],[2,0.219387755,-0.0000012947,0.000025108]],[9,0.258883238,[24,0.279187828,-0.000035139,-0.00001106],[36,4,-0.0000097947,0.000011706]]],[36,3,[33,-0.01974288,0.00011741,[13,0.939597309,0.000024216,-0.00003485]],[2,0.246153846,[23,0.285714298,-0.00008354,-0.000032925],[0,0.248730958,-0.000040337,0.000023286]]]]],[19,0.366492152,[34,-0.0607080199,-0.00007961,[33,0.000309717318,[36,3,[35,0.155000001,-0.000059878,-9.6152e-7],[34,-0.0284196716,0.00010423,0.000014734]],[14,0.406091362,[8,0.196969703,-0.000025886,0.0000063287],[34,-0.0234674979,-0.000054885,-0.000022424]]]],[22,0.746192873,[36,3,[33,-0.01974288,[20,0.662162185,0.0000049847,0.00014022],[13,0.879194617,0.0000085594,-0.000031125]],[2,0.246153846,[21,0.808080792,-0.00001993,-0.000072295],[18,0.812182724,0.0000018453,-0.000035348]]],[36,4,[14,0.873239458,[15,0.842639565,0.000026127,-0.000011831],[35,0.397350997,0.000015211,-0.000032283]],[1,0.219354838,-0.000016127,[19,0.775510192,0.000038468,0.0001044]]]]],[17,0.781725883,[9,0.847715735,[24,0.896774173,[34,-0.0607080199,[24,0.49494949,-0.00010242,0.000044039],[9,0.228187919,-0.0000084855,0.0000054467]],[36,3,[21,0.872448981,0.00002817,0.000088889],[1,0.375634521,-0.000050201,0.00002725]]],[12,0.939393938,[34,0.0345157124,[34,-0.0284196716,0.000049124,0.0000089979],0.000056699],0.000071339]],[12,0.152866244,[24,0.832487285,[33,0.0064696474,[21,0.685279191,-0.000012848,-0.000058],0.000015213],-0.00010353],[24,0.341708541,[15,0.532663345,0.0000059414,[34,-0.0132501805,-0.000044382,-0.000021577]],[30,0.93589741,[13,0.879194617,0.0000073468,-0.000035437],0.00005314]]]],[31,0.126666665,[33,-0.0120056281,0.000022226,[15,0.0932642519,0.000013663,[12,0.18274112,-0.000052366,[19,0.907284796,-0.000024374,0.000022265]]]],[16,0.905405402,[10,0.133757964,[33,-0.0149582196,-0.000070414,[29,0.463576168,0.0000030038,-0.000020034]],[19,0.335483879,[34,-0.0434697755,-0.000052279,-2.8533e-7],[34,0.0518559255,0.000004982,0.000046082]]],[34,-0.0284196716,0.000050624,[34,-0.00838821009,-0.000012277,[35,0.67005074,0.00001593,0.000051675]]]]],[19,0.84353739,[31,0.126666665,[24,0.370558381,[34,0.0183922928,[13,0.72361809,-0.000015543,-0.000039721],-0.000055381],[3,0.604060888,[30,0.49006623,-0.000019794,0.000012222],[30,0.650684953,-0.000010953,-0.000045778]]],[10,0.165829152,[17,0.720812201,[34,0.0234590657,-0.0000011672,-0.000028297],[11,0.13131313,-0.000049305,-0.000020745]],[19,0.119718313,[34,-0.0350371189,-0.000051218,-0.0000054577],[17,0.343434334,0.000014124,0.0000016583]]]],[34,-0.0434697755,0.00013139,[37,0,[34,0.00702339783,[27,0.477157354,-0.00001776,0.000019077],[11,0.870466292,0.000026438,0.000067244]],[35,0.281407028,0.000024193,[31,0.435374141,-0.000037525,-0.0000037266]]]]],[1,0.344370872,[36,4,[29,0.025510205,-0.000040001,[25,0.497461915,[33,-0.01974288,0.000041254,0.0000055549],[12,0.680555582,-0.0000079978,-0.000039785]]],[33,-0.0120056281,-0.000090542,[29,0.086666666,-0.000063345,[32,0.5,-0.0000038124,-0.000037887]]]],[21,0.653266311,[36,3,[33,-0.01974288,[21,0.305732489,-0.000096024,-0.0000094178],[33,-0.00576421525,0.000011569,-0.0000084833]],[33,-0.01974288,0.000070631,[22,0.808917224,-3.3465e-8,0.000027899]]],[29,0.246231154,[33,0.00104125461,[9,0.452261299,0.000031205,-0.000015869],[37,0,0.000084114,0.000014975]],[17,0.937931061,[33,-0.0120056281,0.0000562,0.0000087281],[13,0.813131332,0.000013002,-0.000057395]]]]],[17,0.847715735,[19,0.907284796,[15,0.127551019,[17,0.0954773873,[36,3,0.000016718,0.000044291],[0,0.0606060624,-0.000012937,0.000014463]],[27,0.507614195,[33,-0.0276746545,-0.000061738,-0.0000065702],[36,4,-3.616e-7,0.000024104]]],[27,0.812080562,[36,3,[30,0.155844152,0.0000045772,0.000056305],[20,0.843434334,0.0000033174,-0.000065135]],[33,0.00416960334,0.000034577,0.00010015]]],[24,0.245161295,[31,0.283783793,-0.000059317,[36,3,-0.000030759,7.3713e-7]],[33,0.000309717318,[19,0.939698517,[31,0.189473689,0.000014049,-0.0000223],-0.000053445],[25,0.161073819,0.000043261,[19,0.907284796,-6.6561e-7,-0.00004551]]]]],[28,0.969849229,[2,0.527397275,[36,4,[25,0.722222209,[35,0.58227849,-0.0000013491,0.000012148],[2,0.246153846,-0.000058043,-0.000015682]],[25,0.191919193,[35,0.324999988,-0.000090798,-0.000028529],[33,-0.000485068216,0.0000056839,-0.000021232]]],[33,-0.0276746545,0.000062836,[6,0.149350643,[3,0.847715735,0.000021322,0.000059755],[33,-0.01974288,-0.000035857,0.0000017781]]]],[0,0.967741907,[30,0.783783793,-0.00001176,-0.000085905],0.00002518]],[17,0.969543159,[16,0.905405402,[9,0.0645161271,[10,0.0264900662,-0.000065709,[17,0.22292994,0.000011141,-0.000022938]],[15,0.0608108118,[25,0.131944448,-0.000012889,0.000027162],[8,0.598984778,-0.0000044502,0.0000042258]]],[35,0.196969703,0.00008318,[31,0.089041099,-0.000031286,[11,0.802547753,0.0000084764,0.000045639]]]],[3,0.690322578,[35,0.460000008,-0.000034164,0.000043277],-0.000066719]],[17,0.937931061,[27,0.812080562,[15,0.934010148,[17,0.127388537,[30,0.095238097,-0.000021474,0.000018702],[8,0.296482414,-0.000010523,0.0000021989]],[21,0.653266311,[9,0.28859061,-0.000052066,-0.000024942],0.000012781]],[21,0.74242425,[36,4,[34,-0.0284196716,-0.000047222,0.0000057185],[35,0.512562811,0.000055173,0.0000040675]],[35,0.281407028,0.000088651,[11,0.556122422,-0.0000098837,0.000045197]]]],[18,0.972972989,[28,0.187817261,0.00002829,[16,0.621212125,[32,0.619289339,-0.000055343,-0.000019223],[3,0.788079441,0.00002996,-0.000024249]]],-0.000083528]],[11,0.0606060624,[8,0.162436545,[30,0.49006623,-0.000067655,-0.000023516],[31,0.221105531,-0.000030154,[29,0.559210539,[9,0.28859061,0.000027735,0.0000012067],-0.000021403]]],[2,0.382653058,[23,0.0268456377,-0.000046806,[36,4,[9,0.908629417,0.0000025606,-0.000033982],[19,0.878172576,-0.000010661,-0.000062011]]],[19,0.617346942,[15,0.217616573,[10,0.258883238,-0.000006842,0.000023858],[36,3,-0.0000076591,0.0000048993]],[24,0.967741907,[24,0.125,-0.000025072,0.000015332],0.000053553]]]],[11,0.870466292,[15,0.127551019,[29,0.0558375642,-0.000021321,[20,0.843434334,[34,0.0298723411,0.000014468,-0.000010779],0.000047624]],[28,0.969849229,[33,-0.0276746545,[29,0.592964828,-0.00010252,0.000086944],[28,0.247368425,0.000007184,-0.0000061395]],[34,-0.00219677365,-0.000074945,-0.000011107]]],[1,0.411167502,[28,0.777777791,[33,-0.00133047625,[6,0.527918756,-0.000061795,-0.0000061815],[20,0.724489808,0.00003486,-0.0000070972]],-0.00006246],[33,0.00104125461,[29,0.527918756,-0.000017638,[3,0.847715735,0.000030285,-0.0000049026]],[5,0.903553307,[23,0.46938777,0.000057863,0.0000058452],0.000090625]]]],[14,0.839999974,[18,0.972972989,[11,0.870466292,[15,0.158227846,[21,0.839195967,0.000017289,-0.000020684],[1,0.375634521,-0.0000094019,0.0000023745]],[34,0.0345157124,[10,0.441379309,-0.000029692,0.000017266],0.000073612]],[1,0.721088409,-4.1267e-7,-0.000063215]],[34,0.0183922928,[32,0.46938777,[21,0.839195967,[0,0.43877551,0.000023989,-0.000005186],0.000064226],[12,0.844594598,[24,0.864321589,-0.0000089773,-0.00006333],[24,0.625,-0.000010748,0.000037397]]],[12,0.307189554,-0.000079813,[16,0.456852794,0.0000099473,[23,0.751269042,-0.000057261,-0.000022003]]]]],[8,0.230263159,[16,0.181818187,[30,0.616161644,[1,0.474999994,-0.000081979,-0.000025629],-0.000010051],[36,4,[24,0.625,[15,0.563451767,-0.0000010258,-0.000022629],[33,-0.0120056281,0.000069148,0.0000034239]],[0,0.371859282,[6,0.59375,-0.000030341,-0.000083119],[1,0.628140688,-0.00001788,0.000040218]]]],[17,0.847715735,[19,0.939698517,[16,0.207253888,[19,0.119718313,-0.000021871,-8.0225e-7],[2,0.96482414,0.000007921,-0.000020655]],[2,0.447552443,8.1107e-7,0.000058818]],[33,-0.00850567687,[12,0.556291401,-0.000064502,-0.000012563],[31,0.74747473,[13,0.909677446,-0.0000091664,-0.000049595],[6,0.396984935,0.000056111,0.0000024107]]]]],[16,0.969849229,[8,0.031413611,[15,0.532663345,[16,0.748743713,-0.000065207,-0.000025113],-0.0000065037],[11,0.773869336,[15,0.532663345,[34,0.0518559255,0.0000040262,-0.000039253],[16,0.207253888,-0.000023396,-0.0000040919]],[35,0.478260875,[1,0.776649773,-0.000013494,0.000019744],[34,-0.0234674979,0.000077097,0.000019043]]]],[23,0.751269042,0.000010596,0.000045094]],[22,0.969543159,[3,0.972413778,[24,0.434343427,[34,-0.0607080199,-0.000080563,[34,0.0518559255,-0.0000015325,-0.000046706]],[34,-0.0350371189,[6,0.868020296,0.00002421,0.0001199],[33,-0.0149582196,-0.000030837,9.5653e-7]]],[23,0.872483194,0.000016514,-0.000055606]],[11,0.397959173,-0.0000032026,[33,0.00324085774,0.000015671,0.00008486]]],[31,0.465753436,[25,0.658291459,[36,3,[24,0.592964828,[35,0.196969703,-0.000048767,-0.0000011766],[34,-0.0284196716,0.000099069,0.000013101]],[21,0.621212125,[34,0.0234590657,0.0000058123,-0.000027059],[34,0.00186100812,-0.000057933,-0.0000042129]]],[35,0.478260875,[36,3,[34,-0.0196481161,0.0000031142,-0.000026727],[34,-0.0162159801,0.000050546,1.4988e-7]],[31,0.126666665,[20,0.471337587,-0.000036043,-0.000074806],[13,0.847715735,-0.0000087866,-0.000037468]]]],[22,0.938775539,[14,0.873239458,[22,0.150943398,[35,0.383838385,-0.000026746,0.0000032871],[29,0.904522598,0.0000096241,-0.000017207]],[34,0.0263215061,[0,0.248730958,-0.000044899,0.0000089717],-0.000065445]],[36,3,[12,0.844594598,-0.000020627,0.000033198],0.000053933]]],[16,0.969849229,[3,0.972413778,[22,0.622516572,[36,4,[25,0.53103447,0.0000059959,-0.000010578],[0,0.152284265,-0.000065123,-0.00000515]],[37,0,[19,0.878172576,0.0000014935,0.000033149],[33,-0.00850567687,0.000071589,0.000017183]]],[25,0.933673441,[19,0.878172576,-0.00002017,-0.000092111],0.00001441]],[19,0.680203021,0.000002082,[31,0.496774197,0.000063334,0.00002545]]],[8,0.031413611,[6,0.836734712,[3,0.157360405,-0.000043493,[35,0.460000008,0.000022498,-0.000027922]],-0.000065334],[24,0.49494949,[33,0.0221654978,[33,-0.01974288,[6,0.27638191,-0.000064654,-0.0000030882],[8,0.598984778,-0.0000064667,0.0000046055]],-0.000033132],[2,0.382653058,[8,0.939597309,[35,0.460000008,-0.000012467,0.0000085938],-0.000065108],[35,0.108843535,0.000067874,[12,0.744897962,0.0000040688,0.000020236]]]]],[16,0.207253888,[9,0.939698517,[21,0.839195967,[0,0.566878974,[34,0.0298723411,0.0000017956,-0.00002104],[9,0.817258894,-0.000028448,0.0000043019]],[0,0.248730958,-0.000079449,-0.0000089755]],0.000032626],[24,0.932432413,[3,0.972413778,[35,0.108843535,[29,0.371859282,-0.0001073,0.000034156],[20,0.843434334,0.0000041777,-0.0000089308]],[34,0.0103154453,-0.0000078684,-0.000055235]],[34,-0.0234674979,0.000085982,[0,0.631313145,[9,0.666666687,0.000008856,-0.000046496],[33,0.00324085774,0.000014943,0.000064167]]]]],[31,0.0536912754,[28,0.842639565,[5,0.248730958,-0.000038608,[34,-0.00838821009,0.000036239,[1,0.344370872,-0.000029542,0.0000085778]]],-0.000047469],[19,0.398734182,[34,-0.0607080199,-0.000058509,[33,0.000309717318,[34,-0.0196481161,0.000026598,0.0000010538],[34,-0.0284196716,-0.00005922,-0.0000061498]]],[34,-0.0607080199,[21,0.653266311,-0.000022815,0.00013284],[33,-0.0276746545,-0.000035998,[5,0.939393938,0.0000059932,-0.000014319]]]]],[17,0.969543159,[17,0.371859282,[1,0.0264900662,-0.000048693,[19,0.939698517,[15,0.842639565,0.000011181,-0.000008569],0.000044659]],[19,0.84353739,[10,0.0264900662,-0.000055385,[4,0.217171714,0.00000759,-0.0000079466]],[34,-0.0350371189,0.000090234,[12,0.18274112,-0.000028796,0.000017876]]]],[24,0.746192873,[8,0.474747479,-0.000035181,5.1633e-7],-0.000065385]],[17,0.127388537,[1,0.0854271352,-0.000038604,[33,-0.0149582196,0.000057345,[11,0.431472093,[36,3,-0.0000077091,0.000013173],[1,0.568527937,0.000027029,0.000012182]]]],[1,0.656565666,[36,4,[3,0.0303030312,[31,0.221105531,0.000057217,0.0000021714],[20,0.969696999,-0.00000465,0.000033094]],[3,0.187817261,[34,-0.00219677365,-0.000089072,-0.000013825],[6,0.868020296,-0.0000021588,-0.000062466]]],[36,4,[34,-0.0284196716,[24,0.370558381,-0.000088287,-5.1744e-7],[23,0.216080397,0.00002768,-0.0000027896]],[24,0.864321589,[31,0.221105531,-0.000028391,0.000025041],0.000080655]]]],[11,0.0964467004,[34,-0.00606815191,[34,-0.0284196716,-0.000032751,[13,0.663265288,0.0000036189,0.00004368]],[5,0.284263968,[22,0.492462307,-0.000013941,0.000013709],[4,0.813333333,[19,0.398734182,-0.000041839,-0.0000098016],-0.00005672]]],[19,0.939698517,[3,0.972413778,[8,0.727272749,[28,0.222222224,0.0000081307,-0.0000045432],[2,0.527397275,0.0000011683,0.0000168]],[2,0.96482414,-0.000014351,-0.000051597]],[12,0.371859282,[11,0.838383853,0.000029865,-0.000046248],[3,0.939086318,[8,0.416107386,0.000055493,-0.0000079045],0.000092303]]]],[10,0.0264900662,[0,0.406451613,-0.00005267,[13,0.695945919,-0.0000091796,0.00001192]],[15,0.75252527,[9,0.969543159,[10,0.935483873,[2,0.35025382,-0.0000018052,0.0000062565],[35,0.601010084,0.000010614,0.000064639]],[16,0.64974618,0.0000053934,-0.000040716]],[2,0.717171729,[36,2,[28,0.351758808,0.000028037,-0.000008662],[20,0.816326559,-0.00002541,-0.000064723]],[36,4,[5,0.319727898,0.000022728,-0.0000098069],[21,0.590909064,0.000016555,0.00007982]]]]],[24,0.967741907,[11,0.969543159,[10,0.0264900662,[36,3,[11,0.0606060624,-0.00001902,0.000020785],-0.00005621],[16,0.905405402,[17,0.492385775,0.0000024667,-0.0000060897],[34,0.0263215061,0.0000049715,0.000049409]]],[22,0.558441579,[35,0.443877548,-0.000016165,0.000016765],0.00005675]],[34,-0.0108329896,0.000063827,[27,0.65989846,-0.000021872,0.000047342]]],[18,0.940397322,[11,0.870466292,[8,0.759740233,[16,0.304568529,[12,0.588832498,-0.0000018624,-0.000022253],[22,0.808917224,-0.0000027606,0.000013601]],[35,0.773195863,[24,0.932432413,0.0000069424,0.000054536],-0.000033364]],[1,0.721088409,[23,0.0959595963,-0.000028677,[4,0.68844223,0.000020644,-0.000009317]],[3,0.663265288,0.00005904,[11,0.934343457,0.0000060594,0.000039495]]]],[35,0.601010084,[8,0.939597309,[23,0.78061223,[4,0.497487426,-0.00002228,-0.000065554],[10,0.65482235,0.000042983,-0.000028072]],-0.000089084],0.000030627]],[17,0.969543159,[2,0.717171729,[33,-0.0276746545,[5,0.502538085,-0.000086293,0.000066928],[14,0.807106614,[6,0.903553307,0.0000016797,-0.000017604],[33,-0.0120056281,0.000039318,-0.000020433]]],[33,-0.0276746545,0.000068581,[34,0.0345157124,[6,0.149350643,0.000030799,-6.421e-7],[19,0.710344851,0.000010952,0.000084593]]]],[13,0.879194617,[33,-0.00133047625,-0.000048429,0.00001655],-0.000078421]],[17,0.812182724,[9,0.847715735,[8,0.031413611,[1,0.152631581,-0.000064412,-0.000013566],[22,0.839195967,[15,0.934010148,9.6724e-8,-0.00002092],[27,0.966887414,0.000018541,-0.000027555]]],[23,0.285714298,[35,0.493421048,0.000020333,0.000060554],[27,0.966887414,[21,0.839195967,0.000010762,-0.000013645],0.000041527]]],[28,0.969849229,[24,0.150684938,[31,0.348484844,-0.000059678,-0.000019131],[35,0.601010084,[12,0.152866244,-0.000045567,-0.0000056767],[23,0.248730958,0.000050827,0.0000016777]]],-0.000050204]],[17,0.907284796,[22,0.873737395,[8,0.031413611,[1,0.287671238,-0.000053336,-0.000008966],[0,0.909090936,[13,0.502538085,0.0000052344,-0.0000026472],[33,0.00750454422,-0.0000081292,-0.00006019]]],[34,0.0263215061,[17,0.525252521,[25,0.722222209,0.000014015,-0.000016252],[20,0.908629417,0.000011215,0.000058332]],[18,0.874371886,0.00002408,0.000065273]]],[13,0.752631605,[33,0.0107720494,[4,0.126903549,0.000024104,[27,0.6875,-0.000032735,0.000014167]],0.000038792],[34,0.0183922928,[20,0.843434334,0.0000030185,-0.000044528],-0.00009073]]],[16,0.153333336,[8,0.100000001,-0.000051909,[25,0.53103447,[17,0.565517247,[6,0.561290324,0.0000036879,0.000026314],[25,0.375796169,-0.000016054,0.000016324]],[11,0.773869336,[5,0.682432413,-0.00001327,-0.00003432],0.000017646]]],[17,0.127388537,[35,0.478260875,[30,0.431472093,[14,0.284263968,-0.000015992,0.000018791],[36,3,0.000020441,0.000050228]],[25,0.497461915,[13,0.502538085,0.000025643,-0.0000028907],[31,0.435374141,-0.000023323,0.0000014422]]],[8,0.381909549,[21,0.904522598,[8,0.031413611,-0.000030754,-0.0000074381],[9,0.0913705602,0.000073466,6.8347e-7]],[35,0.281407028,[14,0.3115578,-0.000035345,0.0000030019],[14,0.219999999,0.000020112,0.0000019754]]]]],[17,0.969543159,[17,0.371859282,[35,0.832487285,[8,0.695431471,[27,0.0303030312,-0.000039501,0.0000057015],[13,0.879194617,0.000014474,0.000045876]],-0.00002931],[21,0.464968145,[13,0.939597309,[24,0.896774173,-0.0000083515,0.000019424],-0.000043167],[12,0.212500006,[29,0.804020107,-0.0000023355,-0.000040014],[30,0.93589741,0.0000047997,0.000038669]]]],[8,0.857142866,[27,0.316582918,0.000019867,-0.000034412],-0.000066606]],[10,0.0264900662,[9,0.126903549,[23,0.527918756,-0.000073924,-0.000017685],-0.0000085978],[31,0.126666665,[36,3,[24,0.525252521,[3,0.663265288,-0.0000058506,-0.000039391],[34,-0.0162159801,0.000082941,0.0000083723]],[18,0.553299487,[35,0.443877548,0.000010036,-0.000021598],[20,0.843434334,-0.000031181,-0.000074273]]],[2,0.502512574,[34,0.0298723411,[18,0.648241222,0.0000058381,-0.0000077849],[37,0,-0.0000037066,-0.000065416]],[34,0.0518559255,[36,4,-5.0938e-7,0.000020825],0.000056061]]]],[19,0.907284796,[15,0.127551019,[11,0.900662243,[18,0.684563756,[36,2,0.000004897,0.000026179],[6,0.214285716,-0.00002379,0.000011131]],-0.000024666],[15,0.968586385,[10,0.778523505,[33,-0.0276746545,-0.000033999,-0.0000039018],[6,0.836734712,0.000012105,-0.0000095608]],[24,0.592964828,[18,0.372413784,-0.000014766,-0.000057018],0.0000037845]]],[35,0.196969703,0.000088123,[33,0.00104125461,[32,0.74747473,[24,0.832487285,-0.000012567,0.000036254],-0.000051355],[5,0.152284265,0.000058867,[14,0.941558421,-0.0000064592,0.000053864]]]]],[17,0.969543159,[24,0.932432413,[34,-0.0434697755,[21,0.74242425,[21,0.368686855,-0.00006477,-0.000014528],0.000049078],[8,0.031413611,[21,0.74242425,-0.00001237,-0.000047038],[22,0.715736032,-0.0000023796,0.0000079203]]],[34,-0.0284196716,0.00008539,[12,0.744897962,[0,0.120603018,-0.000053533,-0.0000042225],[34,0.00702339783,0.000016575,0.000079524]]]],[13,0.879194617,[11,0.619289339,-0.000022938,0.000019612],-0.000075326]],[17,0.127388537,[16,0.120603018,-0.000018339,[35,0.196969703,0.000039012,[13,0.626262605,[19,0.738853514,0.000024689,-0.0000078447],[21,0.74242425,-0.0000086755,0.000032505]]]],[19,0.366492152,[36,3,[35,0.155000001,-0.000066754,[5,0.838709652,-0.0000086081,-0.0000346]],[35,0.460000008,[10,0.532994926,7.5281e-7,0.000037225],[6,0.434343427,0.000011697,-0.000024606]]],[36,3,[25,0.285714298,[24,0.370558381,-0.0000021067,0.000032714],[27,0.966887414,-8.7639e-8,-0.00003986]],[27,0.348993301,[35,0.478260875,-0.000049606,-0.0000011969],[10,0.935483873,0.000002062,0.000041103]]]]],[11,0.0606060624,[33,-0.0120056281,0.000029616,[21,0.493750006,[15,0.401015222,0.00001537,-0.000018701],[32,0.649006605,[22,0.461928934,-0.000028306,-7.9875e-7],-0.000050822]]],[22,0.715736032,[18,0.648241222,[15,0.5,[34,0.0518559255,0.000010058,-0.000039476],[10,0.873096466,-0.0000063505,0.000012838]],[36,3,[21,0.74242425,-0.000017679,0.000021178],[31,0.221105531,-0.000061283,-0.000012152]]],[36,4,[34,-0.0434697755,-0.000050069,[31,0.964466989,0.0000087997,-0.0000383]],[27,0.84353739,[21,0.685279191,0.000015417,-0.0000498],[18,0.874371886,0.000027994,0.00010691]]]]],[28,0.969849229,[22,0.808917224,[16,0.120603018,[1,0.121212125,-0.000048986,[22,0.181818187,0.0000090767,-0.000015111]],[36,4,[28,0.125827819,0.000018604,-0.0000026611],[25,0.161073819,-0.000051869,-5.3158e-7]]],[37,0,[12,0.967105269,[21,0.493750006,-0.0000018996,0.00002314],-0.000023504],[36,2,0.000054065,[5,0.527918756,-0.0000093573,0.000033847]]]],[12,0.493150681,-0.0000826,[11,0.838383853,-0.000028349,0.0000419]]],[17,0.781725883,[19,0.939698517,[15,0.934010148,[15,0.0932642519,[11,0.900662243,0.000017023,-0.00001495],[11,0.969543159,1.899e-7,0.000030753]],[34,-0.00606815191,-0.000038113,[22,0.808917224,-0.000020221,0.000019088]]],[1,0.121212125,-0.000032477,[22,0.558441579,[32,0.558375657,0.0000043077,0.000051992],0.000094702]]],[27,0.966887414,[22,0.938775539,[18,0.940397322,[19,0.680203021,-0.00001243,0.00000842],-0.00006492],0.00003328],-0.000058709]],[15,0.187817261,[28,0.0264900662,-0.000036136,[29,0.837563455,[20,0.908629417,[31,0.25252524,3.4163e-7,0.000016259],0.000057412],[6,0.868020296,0.000011894,-0.000031635]]],[19,0.680203021,[33,-0.01974288,[5,0.527918756,[33,-0.0276746545,-0.000087326,-0.000036804],[33,-0.0276746545,0.000048396,-0.000047883]],[33,0.000309717318,[30,0.303030312,-0.000010891,0.0000090811],[11,0.900662243,-0.0000099427,0.000029544]]],[33,-0.01974288,0.000040739,[6,0.969230771,[31,0.126666665,-0.000018434,0.0000043278],[0,0.843434334,0.0000074584,0.000060769]]]]],[8,0.65989846,[34,-0.0607080199,[21,0.560606062,-0.000033855,0.000085304],[6,0.903553307,[33,-0.0276746545,-0.000031693,[4,0.378787875,0.0000049056,-0.000004702]],[8,0.0615384616,-0.000055415,[34,0.016071476,-0.0000019637,-0.000038641]]]],[2,0.417085439,[21,0.904522598,[15,0.722222209,[25,0.593908608,0.000010187,-0.000015133],-0.000031855],-0.000043183],[6,0.0918367356,[33,0.00161554618,0.000019707,0.000077704],[36,4,[14,0.121621624,0.000041318,-2.3953e-7],[5,0.741935492,0.000011184,0.000064524]]]]],[17,0.969543159,[19,0.84353739,[33,-0.01974288,[31,0.77720207,[6,0.338383824,-0.000042068,0.000013186],-0.000065057],[31,0.126666665,[28,0.777777791,-0.0000062037,-0.000038698],[17,0.127388537,0.0000094748,-9.8807e-7]]],[35,0.155000001,0.000081616,[12,0.277777791,[33,-0.00576421525,-0.000051549,-0.0000023894],[6,0.969230771,0.000017073,0.000074909]]]],[8,0.857142866,[22,0.746192873,-0.000031164,0.000012467],-0.000063676]],[17,0.969543159,[9,0.785714269,[34,0.0518559255,[24,0.746192873,[34,-0.0607080199,-0.000050337,-5.4855e-7],[33,-0.01974288,0.000088715,0.0000021403]],[9,0.323232323,-0.000067034,-0.000003373]],[34,0.0423599929,[36,4,[4,0.251655638,0.000023737,-0.000006883],[1,0.842639565,0.000017437,0.000070376]],0.000057408]],[13,0.879194617,[36,3,0.000011401,-0.000035934],-0.000072064]],[16,0.874172211,[0,0.967741907,[19,0.969696999,[34,-0.0607080199,[19,0.558375657,-0.000077495,0.000040057],[8,0.381909549,-0.0000063836,0.0000026485]],[12,0.243589744,-0.000072602,-0.000011167]],[6,0.803030312,-0.0000060887,0.000065074]],[34,-0.0434697755,0.000065308,[3,0.972413778,[22,0.938775539,[2,0.0904522613,0.000034909,0.0000033938],0.000042524],-0.000032451]]],[18,0.940397322,[8,0.695431471,[16,0.936305761,[15,0.968586385,[9,0.0645161271,-0.000015972,-2.5109e-8],[3,0.724489808,-0.000015109,-0.000040787]],[25,0.318749994,0.000043215,[22,0.684931517,-0.000012906,0.000031339]]],[33,-0.0276746545,0.000058717,[33,-0.0120056281,[9,0.753424644,0.0000048136,-0.000043993],[11,0.969543159,0.000007487,0.000055263]]]],[30,0.718309879,[12,0.18274112,-0.000067075,-0.000021386],[12,0.844594598,[4,0.497487426,0.0000031458,-0.000042312],[23,0.872483194,-0.0000084628,0.000055697]]]],[8,0.230263159,[34,-0.0434697755,0.000044727,[34,-0.0284196716,-0.000051387,[37,0,[31,0.527397275,-0.000010207,0.0000028674],[22,0.778894484,-0.000029386,0.0000083667]]]],[17,0.812182724,[24,0.932432413,[15,0.127551019,[11,0.900662243,0.000016963,-0.000018919],[28,0.0558375642,0.000019,5.314e-7]],[12,0.653333306,[34,-0.00838821009,0.000034153,-0.000020418],0.000070422]],[34,-0.0434697755,-0.000040544,[18,0.940397322,[11,0.870466292,-0.0000040655,0.000022914],[8,0.857142866,-0.000010851,-0.000050741]]]]],[22,0.558441579,[34,0.0345157124,[31,0.089041099,[19,0.811224461,[34,-0.00838821009,0.000010848,-0.000018128],-0.000044902],[15,0.5,[34,-0.0434697755,0.000036787,0.0000041552],[19,0.84353739,-0.0000088604,0.0000095832]]],[29,0.18274112,0.000017809,[33,0.0143248113,[6,0.769633532,-0.000010078,-0.000055049],-0.000064296]]],[19,0.84353739,[34,-0.0434697755,[33,-0.01974288,-0.000063973,3.0255e-7],[19,0.811224461,[29,0.434343427,0.000014692,0.0000015],-0.000036698]],[35,0.256281406,0.000091127,[33,0.00104125461,[35,0.397350997,0.0000041365,-0.000047851],[33,0.00973484758,0.000058776,-0.000010321]]]]],[24,0.434343427,[36,3,[33,-0.01974288,[1,0.568527937,-0.000041778,-0.00010207],[33,0.00104125461,[36,2,0.0000069121,-0.0000095153],[28,0.278947383,0.000011597,-0.00002402]]],[18,0.467005074,[33,-0.0149582196,0.000074559,[17,0.595959604,0.000014537,-0.0000037624]],[8,0.296482414,[6,0.365482241,-0.000008515,-0.000043982],[3,0.507537663,-0.000009448,0.000017107]]]],[36,3,[25,0.375796169,[33,-0.01974288,0.00008414,[35,0.460000008,0.0000030286,0.00003336]],[18,0.940397322,[33,-0.00850567687,0.000023663,-0.0000034735],-0.000033961]],[1,0.934210539,[3,0.25170067,[33,-0.0120056281,-0.000096324,-0.000018519],[33,0.01750632,-0.0000075121,0.00003236]],[3,0.939086318,0.0000016949,0.000075463]]]],[22,0.969543159,[8,0.031413611,[0,0.0880503133,-0.000051555,[34,0.00359326391,0.000020006,-0.000032258]],[24,0.802030444,[34,-0.0607080199,[21,0.530201316,-0.000077556,0.0000065836],[34,0.0518559255,-2.5433e-7,-0.000025314]],[34,-0.0434697755,0.000066599,[0,0.185430467,-0.000022246,0.0000079378]]]],[21,0.808080792,[33,-0.00133047625,0.000033794,-0.000015385],0.000060086]],[17,0.969543159,[5,0.969543159,[20,0.969696999,[4,0.34394905,[35,0.460000008,-0.000003798,0.000016026],[35,0.460000008,0.0000041097,-0.0000091135]],[36,3,0.0000031365,-0.000069622]],[12,0.908629417,[29,0.968354404,0.000024559,-0.00002889],0.000068673]],[20,0.876712322,[12,0.556291401,-0.000021431,0.000017161],-0.000049917]],[12,0.0603015088,[29,0.872611463,[6,0.769633532,[18,0.874371886,[31,0.621212125,0.000014539,-0.000015187],[36,3,-0.000012516,-0.000064444]],0.000025705],-0.000052641],[24,0.932432413,[22,0.778894484,[18,0.467005074,[34,0.0518559255,0.0000032101,-0.000045466],[36,3,6.0273e-7,-0.000018413]],[36,4,[34,0.0234590657,-0.0000034109,0.000027086],[1,0.568527937,-0.0000013099,0.000050828]]],[35,0.256281406,0.000089261,[12,0.714285731,[31,0.25252524,0.0000271,-0.000022239],[24,0.967741907,0.000007673,0.000049939]]]]],[19,0.907284796,[22,0.715736032,[34,0.0263215061,[15,0.934010148,[18,0.34031415,0.0000071835,-0.0000028944],[1,0.721088409,-0.0000067623,-0.000032299]],[9,0.258883238,[30,0.36125654,-0.000010151,-0.000061407],[6,0.27638191,0.000017995,-0.000016722]]],[34,-0.0434697755,[21,0.398989886,-0.000080122,0.000021655],[30,0.36125654,[1,0.568527937,8.6314e-7,0.00005843],[11,0.0606060624,-0.000022952,0.0000084321]]]],[34,-0.0350371189,0.000094644,[1,0.219354838,[30,0.331081092,-0.000052047,0.000015419],[9,0.452261299,[24,0.683098614,0.000011297,0.000068641],[32,0.939698517,0.000016582,-0.000042686]]]]],[3,0.972413778,[24,0.932432413,[22,0.527918756,[1,0.152631581,[20,0.816326559,-0.0000057817,-0.000049493],[20,0.597315431,-0.0000057338,0.0000036078]],[19,0.119718313,[30,0.908629417,-0.0000045668,-0.00004066],[1,0.0264900662,0.000028419,0.0000034745]]],[0,0.28061223,[31,0.527397275,0.000012763,-0.000036785],[0,0.748743713,[29,0.434343427,-0.000017017,0.000032862],[29,0.710659921,0.000075382,0.000014323]]]],[16,0.748743713,0.0000013169,-0.000048822]],[4,0.904109597,[2,0.681818187,[35,0.108843535,[29,0.341935486,-0.000087936,0.000008158],[4,0.467105269,[36,4,0.0000073845,-0.000015299],[34,-0.0434697755,-0.000043857,-0.000005349]]],[35,0.155000001,0.00004307,[34,0.0263215061,[15,0.812182724,0.0000082452,-0.000010248],[29,0.283870965,0.000074804,0.000017901]]]],[17,0.907284796,[19,0.939698517,[1,0.965517223,[2,0.874371886,-0.000016806,0.000014808],-0.000046155],0.000026619],[21,0.74242425,-0.0000068224,-0.000069309]]],[10,0.0264900662,[0,0.690355301,[30,0.303030312,-0.000070474,-0.000018548],0.0000061806],[17,0.969543159,[20,0.969696999,[19,0.18274112,[33,0.000309717318,0.0000032728,-0.000013907],[22,0.839195967,8.0807e-7,0.000011213]],[1,0.90476191,[0,0.218274117,0.000019548,-0.000016454],0.000071724]],[15,0.781725883,[1,0.344370872,-0.000021559,0.000012484],-0.000040259]]],[11,0.0304568522,[31,0.189473689,-0.000048403,[34,-0.0038747536,0.000011699,-0.000024058]],[17,0.283870965,[33,-0.0100578219,[29,0.5,[34,-0.0162159801,-0.000014672,0.000024801],[34,-0.0234674979,0.000089022,0.000030068]],[29,0.680203021,[22,0.622516572,0.0000027006,0.00001676],[8,0.787878811,-0.000016705,0.000025101]]],[12,0.967105269,[27,0.477157354,[33,-0.0276746545,-0.000052864,-0.0000046377],[34,0.0518559255,0.000002277,0.000053253]],[16,0.64974618,-0.000056114,-0.0000049107]]]],[11,0.0304568522,[35,0.324999988,0.000013731,[30,0.36125654,-0.000011082,-0.000047389]],[13,0.226130649,[35,0.256281406,[30,0.212121218,-0.000055817,[31,0.716129005,0.000011267,-0.000034994]],[27,0.65989846,[0,0.812903225,0.00001115,-0.000037244],0.000046256]],[1,0.314720809,[16,0.748743713,[18,0.648241222,-0.0000078471,-0.000030744],[22,0.715736032,-0.0000024663,0.000034391]],[15,0.127551019,[28,0.476510078,0.0000041616,0.000029941],[36,4,-0.0000031773,0.0000098074]]]]],[28,0.878787875,[19,0.64974618,[34,-0.0607080199,[33,-0.01974288,-0.000088534,0.0000056861],[34,0.0518559255,[36,3,-0.0000050545,0.0000066559],[21,0.368686855,-0.000062957,0.000011437]]],[34,-0.0607080199,0.00011594,[36,3,[34,-0.0284196716,0.000051388,0.00001056],[34,0.00860737171,-0.000031228,0.0000099527]]]],[36,4,[34,0.0263215061,[30,0.93589741,[16,0.936305761,-0.00001223,0.000037128],[35,0.443877548,-0.0000027431,-0.000074299]],-0.00005966],[33,0.00324085774,-0.000015199,0.000075754]]],[8,0.65989846,[36,4,[24,0.178571433,[34,-0.0350371189,-0.000074082,[0,0.778894484,-0.0000017654,-0.000035612]],[9,0.939698517,[21,0.808080792,-4.4603e-7,0.000021982],-0.000038604]],[31,0.158940405,[21,0.530201316,-0.000018072,-0.000079362],[28,0.0913705602,-0.000049288,[28,0.720812201,-0.0000089189,0.000013339]]]],[35,0.281407028,[37,0,[34,-0.0434697755,-0.000061685,[23,0.5,-0.000028738,0.0000049263]],0.000050347],[14,0.152317882,[34,0.0263215061,[18,0.743718565,0.000028193,-0.000010937],0.00008837],[35,0.773195863,[34,0.0423599929,0.0000092189,-0.000021127],[20,0.629441619,0.0000084773,-0.000057027]]]]],[22,0.969543159,[3,0.847715735,[36,4,[19,0.680203021,[35,0.230000004,-0.00002172,0.0000010692],[35,0.155000001,0.00007769,0.0000066678]],[3,0.25170067,[21,0.772020698,-0.000018113,-0.000070082],[0,0.601265848,-0.000010021,0.000021553]]],[35,0.67005074,[36,4,[20,0.471337587,-0.000033194,-0.0000039281],[35,0.493421048,-0.0000091906,0.000065332]],[20,0.755102038,-0.000011596,-0.00007255]]],[16,0.368686855,0.000064098,[19,0.811224461,0.000033021,-0.000029665]]],[29,0.025510205,[34,0.00359326391,-0.000057024,0.0000138],[3,0.0303030312,[29,0.246231154,-0.0000098791,0.000045612],[34,-0.00838821009,[6,0.304635763,[35,0.155000001,-0.000055285,-0.0000023709],[33,-0.0276746545,0.000045146,0.0000088985]],[6,0.304635763,[35,0.428571433,-0.0000058333,0.000016762],[32,0.588832498,5.5187e-7,-0.000013342]]]]],[17,0.371859282,[33,-0.0276746545,0.000046629,[4,0.0301507544,-0.00003569,[20,0.939393938,[20,0.876712322,0.0000055547,-0.000016568],0.000028656]]],[22,0.778894484,[18,0.940397322,[19,0.907284796,[8,0.0615384616,-0.000033167,-0.0000055487],[24,0.932432413,0.0000024962,0.000062603]],-0.000041834],[36,4,[31,0.964466989,[13,0.939597309,0.0000090891,-0.000027952],-0.000058292],[3,0.788079441,[4,0.407035172,-0.000016314,0.000017091],0.000075307]]]],[1,0.287671238,[33,-0.0149582196,[36,3,-0.0000028459,-0.000072585],[36,4,[13,0.783919573,[18,0.684563756,0.0000081307,-0.0000059246],[27,0.378787875,-0.000040386,-0.0000022534]],[32,0.5,[22,0.684931517,-0.00002101,0.000023375],-0.0000498]]],[36,4,[4,0.185929641,[33,0.00576347345,[15,0.5,-0.0000045769,0.000020946],[22,0.368686855,0.000054742,0.00001255]],[32,0.184713379,[24,0.210884348,-0.000055142,-0.000011467],[15,0.373417735,0.0000093112,-0.0000035465]]],[28,0.937172771,[22,0.461928934,[31,0.158940405,-0.000041188,0.0000016644],[1,0.411167502,-0.0000091536,0.00002486]],0.000061198]]],[17,0.937931061,[19,0.939698517,[18,0.214285716,[22,0.839195967,[34,0.0234590657,0.000011835,-0.000011777],-0.000031344],[19,0.248730958,[36,3,-0.000026093,0.0000057637],[22,0.969543159,-4.5378e-7,0.000029002]]],[35,0.281407028,0.000061651,[27,0.184931502,-0.000035214,[17,0.595959604,0.000044253,8.861e-7]]]],[31,0.934010148,[22,0.746192873,[25,0.629139066,[24,0.525252521,-0.000040367,0.000010595],-0.00004871],[35,0.478260875,-0.0000022729,0.000037747]],-0.000062571]],[32,0.0270270277,[21,0.685279191,-0.0000028492,[35,0.460000008,-0.000052257,-0.000012066]],[34,-0.0234674979,[6,0.396984935,[33,-0.0276746545,-0.000080193,[21,0.621212125,-0.00001927,0.000014192]],[33,-0.0276746545,0.000083067,[21,0.431472093,-0.000019654,0.00003705]]],[6,0.304635763,[34,0.0183922928,[14,0.585858583,-0.0000043343,0.000021001],[21,0.653266311,0.0000082955,0.000052009]],[32,0.527638197,[22,0.778894484,-0.0000024163,0.00001621],[21,0.208121821,0.0000046327,-0.000016308]]]]],[17,0.907284796,[20,0.939393938,[16,0.273333341,[33,0.012175587,[32,0.939698517,-0.0000043684,0.000028299],[20,0.629441619,-0.0000077308,-0.000055467]],[31,0.465753436,[23,0.216080397,-0.000011344,0.0000025733],[12,0.744897962,0.0000048855,0.000015473]]],[27,0.877551019,[36,3,[33,-0.000485068216,0.000062521,0.0000020968],-0.000036333],[10,0.717241406,0.000028263,0.000080373]]],[13,0.939597309,[36,2,[16,0.748743713,[5,0.715736032,0.000042225,-4.3344e-7],-0.000025724],[16,0.841059625,[5,0.868055582,-0.00003731,0.0000058632],0.000025653]],-0.000049349]],[28,0.937172771,[17,0.157360405,[33,-0.0120056281,[32,0.43225807,-0.000014245,0.000061231],[34,-0.0234674979,-0.00002056,[15,0.871621609,0.0000096442,-0.000015035]]],[23,0.78061223,[33,-0.0276746545,[29,0.402010053,-0.00011733,0.000033658],[20,0.939393938,-8.3205e-7,-0.000035012]],[21,0.120603018,[17,0.525252521,-0.0000037261,-0.000031381],[33,-0.01974288,0.000044047,0.0000062809]]]],[33,-0.00483904406,[28,0.969849229,-0.000020469,-0.000058221],[23,0.969543159,[20,0.78231293,[15,0.690355301,0.0000065204,0.000021434],[35,0.546052635,-0.000018892,-0.000063151]],0.000030576]]],[13,0.939597309,[16,0.874172211,[8,0.100000001,[16,0.153333336,-0.000053598,[31,0.089041099,0.000020238,-0.000013667]],[34,-0.0607080199,[20,0.597315431,-0.000062296,0.000050632],[22,0.527918756,-0.0000020525,0.0000046786]]],[29,0.624365509,[34,-0.0162159801,-0.000023462,[28,0.660256386,6.1564e-7,0.00004037]],[9,0.195945948,0.000058054,[14,0.807106614,0.000031651,-0.0000075691]]]],[28,0.904522598,[8,0.569230795,-0.0000046053,0.000034372],[12,0.556291401,-0.000075236,[10,0.407035172,-0.000054508,[14,0.941558421,-0.000018697,0.000035773]]]]],[18,0.684563756,[9,0.0273972601,[5,0.381909549,-0.000036697,-0.000010311],[19,0.428571433,[15,0.187817261,[23,0.751269042,0.000015729,-0.000011292],[9,0.817258894,-0.0000039046,0.0000093465]],[15,0.0608108118,[10,0.532994926,0.000043365,0.000013942],[10,0.903553307,0.0000064457,0.000022445]]]],[27,0.507614195,[30,0.616161644,[11,0.740259767,[20,0.563291132,-0.00003304,-0.0000032187],[29,0.434343427,-0.000061496,-0.000028971]],[9,0.0913705602,0.000039663,[2,0.28061223,0.0000048086,-0.000026826]]],[10,0.748743713,[29,0.117647059,0.000032165,[30,0.395939082,0.0000086863,-0.000015219]],[30,0.93589741,[9,0.939698517,0.000017615,-0.000024971],0.000043601]]]],[18,0.910344839,[19,0.878172576,[21,0.904522598,[10,0.903553307,[33,0.000309717318,0.0000052465,-0.0000041536],[33,0.0064696474,0.0000058912,0.000052635]],[10,0.346666664,0.000014996,[31,0.283783793,-0.000050793,-0.000021343]]],[1,0.219354838,[36,3,[29,0.559210539,0.000041924,-1.8442e-7],-0.000052832],[30,0.683417082,[30,0.49006623,0.000028663,-0.000011754],0.000054614]]],[31,0.964466989,[23,0.969543159,[36,3,[1,0.842639565,0.000015309,-0.000027082],[16,0.6875,-0.00007214,-0.000010537]],0.000045155],-0.000049328]],[12,0.0603015088,[8,0.939597309,[13,0.0331125818,0.000029773,[37,0,[16,0.336683422,-0.000010229,0.000017035],-0.000045215]],-0.000062422],[1,0.0264900662,-0.000027508,[14,0.152317882,[34,0.0345157124,[34,-0.0434697755,0.00004656,4.1579e-7],0.000063911],[15,0.657718122,[34,0.0345157124,0.0000041762,-0.000017317],[36,1,0.000011766,-0.000010604]]]]],[16,0.874172211,[27,0.411167502,[33,-0.0276746545,-0.000050364,[29,0.0558375642,[33,0.00161554618,-0.000041061,0.000002367],[28,0.0558375642,0.000022695,-0.0000038459]]],[11,0.870466292,[33,0.000309717318,[4,0.937931061,0.0000094407,-0.000028442],[28,0.247368425,0.000025548,-0.000011348]],[33,0.0064696474,[4,0.904109597,0.000013077,-0.000026034],[21,0.772020698,0.000025141,0.000095535]]]],[33,-0.0149582196,0.000041924,[13,0.939597309,[18,0.844594598,[31,0.221105531,-0.000021033,0.0000086675],[33,-0.00359914941,0.000049807,0.000018794]],[1,0.934210539,-3.2019e-8,-0.000050691]]]],[24,0.932432413,[15,0.690355301,[22,0.558441579,[34,0.0345157124,[25,0.0303030312,-0.000037047,0.000003246],[25,0.629139066,-0.00000819,-0.00005875]],[19,0.775510192,[34,-0.0434697755,-0.000043912,0.0000064062],[8,0.939597309,0.000037405,-0.000011414]]],[20,0.843434334,[34,-0.0434697755,-0.000035219,[16,0.591836751,-0.0000017096,0.000018594]],[4,0.34394905,-0.0000020447,[25,0.752631605,-0.000059172,-0.000018298]]]],[12,0.680555582,[4,0.843434334,[16,0.780645132,[15,0.217616573,-0.000036119,0.000012284],0.000046368],-0.000043297],[20,0.690355301,0.000018611,0.00007701]]],[22,0.746192873,[17,0.781725883,[30,0.0303030312,[4,0.313131303,-0.00005121,-0.0000021875],[33,0.000309717318,[14,0.462585032,-0.0000033608,0.000016162],[14,0.253246754,0.000016365,-0.0000093487]]],[13,0.939597309,[14,0.90625,[9,0.126903549,-0.000032421,-0.0000084238],[25,0.629139066,0.00005232,-0.000024224]],-0.000044908]],[19,0.213197976,[17,0.400000006,[19,0.119718313,[8,0.44559586,-0.0000096809,-0.0000015801],0.000019],[5,0.502538085,-0.0000065204,-0.000034128]],[8,0.969849229,[19,0.907284796,[13,0.972602725,0.00001417,-0.000022414],[25,0.43877551,0.000061657,0.0000038376]],[14,0.617346942,-0.000049586,0.000010207]]]],[19,0.18274112,[36,3,[35,0.196969703,-0.000074349,[33,0.00104125461,[23,0.590909064,0.0000095809,-0.000012462],[33,0.0143248113,-0.000027757,0.000012484]]],[35,0.460000008,[35,0.397350997,[36,4,-0.0000065674,0.000030629],0.000056008],[36,4,[15,0.532663345,0.000036272,-0.000012121],[1,0.445026189,-0.000034704,-0.0000025976]]]],[23,0.811224461,[8,0.031413611,[3,0.318181813,-0.000057616,-0.000005363],[18,0.910344839,[1,0.474999994,-0.000002165,0.0000059841],[33,0.00973484758,-0.0000053716,-0.000056584]]],[33,0.0064696474,[35,0.196969703,[32,0.527638197,0.0000064574,0.000078872],[8,0.912500024,0.000002143,-0.000043257]],[18,0.910344839,[25,0.255033553,0.00004492,6.2847e-7],0.000076351]]]],[18,0.910344839,[8,0.969849229,[13,0.157360405,[15,0.588832498,[5,0.0304568522,-0.000014014,0.000015797],[25,0.318749994,-1.7755e-7,-0.000029094]],[1,0.474999994,[33,-0.0276746545,-0.000055529,-0.000004611],[37,0,-6.4889e-7,0.000015113]]],[3,0.75879395,0.000003945,0.000050641]],[3,0.0303030312,0.000029484,[33,0.0107720494,[33,0.0064696474,[30,0.431472093,-0.000049809,-0.000011258],0.000029013],-0.000046116]]],[19,0.680203021,[36,3,[34,-0.0434697755,[11,0.647435904,[6,0.396984935,-0.000053748,0.000027186],-0.000070261],[13,0.695945919,[11,0.0964467004,-0.000019429,-0.0000013259],[15,0.373417735,-0.000031566,-0.0000094347]]],[34,-0.0607080199,-0.000043677,[34,-0.00606815191,[19,0.335483879,0.000040293,3.1854e-7],[10,0.258883238,-0.000014281,0.0000046435]]]],[34,-0.0434697755,[36,2,0.0001187,0.000031114],[34,-0.0162159801,[28,0.316129029,[36,2,-0.0000077801,-0.000086379],[34,-0.0234674979,0.000016504,-0.000019593]],[9,0.0645161271,[29,0.246231154,-0.00001275,0.000054353],[6,0.304635763,0.000015078,-0.0000015018]]]]],[19,0.617346942,[34,-0.0607080199,[33,-0.01974288,-0.00010166,0.000016864],[33,0.000309717318,[29,0.086666666,[33,-0.00576421525,-0.000044671,0.0000060321],[34,-0.0196481161,0.000025391,0.0000043626]],[14,0.121621624,[0,0.537688434,0.0000070095,0.000044172],[34,-0.0284196716,-0.000040647,-0.0000044918]]]],[34,-0.0607080199,0.000093558,[33,0.00104125461,[30,0.274111688,[34,-0.0196481161,-0.000053224,-0.000010316],[14,0.0561224483,-0.000040102,0.0000069503]],[33,0.00846681278,[22,0.622516572,0.000015297,0.000037388],[37,0,0.000016913,-0.000022096]]]]],[21,0.968152881,[9,0.817258894,[13,0.0609137043,[31,0.158940405,0.000042507,[21,0.772020698,0.00001546,-0.000027476]],[33,0.0221654978,[20,0.816326559,-0.0000036639,0.000007855],[15,0.657718122,0.0000055555,-0.000073852]]],[23,0.285714298,[33,0.000309717318,[1,0.540000021,-0.000026715,0.000025778],[11,0.773869336,0.000025152,0.000079318]],[31,0.221105531,-0.000038895,[36,4,-3.0744e-7,0.000027468]]]],[15,0.722222209,[20,0.908629417,-0.000011603,-0.000085476],0.000032674]],[12,0.0603015088,[16,0.64974618,[29,0.837563455,[29,0.150753766,-0.000021592,[17,0.25252524,0.000059337,0.0000062451]],-0.000037061],-0.000058961],[19,0.617346942,[34,-0.0607080199,[0,0.601265848,-0.0000060556,-0.000077556],[34,0.0518559255,[18,0.404040396,0.0000042809,-0.0000057474],[29,0.5,0.0000029299,-0.000055662]]],[34,-0.0607080199,0.000094781,[35,0.601010084,[5,0.939393938,0.0000022635,-0.000023321],[29,0.246231154,0.000042633,0.0000062193]]]]],[27,0.966887414,[22,0.969543159,[8,0.031413611,[13,0.783919573,[14,0.373737365,-0.000024522,0.000010896],-0.000049314],[18,0.972972989,[19,0.939698517,8.1423e-7,0.000022518],-0.000028658]],[24,0.434343427,0.0000034487,0.000047671]],[31,0.527397275,0.0000019999,[36,3,-0.000061119,-0.000011108]]]]}; });
__def("night", function (module, exports, require, __dirname) {
'use strict';
// 밤 단타(가상 장부, 주문 없음. 2027-01-02 사용자 "단타로 돈버는 방법을 찾을꺼야"). 시험 기록: docs/TOP5-LOG.md 2027-01-02.
//  - 15:05부터 시가총액 상위 종목의 한투 일봉을 하나씩 읽어(오늘 지금까지 포함) 특징을 만들고, 학습해 둔 모델(night-model.json)로 줄을 세운다.
//  - 상위 10종목을 그때 가격에 샀다고 적고, 다음 거래일 시가(동시호가)에 팔았다고 적는다. 후보 전체의 평균도 같이 적어 '시장이 오른 덕'을 뺀다.
//  - 이익은 시가에만 있었다(10시까지 들면 사라짐). 그래서 시가가 기준이고, 바꾸지 않는다.
// 심사(결과 보기 전 2027-01-02에 정함): 20번 뒤 비용을 빼고 플러스 + 후보 평균보다 비용 넘게 앞서면 통과(그때 모의 주문을 붙인다). 40번 뒤에도 아니면 탈락. 규칙을 바꾸면 새 id로.
const M = require('./market');

const ID = 'night-v1', PICKS = 10, COST = 0.0023;   // 비용: 수수료 0.015%×2 + 매도 세금 0.20%
const FROM = 15 * 60 + 5, TO = 15 * 60 + 19, MIN_ROWS = 62, NEED = 0.8;
const TRY1 = 20, TRY2 = 40, REST = 1.15;   // REST: 15시쯤까지의 거래량을 하루치로 어림(시험과 같은 값)
const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;

// 한 종목의 특징 33개(7·26번은 이 모델이 쓰지 않아 0). rows: 날짜순 [날짜, 시, 고, 저, 종, 거래량], 마지막이 오늘
function features(rows) {
  const q = rows.slice(-MIN_ROWS), i = q.length - 1;
  if (q.length < MIN_ROWS) return null;
  const o = q.map((r) => r[1]), hi = q.map((r) => r[2]), lo = q.map((r) => r[3]), cl = q.map((r) => r[4]), v = q.map((r) => r[4] * r[5]);
  const on = o.map((x, j) => (j ? x / cl[j - 1] - 1 : 0)), id = cl.map((x, j) => x / o[j] - 1), r = cl.map((x, j) => (j ? x / cl[j - 1] - 1 : 0));
  const S = (x, a, k) => { let z = 0; for (let j = 0; j < k; j++) z += x[a - j]; return z / k; };
  const X = (x, k) => Math.max(...x.slice(i - k + 1, i + 1)), D = (x, k) => { const m = S(x, i, k); let z = 0; for (let j = 0; j < k; j++) z += (x[i - j] - m) ** 2; return Math.sqrt(z / k); };
  const C = (k) => cl[i] / cl[i - k] - 1, rg = hi[i] - lo[i] || 1e-9;
  const f = [r[i], C(2), C(3), C(5), C(10), C(20), C(60), 0, on[i], S(on, i, 5), S(on, i, 20), S(on, i, 60), id[i], S(id, i, 5), S(id, i, 20), (cl[i] - lo[i]) / rg,
    (hi[i] - Math.max(o[i], cl[i])) / cl[i], (Math.min(o[i], cl[i]) - lo[i]) / cl[i], rg / cl[i], D(r, 20), D(r, 5), D(on, 20), v[i] / S(v, i - 1, 20), S(v, i, 5) / S(v, i, 60), Math.log(S(v, i, 20)),
    cl[i] / X(hi, 20), 0, cl[i] / S(cl, i, 5) - 1, cl[i] / S(cl, i, 20) - 1, cl[i] / S(cl, i, 60) - 1, v[i] / X(v, 60), on[i - 1], id[i - 1]];
  return f.every(Number.isFinite) ? f : null;
}
// 그날 후보끼리의 순위(0~1)로 바꾸고 시장 값 5개를 붙여 점수를 낸다. list: [{ code, f, q(코스닥이면 1) }], weekday 1~5
function score(list, weekday, model) {
  const L = list.length, x = list.map(() => new Array(38).fill(0)), m1 = avg(list.map((s) => s.f[0])), m5 = avg(list.map((s) => s.f[3])), br = list.filter((s) => s.f[0] > 0).length / L;
  for (let j = 0; j < 33; j++) list.map((_, i) => i).sort((a, b) => list[a].f[j] - list[b].f[j]).forEach((i, p) => { x[i][j] = p / (L - 1); });
  return list.map((s, i) => {
    x[i].splice(33, 5, m1, m5, br, weekday, s.q);
    // 나무: [특징, 경계, 왼쪽, 오른쪽] 또는 끝값(숫자)
    let sum = 0; for (let t of model.trees) { while (typeof t !== 'number') t = Math.fround(x[i][t[0]]) <= t[1] ? t[2] : t[3]; sum += t; }
    return { ...s, score: sum };
  });
}
const pool = (universe, n) => [...universe].filter((x) => /0$/.test(x[0]) && !/스팩|리츠/.test(x[1])).sort((a, b) => b[3] - a[3]).slice(0, n);

class NightBook {
  // candles(code): 한투 일봉 [날짜8, 시, 고, 저, 종, 거래량] 날짜순(오늘 포함), quote(code): { c, o }, isOpen(day): 오늘 장이 열렸나(쉬는 날은 아무것도 안 한다)
  constructor({ universe, candles, quote, isOpen = () => true, model, state, save, now = Date.now }) {
    Object.assign(this, { universe, candles, quote, isOpen, model, now });
    this.save = (s) => { if (!this.off) save(s); };   // 다시 연결하면 옛 장부는 손을 뗀다
    this.s = state?.v === 1 && state.id === ID ? state : { v: 1, id: ID, scan: null, books: [], days: [], verdict: null };
  }
  stop() { this.off = true; }
  // 오래 걸리므로(종목마다 1초 남짓) 기다리지 않고 뒤에서 돈다. 한 번에 하나씩만 물어 다른 주문·조회가 사이에 들어올 수 있게 한다
  tick() { return this.busy ||= this.#tick().catch((e) => { this.error = e.message; console.error('밤 단타:', e.message); }).finally(() => { this.busy = null; }); }
  async #tick() {
    const now = this.now(), day = M.dayKst(now), m = M.minuteKst(now), s = this.s, o = s.books.at(-1);
    if (this.off || !this.isOpen(day)) return;
    if (o && o.day < day && !o.peek && m >= 555 + M.lateOf(day) && m < FROM && now - (this.peekAt || 0) > 60e3) { this.peekAt = now; await this.#peek(o, day); }
    if (m >= FROM && m <= TO && s.scan !== day) await this.#scan(day);
  }
  // 아침에 미리 보여 주는 값(잠정. 단타가 사고 난 뒤 09:15부터). 확정은 오후에 일봉의 시가로 한다
  async #peek(o, day) {
    const sell = {};
    for (const p of o.picks) { if (this.off) return; try { const q = await this.quote(p.code); if (q?.o > 0) sell[p.code] = q.o; } catch { return; } }
    o.peek = { day, sell }; this.save(this.s);
  }
  async #scan(day) {
    const s = this.s, d8 = day.replace(/-/g, ''), pick = pool(this.universe(), this.model.u), info = new Map(pick.map((x) => [x[0], x])), rows = new Map(), late = () => M.dayKst(this.now()) !== day || M.minuteKst(this.now()) > TO;
    this.error = null; this.seen = 0; this.total = 0;
    // 오늘 후보 + 아직 채점 안 한 날의 후보(그날 뒤에 순위에서 빠졌어도). 못 읽은 것은 끝에 한 번 더
    let todo = [...new Set([...info.keys(), ...s.books.flatMap((b) => Object.keys(b.px))])];
    this.total = todo.length;
    for (let round = 0; round < 2; round++) {
      const miss = [];
      for (const code of todo) { if (this.off || late()) break; this.seen++; try { rows.set(code, (await this.candles(code)).filter((r) => r[1] > 0 && r[4] > 0 && r[5] > 0)); } catch { miss.push(code); } }
      todo = miss;
    }
    if (this.off) return;
    for (const b of [...s.books]) if (!this.#settle(b, rows, d8)) break;   // 산 날 순서대로. 앞선 밤이 덜 끝났으면 뒤도 기다린다(잘된 밤만 먼저 세지 않게)
    const list = [];
    for (const [code, x] of info) {
      const r = rows.get(code), last = r?.at(-1); if (last?.[0] !== d8) continue;
      const f = features([...r.slice(0, -1), [...last.slice(0, 5), last[5] * REST]]);
      if (f) list.push({ code, name: x[1], f, q: x[2] === 'Q' ? 1 : 0, c: last[4], ref: r.at(-2)[4] });
    }
    if (list.length < this.model.u * NEED) { this.error = `종목 ${pick.length}개 중 ${list.length}개만 읽어 오늘은 못 골랐어요.`; this.save(s); return; }   // 시간이 남았으면 다음 차례에 다시
    list.sort((a, b) => (a.code < b.code ? -1 : 1));
    const best = [];
    for (const p of score(list, M.weekday(day), this.model).filter((x) => x.f[0] < 0.28).sort((a, b) => b.score - a.score)) {
      if (this.off || late() || best.length === PICKS) break;
      for (let i = 0; i < 2 && !(p.buy > 0); i++) p.buy = (await this.quote(p.code).catch(() => null))?.c;   // 훑는 데 몇 분 걸렸으니, 고른 뒤의 가격으로 산다
      p.buy ||= p.c;   // 두 번 못 받으면 훑을 때 가격으로(한 종목 때문에 5분을 버리지 않게)
      if (p.buy / p.ref - 1 < 0.28) best.push(p);   // 상한가 근처는 살 수 없다
    }
    if (this.off) return;
    if (late() || best.length < PICKS) { this.error = '고른 뒤 가격을 제때 못 받아 오늘은 기록하지 않았어요.'; return; }
    s.scan = day;
    s.books.push({ day, at: M.isoKst(this.now()), px: Object.fromEntries(list.map((x) => [x.code, [x.c, x.ref]])), picks: best.map(({ code, name, buy, score: z }) => ({ code, name, buy, score: +z.toFixed(5) })) });
    this.save(s);
  }
  // 산 날 뒤 처음 거래된 날의 시가로 확정(거래가 멈췄으면 풀릴 때까지 기다린다). 끝냈으면 true
  #settle(b, rows, today) {
    const s = this.s, d8 = b.day.replace(/-/g, ''), age = (Date.parse(this.#date(today)) - Date.parse(b.day)) / 864e5;
    if (age > 90) { s.books = s.books.filter((x) => x !== b); this.save(s); return true; }   // 너무 오래 꺼져 있어 일봉으로 못 잰다: 버린다
    const ret = (code, px) => {   // 산 뒤 주식 수가 바뀌었으면 산 날 '전날 종가'도 함께 고쳐져 있다. 그 비율만큼 산 가격을 고친다
      const r = rows.get(code), x = r?.find((y) => y[0] > d8), ref = r?.findLast((y) => y[0] < d8);
      return x && ref ? { day: x[0], r: x[1] / (px * ref[4] / b.px[code][1]) - 1 } : null;
    };
    const lost = (c) => (age > 30 && rows.get(c)?.length ? { day: today, r: -1 } : null), got = b.picks.map((p) => ret(p.code, p.buy) || lost(p.code)), same = b.picks.map((p) => ret(p.code, b.px[p.code][0]) || lost(p.code));   // 한 달 넘게 거래가 멈춰 못 팔면 모두 잃은 것으로 센다(못 읽은 것은 기다린다)
    const base = Object.entries(b.px).map(([c, p]) => ret(c, p[0])).filter(Boolean);
    if (got.includes(null) || base.length < this.model.u * NEED) return false;
    const r = avg(got.map((x) => x.r)), bs = avg(base.map((x) => x.r));
    s.books = s.books.filter((x) => x !== b);
    // over: 후보 평균과 같은 때(훑을 때)의 가격끼리 견준 차이
    s.days = [...s.days, { day: b.day, sold: this.#date(got.map((x) => x.day).sort().at(-1)), r, base: bs, over: avg(same.map((x) => x.r)) - bs, picks: b.picks.map((p, i) => ({ ...p, r: got[i].r })) }].slice(-250);
    s.n = (s.n || 0) + 1;
    if (!s.verdict && (s.n === TRY1 || s.n === TRY2)) {   // 딱 두 번만 심사한다(자주 보면 운으로 통과한다)
      const ok = avg(s.days.map((x) => x.r)) > COST && avg(s.days.map((x) => x.over)) > COST;
      if (ok || s.n === TRY2) { s.verdict = ok ? 'pass' : 'fail'; s.judged = s.n; }
    }
    this.save(s);
    return true;
  }
  #date(d) { return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`; }
  view() {
    const s = this.s, d = s.days, n = s.n || 0, m = M.minuteKst(this.now()), o = s.books.at(-1), last = d.at(-1);
    const open = o ? { day: o.day, at: o.at, sold: o.peek?.day || null, final: false, picks: o.picks.map((p) => { const r = o.peek?.sell[p.code] / p.buy - 1; return { ...p, r: Math.abs(r) < 0.31 ? r : null }; }) } : last ? { day: last.day, sold: last.sold, final: true, picks: last.picks } : null;
    return { id: ID, cost: COST, n, need: s.judged || (n < TRY1 ? TRY1 : TRY2), avg: d.length ? avg(d.map((x) => x.r)) : null, over: d.length ? avg(d.map((x) => x.over)) : null, judge: s.verdict || (n < TRY1 ? 'wait' : 'more'),
      scanning: !!this.busy && m >= FROM && m <= TO, at: this.seen || 0, total: this.total || 0, error: this.error || null, open, days: d.slice(-20).reverse().map(({ picks, ...x }) => x) };
  }
}
module.exports = { NightBook, features, score, pool, ID, COST, MIN_ROWS };

});
__def("paper", function (module, exports, require, __dirname) {
'use strict';
// 앱 안의 가상 계좌. 모의투자를 주지 않는 증권사(KB증권)에서, 실제 시세를 보고 앱이 체결을 흉내 낸다. 실제 주문은 어디에도 나가지 않는다.
// Kis(server/kis.js)와 같은 함수 이름이라 엔진·주문 데스크는 그대로 쓴다. feed: { login, quote, todayMinutes, daily }
//  · 살 때는 매도 1호가, 팔 때는 매수 1호가가 지정가 안에 들어오면 전량 체결로 본다. 걸어 둔 뒤에 닿으면 지정가로 체결한다.
//  · 호가 수량·부분 체결·분배금·액면분할은 흉내 내지 않는다(실제보다 조금 좋게 나올 수 있다).
const M = require('./market');
const FEE = 0.00015, TAX = 0.002, OPEN = 540, CLOSE = 930;
const definite = (msg) => Object.assign(new Error(msg), { definite: true });

class PaperBroker {
  // etf(code): 매도 때 거래세가 없는 종목인지
  constructor({ feed, state, save, cash = 1e7, etf = () => false, names = () => null, now = Date.now }) {
    Object.assign(this, { feed, save, etf, names, now });
    this.s = state && state.v === 1 ? state : { v: 1, start: cash, cash, pos: {}, orders: [], seq: 0 };
    if (this.s !== state) save(this.s);
    this.sent = new Map(); this.seen = new Map();   // seen: 마지막으로 본 가격
  }
  login() { return this.feed.login(); }
  todayMinutes(...a) { return this.feed.todayMinutes(...a); }
  daily(...a) { return this.feed.daily(...a); }
  async quote(code, rank) {
    const q = await this.feed.quote(code, rank);
    this.seen.set(code, { c: q.c, at: this.now() });
    this.#match(code, q);
    return q;
  }
  async price(code) { return (await this.quote(code)).c; }
  #day() { return M.dayKst(this.now()); }
  #session() { const m = M.minuteKst(this.now()), w = M.weekday(this.#day()); return w >= 1 && w <= 5 && m >= OPEN + M.lateOf(this.#day()) && m < CLOSE; }
  #open(code) { const day = this.#day(); return this.s.orders.filter((o) => o.day === day && o.open && (!code || o.code === code)); }
  #match(code, q) {
    if (!this.#session()) return;
    let hit = false;
    for (const o of this.#open(code)) {
      const px = o.side === 'buy' ? q.ask || q.c : q.bid || q.c, ok = o.side === 'buy' ? px <= o.price : px >= o.price;
      if (ok) { this.#fill(o, o.looked ? o.price : px); hit = true; } else if (!o.looked) { o.looked = true; hit = true; }
    }
    if (hit) this.save(this.s);
  }
  #fill(o, px) {
    const s = this.s, amt = px * o.qty, p = s.pos[o.code] ||= { qty: 0, cost: 0 };
    if (o.side === 'buy') { p.qty += o.qty; p.cost += amt; s.cash -= amt * (1 + FEE); }
    else { p.cost -= p.cost / p.qty * o.qty; p.qty -= o.qty; s.cash += amt * (1 - FEE - (this.etf(o.code) ? 0 : TAX)); }
    if (p.qty <= 0) delete s.pos[o.code];
    Object.assign(o, { open: false, filled: o.qty, avg: px });
  }
  // 지금 가격으로 다시 본다. 못 받으면 마지막 값으로 둔다
  async #refresh(codes, ms, rank) { for (const c of codes) if (!(this.now() - this.seen.get(c)?.at < ms)) await this.quote(c, rank); }
  async balance({ urgent = 0 } = {}) {
    const codes = Object.keys(this.s.pos);
    await this.#refresh(codes, 20e3, urgent);
    const holdings = Object.entries(this.s.pos).map(([code, p]) => ({ code, name: this.names(code) || code, qty: p.qty, avgPrice: p.cost / p.qty, price: this.seen.get(code)?.c || p.cost / p.qty }));
    return { cash: Math.round(this.s.cash), total: Math.round(this.s.cash + holdings.reduce((a, h) => a + h.qty * h.price, 0)), holdings };
  }
  async orders(day, { urgent = 0 } = {}) {
    if (day === this.#day() && this.#session()) await this.#refresh(new Set(this.#open().map((o) => o.code)), 2e3, urgent);
    return this.s.orders.filter((o) => o.day === day).map((o) => { const open = o.open && day === this.#day(); return { id: o.id, orig: o.orig || '', rawId: o.id, branch: 'paper', code: o.code, side: o.side, qty: o.qty, filled: o.filled, avgPrice: o.avg || 0, remain: open ? o.qty : 0, open, at: o.at }; });
  }
  #free(code) { return (this.s.pos[code]?.qty || 0) - this.#open(code).filter((o) => o.side === 'sell').reduce((a, o) => a + o.qty, 0); }
  #cash() { return this.s.cash - this.#open().filter((o) => o.side === 'buy').reduce((a, o) => a + o.qty * o.price * (1 + FEE), 0); }
  #add(o) {
    const s = this.s, day = this.#day(), at = M.isoKst(this.now());
    const x = { ...o, id: String(++s.seq), day, at, filled: 0, avg: 0, open: true };
    s.orders = [...s.orders.filter((y) => y.day >= M.addDays(day, -5)), x];
    this.sent.set(x.id, { rawId: x.id, branch: 'paper' }); if (this.sent.size > 300) this.sent.delete(this.sent.keys().next().value);
    this.save(s);
    return x;
  }
  async #look(o, rank) { try { await this.quote(o.code, rank); } catch { /* 다음 조회 때 체결을 본다 */ } return o.id; }
  async order({ side, code, qty, price }, guard, rank = 0) {
    if (!Number.isInteger(qty) || qty <= 0 || !Number.isInteger(price) || price <= 0) throw definite('잘못된 주문');
    if (guard && !guard()) throw definite('정지되어 주문을 보내지 않았습니다.');
    if (!this.#session()) throw definite('장 시간이 아닙니다.');
    if (side === 'sell' && this.#free(code) < qty) throw definite('가상 계좌에 팔 수 있는 수량이 부족합니다.');
    if (side === 'buy' && this.#cash() < qty * price * (1 + FEE)) throw definite('가상 계좌의 현금이 부족합니다.');
    return this.#look(this.#add({ side, code, qty, price }), rank);
  }
  #find(o) { const x = this.#open().find((y) => y.id === o.rawId); if (!x) throw definite('정정·취소할 수량이 없습니다.'); return x; }
  async amend(o, price, guard, rank = 0) {
    if (!Number.isInteger(price) || price <= 0) throw definite('잘못된 주문');
    if (guard && !guard()) throw definite('정지되어 주문을 보내지 않았습니다.');
    const x = this.#find(o); x.open = false;
    return this.#look(this.#add({ side: x.side, code: x.code, qty: x.qty, price, orig: x.id }), rank);
  }
  async cancel(o) { this.#find(o).open = false; this.save(this.s); }
}
module.exports = { PaperBroker };

});
__def("report", function (module, exports, require, __dirname) {
'use strict';
const { longDay, sameUnits } = require('./versus');
const X = require('./exits');
const { verOf, wayOf, whenOf, hhmm } = require('./day-rules');
const FEE = 0.00015, TAX = 0.002;   // desk.js와 같은 값: 살 때·팔 때 수수료, 팔 때 거래세
// 장 마감 뒤 하루 매매 리포트. 폰 엔진이 각 모듈의 view()를 모아 한 번 만든다(읽기 전용, 매매에 영향 없음).
// v2(2026-12-28 사용자가 고른 A안): 장타·단타로 나눈 손익, '왜 이런 결과가 나왔나'(기록으로만 쓴 문장), 단타 누적 성적.
const hm = (t) => (t ? `${t.slice(0, 2)}:${t.slice(2, 4)}` : '');
const swon = (x) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(Math.round(x)).toLocaleString('ko-KR')}원`;
const eun = (w) => { const c = w.charCodeAt(w.length - 1); return c >= 0xac00 && c <= 0xd7a3 ? ((c - 0xac00) % 28 ? '은' : '는') : '은(는)'; };

const yeyo = (w) => (eun(w) === '은' ? '이에요' : '예요');

// 단타 누적 성적: 실제로 산 것만, 체결가 기준(수수료·세금 전)
function tally(days, today) {
  const r = [...days.flatMap((d) => (d.trades || []).filter((p) => p.real && !p.missed && Number.isFinite(p.r)).map((p) => p.r)), ...today];
  if (!r.length) return null;
  const up = r.filter((x) => x > 0), dn = r.filter((x) => x < 0), avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  return { days: days.filter((d) => (d.trades || []).some((p) => p.real && !p.missed)).length + (today.length ? 1 : 0), n: r.length, win: up.length, up: avg(up), down: avg(dn), avg: avg(r) };
}
// 화면용 규칙의 시각('09:30')을 분으로. r2(09:10 시작)는 옛 기본값이라 따로 치지 않는다
const toMin = (t) => (typeof t === 'string' ? +t.slice(0, 2) * 60 + +t.slice(3, 5) : t ?? undefined);
const ruleMin = (r) => ({ src: r?.src, from: r?.from === '09:10' && verOf(r) !== 'r3' ? undefined : toMin(r?.from), to: toMin(r?.to), exit: toMin(r?.exit) });
const pct = (x) => (x == null ? '—' : `${x >= 0 ? '+' : '−'}${(Math.abs(x) * 100).toFixed(2)}%`);

// 단타 리포트 버튼: 단타 정리 시각(기본 11:00)부터 한 번, 14:00부터 한 번 더. 16:00에는 앱이 마무리 리포트로 바꾼다.
// 돌려주는 것: null(장이 쉬거나 마무리됨) 또는 { part, can, text }
function reportSlot({ m, open, old, flat, exit = 660 }) {
  if (!open || m >= 16 * 60 || (old && !old.part)) return null;
  if (m < exit) return { part: 1, can: false, text: `${hhmm(exit)}에 단타를 정리하면 쓸 수 있어요` };
  if (!flat && m < exit + 10) return { part: 1, can: false, text: '단타를 파는 중이에요' };
  if (m >= 14 * 60) return old?.part === 2 ? { part: 2, can: false, text: '16:00에 자동으로 마무리해요' } : { part: 2, can: true, text: old ? '지금까지로 다시 쓰기' : '단타 리포트 쓰기' };
  if (old) return { part: 1, can: false, text: '14:00에 한 번 더 쓸 수 있어요' };
  return { part: 1, can: true, text: '단타 리포트 쓰기' };
}

// part: 장중에 버튼으로 쓴 것(1 = 11시, 2 = 14시). bars: 산 종목의 오늘 1분봉(판 뒤 돌아보기). past: 지난 리포트(여러 날 비교). prev: 오늘 먼저 쓴 리포트(분봉을 못 받으면 그때 돌아본 것을 이어 쓴다)
// 단타·직접 매매의 손익과 수익률은 수수료·세금을 빼기 전 값이고, 수수료·세금은 fee에 따로 적는다(2026-12-29 사용자 결정).
function buildReport({ day, at, core, focus, names = () => null, brief, briefScore, part = null, bars = {}, past = [], prev = null }) {
  const notes = [];
  // 계좌: 오늘 기록 vs 직전 기록(입출금은 nav로 뺀다)
  const h = core?.equityHistory || [], t = h.at(-1), y = h.at(-2);
  const v = (e) => e.nav ?? e.equity;
  const today = t?.date === day && y ? v(t) / v(y) - 1 : null;
  const k200 = t?.date === day && y?.bm && t.bm ? t.bm['069500'] / y.bm['069500'] - 1 : null;
  const spc = t?.bm?.['360750'] > 0 && y?.bm?.['360750'] > 0 ? '360750' : '143850';   // 장타로 들고 있는 종목 기준(옛 기록에는 환헤지 종목 값만 있다)
  const sp = t?.date === day && y?.bm && t.bm ? t.bm[spc] / y.bm[spc] - 1 : null;
  const todayWon = today != null && sameUnits(t, y) ? Math.round(t.equity - y.equity) : null;   // 돈을 넣거나 뺀 날은 금액을 내지 않는다
  const account = { todayWon, equity: core?.equity ?? null, cash: core?.cash ?? null, today, k200, sp, total: core?.totalReturn ?? null, drawdown: core?.drawdown ?? null };
  if (today == null) notes.push('오늘 계좌 기록이 없어 하루 수익률을 계산하지 못했어요.');
  else if (k200 != null) notes.push(`계좌 ${pct(today)} vs KODEX 200 ${pct(k200)}${sp != null ? ` · 미국 ${pct(sp)}` : ''}.`);
  if (account.cash != null && account.equity > 0) {
    const c = account.cash / account.equity;
    if (c > 0.2) notes.push(`현금이 ${(c * 100).toFixed(0)}%로 많아요. 주문이 덜 체결됐는지 확인해 보세요.`);
  }

  const trades = (core?.trades || []).filter((x) => String(x.at).startsWith(day))
    .map((x) => ({ at: String(x.at).slice(11, 16), name: x.name || x.code, side: x.side, qty: x.qty, price: x.price, ...(/긴급정지|손실 한도/.test(x.reason || '') && { stop: x.reason }) }));
  const holdings = (core?.holdings || []).map((x) => ({ name: x.name, weight: x.weight, pnlRate: x.pnlRate }));

  const sleeve = (x) => {   // 몫 하루 수익률과 오늘 체결
    const td = x?.today?.day === day ? x.today : null, cap = td ? (td.start || 0) + (td.in || 0) : 0, net = cap > 0 && Number.isFinite(td.end) ? td.end - cap : null, mine = (x?.fills || []).filter((f) => f.day === day);
    const fee = mine.reduce((a, f) => a + (f.qty || 0) * (f.avg || f.price || 0) * (f.side === 'buy' ? FEE : FEE + TAX), 0), won = net == null ? null : net + fee;
    return { ret: td && Number.isFinite(td.ret) ? td.ret + (cap > 0 ? fee / cap : 0) : won != null ? won / cap : null, won: won == null ? null : Math.round(won), fee: Math.round(fee),
      fills: mine.map((f) => ({ at: String(f.at).slice(11, 16), code: f.code, name: names(f.code) || focus?.book?.names?.[f.code] || f.code, side: f.side, qty: f.qty, price: f.price, pnl: f.pnl ?? null, gross: f.gross ?? null })).reverse() };
  };

  // 단타 top5 모의 주문: 오늘 고른 5종목과 결과(장부 기준가), 실제 체결
  let top5 = null;
  const fb = focus?.book, fx = focus?.exec;
  if (fb && fb.day === day) {
    const mine = sleeve(fx?.off ? null : fx), bought0 = new Set(mine.fills.filter((f) => f.side === 'buy').map((f) => f.code));
    // 판 뒤 돌아보기: 실제로 산·판 시각과 가격으로
    const look = (code, p) => {
      const b = bars[code] || [], of = (side) => mine.fills.filter((f) => f.side === side && f.code === code), buy = of('buy')[0], sell = of('sell').at(-1);
      const x = { inT: buy?.at.replace(':', '') || p.t, entry: buy?.price || p.entry, outT: sell?.at.replace(':', '') || p.exitT, exit: sell?.price || p.exit };
      if (!x.inT || !x.outT || !X.whole(b.filter((q) => q.t > x.inT), x.inT, x.outT)) return null;
      const ru = fb.rules || {}, ru0 = ruleMin(ru), study = X.study(b, x);
      return { study, line: X.line(study, p.why), sim: X.replays(b, x, code === fb.codes[0] ? ru.tp1 ?? 0.03 : ru.tp ?? 0.03, Math.abs(ru.sl ?? 0.02), hhmm(whenOf(ru0).exit).replace(':', '')) };
    };
    const keep = (code, z) => { const o = prev?.top5?.picks?.find((q) => q.code === code); const s = (z?.study.nowT || '') >= (o?.study?.nowT || '') ? z || o : o;   // 판 뒤를 더 길게 본 쪽
      return { ...(s?.study && { study: s.study, line: s.line }), sim: z?.sim ?? o?.sim ?? null }; };
    const picks = (fb.codes || []).map((code) => {
      const p = fb.pos?.[code], got = p && !p.missed && (p.real || bought0.has(code));
      const a = fb.alt?.[code], vr = (v) => (v ? (v.exit ? v.r : (v.last ?? v.entry) / v.entry - 1) : null);
      return { code, name: fb.names?.[code] || code, from: fb.from?.[code] || null, state: !p ? '안 삼' : got ? p.why || '보유' : '못 삼', t: p?.t || null, exitT: p?.exitT || null, r: !got ? null : fx?.gains?.[code] ? fx.gains[code].r : p.exit ? p.r : (p.last ?? p.entry) / p.entry - 1, won: got ? fx?.gains?.[code]?.won ?? null : null, missed: p && !got ? p.missed || '주문이 체결되지 않았어요' : null,
        ...(got && p.exit > 0 && keep(code, look(code, p))),
        alt: a ? { plain: vr(a.plain), rb: vr(a.rb), rbT: a.rb?.t || null } : null };
    });
    const way = fb.rules?.way ?? wayOf(ruleMin(fb.rules));   // 장이 늦게 열린 날도 규칙은 같으니 정한 시각으로 묶는다
    top5 = { rule: [...(fb.rules?.id ? [verOf(fb.rules)] : []), fb.rules?.tp1 ?? 0.03, fb.rules?.tp ?? 0.03, Math.abs(fb.rules?.sl ?? 0.02), ...(way ? [way] : [])].join('/'), end: hhmm(whenOf(ruleMin(fb.rules)).exit).replace(':', ''), basis: fb.sector || null, note: fb.note || null, ...mine, picks, held: (fx?.held || []).length, error: fx?.error || null, halted: fx?.halted || null };
    const bought = picks.filter((p) => p.t && !p.missed), win = bought.filter((p) => p.r > 0).length;
    notes.push(bought.length ? `단타: ${bought.length}종목 매수, ${win}개 이익 · 몫 ${pct(top5.ret)}.` : picks.some((p) => p.missed) ? '단타: 신호는 났지만 주문이 체결되지 않아 못 샀어요.' : `단타: ${fb.codes?.length ? '오르는 종목이 없어 사지 않았어요.' : fb.note || '오늘 고른 종목이 없어요.'}`);
    if (top5.error) notes.push(`단타 주문 오류: ${top5.error}`);
    if (top5.halted) notes.push('단타 몫이 멈춰 있어요.');
    if (top5.held) notes.push(`단타가 ${part ? `${fb.rules?.exit || '11:00'}이 지났는데도` : '장 마감 뒤에도'} 종목을 들고 있어요. 확인이 필요해요.`);
  }

  // 직접 매매: 오늘 체결이나 보유가 있을 때만
  let direct = null;
  const dx = focus?.exec?.direct;
  if (dx) {
    const d = sleeve(dx), sold = d.fills.filter((f) => f.gross != null);
    if (d.fills.length || dx.held?.length) direct = { ...d, pnl: sold.length ? sold.reduce((a, f) => a + f.gross, 0) : null, held: (dx.held || []).map((h) => ({ code: h.code, name: h.name, qty: h.qty, r: h.avgPrice > 0 ? h.price / h.avgPrice - 1 : null })) };
  }

  // 장타 = 계좌 전체 − 단타 − 직접 매매. 입출금한 날은 나눠 낼 수 없어 비워 둔다
  const long = t?.date === day ? longDay(h, [fx?.off ? null : fx?.today, dx?.today]) : null;

  // 왜 이런 결과가 나왔나: 기록에 있는 사실만 문장으로. won이 있으면 화면이 금액에 색을 입힌다
  const why = [], say = (text, won) => why.push(won == null ? { text } : { text, won });
  if (top5) {
    const b = top5.picks.filter((p) => p.r != null), w = b.filter((p) => p.r > 0).length, out = top5.picks.filter((p) => p.r == null);
    if (b.length) say(`${b.length}종목을 사서 ${w === b.length ? (w === 1 ? '이익이에요' : `${w}개 모두 이익이에요`) : w ? `${w}개는 이익, ${b.length - w}개는 이익을 못 냈어요` : '모두 이익을 못 냈어요'}.`);
    else say(out.some((p) => p.missed) ? '신호는 났지만 주문이 체결되지 않아 단타를 못 샀어요.' : top5.picks.length ? `${fb.rules?.from || '09:10'}~${fb.rules?.to || '09:30'}에 오르는 종목이 없어 단타를 사지 않았어요.` : top5.note || '오늘 고른 단타 종목이 없어요.');
    const how = (p) => `${hm(p.exitT)}에 ${p.state === '익절' ? '익절로' : p.state === '손절' ? '손절로' : p.state === '시간' ? '시간이 끝나 팔아' : `${p.state}로`}`;
    const by = b.filter((p) => p.won != null).sort((x, z) => z.won - x.won), best = by[0], worst = by.at(-1);
    if (best?.won > 0) say(`가장 크게 번 건 ${best.name}${yeyo(best.name)}. ${best.exitT ? how(best) : '아직 들고 있고'}`, best.won);
    if (worst?.won < 0) say(`가장 크게 잃은 건 ${worst.name}${yeyo(worst.name)}. ${worst.exitT ? how(worst) : '아직 들고 있고'}`, worst.won);
    const late = b.filter((p) => p.state === '시간' && p !== (best?.won > 0 ? best : null) && p !== (worst?.won < 0 ? worst : null)).map((p) => p.name);
    if (late.length) say(`${late.join('·')}${eun(late.at(-1))} ${fb.rules?.exit || '11:00'}에 시간이 끝나 팔았어요.`);
    const sold = part === 1 ? [] : b.filter((p) => p.study?.nowT);   // 11시에는 판 지 얼마 안 돼 아직 말하지 않는다
    if (sold.length) say(`판 뒤 ${hm(sold[0].study.nowT)}까지 그 종목${sold.length > 1 ? '들은 평균' : '은'} ${pct(sold.reduce((a, p) => a + p.study.now, 0) / sold.length)} 움직였어요.`);
    const alt = out.filter((p) => p.alt?.plain != null);
    if (alt.length) say(`안 산 ${alt.map((p) => p.name).join('·')}${eun(alt.at(-1).name)} ${hhmm(whenOf(ruleMin(fb.rules)).to + 1)}에 샀다면 ${alt.length > 1 ? '평균 ' : ''}${pct(alt.reduce((a, p) => a + p.alt.plain, 0) / alt.length)}였어요(세금 전).`);
  }
  const stopped = trades.find((x) => x.stop)?.stop;
  if (stopped) say(`장타는 ${stopped}${stopped === '손실 한도' ? '에 닿아' : '로'} 모두 팔았어요.`);
  else if (trades.length) say(`장타는 비중을 맞추느라 ${trades.length}번 사고팔았어요.`);
  if (long?.ret != null) say(Math.abs(long.ret) < 5e-5 ? '장타는 거의 그대로였어요.' : !trades.length && sp * long.ret > 0 ? `장타는 ${pct(long.ret)}였어요. 같은 날 미국 S&P500 ETF는 ${pct(sp)}였어요.` : `장타는 ${pct(long.ret)}였어요.`);
  if (k200 != null && top5?.ret != null && top5.picks.some((p) => p.r != null)) say(`같은 날 국내 시장(KODEX 200)은 ${pct(k200)}, 단타는 ${pct(top5.ret)}였어요.`);
  const record = fb ? tally((fb.days || []).filter((d) => d.day < day), top5 ? top5.picks.filter((p) => p.r != null && p.state !== '보유').map((p) => p.r) : []) : null;

  // 모닝 브리프 채점
  const b = brief?.day === day ? { title: brief.headline || null, score: briefScore?.day === day ? briefScore : null } : null;
  if (b?.score?.calls) notes.push(`모닝 브리프 업종 예측 ${b.score.hits}/${b.score.calls} 적중.`);

  const now = { day, top5 }, compare = top5 ? X.compare([now, ...past.filter((r) => r.day < day)]) : null;
  return { v: 2, ...(part && { part }), day, compare, at, account, long, why, record, trades, holdings, top5, direct, brief: b, notes };
}

module.exports = { buildReport, reportSlot, tally };

});
__def("sector-lab", function (module, exports, require, __dirname) {
'use strict';
// 산업 흐름(매일 갱신, 정보·경고용 — 매매 규칙에는 쓰지 않는다: sector-mom 백테스트 실패, docs/STRATEGY-PIPELINE.md).
// 장 마감 뒤 하루 한 번 국내·미국 산업 ETF 일봉으로 1주·1개월·3개월 수익률, 시장 대비, 200일선, 급락을 계산한다.
// 뉴스·정책 호재/악재는 가격에 먼저 반영된다는 가정의 측정 가능한 대리 지표다.
const M = require('./market');
const { parseFchart } = require('./market-gate');

const KR = [['091160', '반도체'], ['091170', '은행'], ['091180', '자동차'], ['117700', '건설'], ['102970', '증권'], ['117680', '철강'],
  ['117460', '에너지화학'], ['140710', '운송'], ['305720', '2차전지'], ['244580', '바이오'], ['157490', '소프트웨어'], ['228790', '화장품'],
  ['143860', '헬스케어'], ['139230', '중공업'], ['102960', '기계장비'], ['228810', '미디어'], ['227560', '생활소비재'], ['449450', '방산'], ['466920', '조선']];
const US = [['XLK', '기술'], ['SMH.O', '반도체'], ['XLF', '금융'], ['XLE', '에너지'], ['XLV', '헬스케어'], ['XLI', '산업재'], ['ITA', '방산'],
  ['XLY', '임의소비재'], ['XLP', '필수소비재'], ['XLU', '유틸리티'], ['XLB', '소재'], ['XLC', '통신']];
const KR_BENCH = '069500', US_BENCH = 'SPY';
const CRASH = -0.10;
const NEWS_URL = 'https://meviuslee.github.io/autoinvest-news/latest.json';   // 평일 18시 GitHub에서 Claude가 만든 뉴스·정책 분석
const BRIEF_URL = 'https://meviuslee.github.io/autoinvest-news/brief-latest.json';   // 평일 07:30 모닝 브리프(간밤 미국장 → 오늘 국내장)
async function briefFetch() {
  const r = await fetch(BRIEF_URL + '?t=' + Date.now(), { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`모닝 브리프 ${r.status}`);
  return r.json();
}
async function newsFetch() {
  const r = await fetch(NEWS_URL + '?t=' + Date.now(), { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`뉴스 분석 ${r.status}`);
  return r.json();
}   // 1개월 -10% 이하면 급락 경고

async function krDaily(code) {
  const r = await fetch(`https://fchart.stock.naver.com/sise.nhn?symbol=${code}&timeframe=day&count=260&requestType=0`, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${code} ${r.status}`);
  return parseFchart(await r.text()).map((x) => [x.d, x.c]);
}
async function usDaily(sym) {
  const end = M.dayKst().replace(/-/g, ''), start = M.addDays(M.dayKst(), -400).replace(/-/g, '');
  const r = await fetch(`https://api.stock.naver.com/chart/foreign/item/${sym}/day?startDateTime=${start}0000&endDateTime=${end}2359`, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${sym} ${r.status}`);
  return (await r.json()).filter((x) => x.closePrice > 0).map((x) => [x.localDate, x.closePrice]);
}

function metrics(rows) {
  const c = rows.map((x) => x[1]), n = c.length, last = c[n - 1];
  const back = (k) => (n > k ? last / c[n - 1 - k] - 1 : null);
  const ma200 = n >= 200 ? c.slice(-200).reduce((a, b) => a + b, 0) / 200 : null;
  return { day: rows[n - 1][0], w1: back(5), m1: back(21), m3: back(63), above200: ma200 ? last > ma200 : null, fromHigh: last / Math.max(...c.slice(-250)) - 1 };
}
// 모닝 브리프 채점: 그날 '유리'(+1) 업종과 '불리'(-1) 업종의 하루 수익률(시장 대비)을 비교한다.
// hit = 유리 업종 평균이 시장보다 높았나 / 불리 업종 평균이 시장보다 낮았나. spread = 유리 평균 − 불리 평균.
function scoreBrief(brief, data, list = KR, bench = KR_BENCH) {
  const day = brief.day.replace(/-/g, '');
  const dayRet = (rows) => { const i = rows?.findIndex((x) => x[0] === day); return i > 0 ? rows[i][1] / rows[i - 1][1] - 1 : null; };
  const b = dayRet(data[bench]);
  if (b == null) return null;
  const rel = {};
  for (const [code, name] of list) { const r = dayRet(data[code]); if (r != null) rel[name] = r - b; }
  const pick = (v) => Object.entries(brief.koreaBias || {}).filter(([n, x]) => x === v && rel[n] != null).map(([n]) => rel[n]);
  const up = pick(1), down = pick(-1), avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const calls = up.length + down.length;
  if (!calls) return { day: brief.day, calls: 0 };
  const hits = up.filter((x) => x > 0).length + down.filter((x) => x < 0).length;
  return { day: brief.day, calls, hits, upAvg: avg(up), downAvg: avg(down), spread: up.length && down.length ? avg(up) - avg(down) : null };
}
function board(list, data, bench) {
  const b = data[bench] ? metrics(data[bench]) : null;
  const rows = list.filter(([c]) => data[c]?.length > 70).map(([code, name]) => {
    const x = metrics(data[code]);
    return { code, name, ...x, rel3m: b && x.m3 != null && b.m3 != null ? x.m3 - b.m3 : null };
  }).sort((p, q) => (q.rel3m ?? -9) - (p.rel3m ?? -9));
  rows.forEach((r, i) => {
    r.tags = [];
    if (i < 3) r.tags.push('강세');
    if (i >= rows.length - 3) r.tags.push('약세');
    if (r.m1 != null && r.m1 <= CRASH) r.tags.push('급락');
    if (r.above200 === false) r.tags.push('200일선 아래');
  });
  return { bench: b, rows };
}

function summarizeScores(list) {
  const s = list.filter((x) => x.calls);
  if (!s.length) return { days: 0 };
  const calls = s.reduce((a, x) => a + x.calls, 0), hits = s.reduce((a, x) => a + x.hits, 0);
  const sp = s.filter((x) => x.spread != null).map((x) => x.spread);
  return { days: s.length, calls, hits, hitRate: hits / calls, avgSpread: sp.length ? sp.reduce((a, b) => a + b, 0) / sp.length : null, last: s.at(-1) };
}
class SectorLab {
  constructor({ state, save, now = Date.now, kr = krDaily, us = usDaily, news = newsFetch, brief = briefFetch, notify = () => {} }) {
    Object.assign(this, { save, now, kr, us, news, brief, notify });
    this.nextNewsAt = 0; this.nextBriefAt = 0;
    this.s = state && state.v === 1 ? state : { v: 1, checked: null, view: null, crashed: [] };
    this.busy = false;
  }
  // 뉴스 분석: 1시간마다 확인해 새로 만든 것(generatedAt)이면 바꾼다. GitHub 예약이 몇 시간씩 늦어 날짜 표기만 믿지 않는다. 정보용, 매매에는 안 쓴다.
  async newsTick() {
    const t = this.now();
    if (t < this.nextNewsAt) return;
    this.nextNewsAt = t + 60 * 60e3;
    try {
      const n = await this.news();
      const old = this.s.news, newer = (n?.generatedAt || '') > (old?.generatedAt || '');   // 캐시된 옛 응답으로 되돌아가지 않게 더 새것만
      if (n?.v === 1 && n.day && (newer || (n.generatedAt === old?.generatedAt && n.day !== old?.day))) {
        this.s.news = n; this.save(this.s);
        if (old && !newer) return;   // 날짜 표기만 고친 같은 분석은 다시 알리지 않음
        const hot = [...n.sectors.kr.map((x) => ['국내', x]), ...n.sectors.us.map((x) => ['미국', x])].filter(([, x]) => Math.abs(x.score) === 2);
        if (hot.length) this.notify('뉴스·정책 분석', hot.map(([g, x]) => `${g} ${x.name} ${x.score > 0 ? '호재' : '악재'}`).join(', ') + ' — 산업 흐름 카드에서 근거를 보세요.');
      }
    } catch (e) { this.newsError = e.message; }
  }
  // 모닝 브리프: 평일 07:20~15:30 사이, 오늘 것이 올 때까지 10분마다(GitHub 예약 실행이 몇 시간씩 늦기도 함).
  // 받은 게 하나도 없으면 시간과 상관없이 1시간마다 받아 '지난 브리프'라도 보여 준다. 알림은 오늘 것만. 정보용(매매에는 안 쓴다).
  async briefTick() {
    const t = this.now(), today = M.dayKst(t), m = M.minuteKst(t), w = M.weekday(today);
    if (this.s.brief?.day === today) return this.#recheck(t, today, m);
    const inWin = w >= 1 && w <= 5 && m >= 7 * 60 + 20 && m <= 15 * 60 + 30;
    const key = inWin ? "nextBriefAt" : "nextBriefIdleAt";   // 창 안(10분)과 창 밖(1시간) 간격을 따로 센다
    if ((!inWin && this.s.brief) || t < (this[key] || 0)) return;
    this[key] = t + (!inWin ? 60 : m >= 8 * 60 + 30 && m <= 9 * 60 + 8 + M.lateOf(today) ? 2 : 10) * 60e3;   // 종목을 정하기 직전에는 자주
    try {
      const b = await this.brief();
      if (b?.v === 1 && b.day && (!this.s.brief || b.day > this.s.brief.day)) {
        this.s.brief = b; this.save(this.s);
        if (b.day === today) this.#tell(b);
      }
      this.briefError = null;
    } catch (e) { this.briefError = e.message; }
    if (inWin && this.s.brief?.day !== today) this.#missing(today, m, '모닝 브리프', '오늘 브리프가 아직 오지 않았어요. 단타는 장 초반에 강한 종목으로 골라요.');
  }
  // 결과 알림은 폰 엔진이 한다(PC가 꺼져 있어도). 엔진은 08:45에 켜져서 처음 받은 것이 이미 재확인본일 때가 많다
  #tell(b) {
    if (!(b.rev > 1)) return this.notify('모닝 브리프', b.headline + (b.risks?.length ? ' · 조심: ' + b.risks[0] : ''));
    const names = (b.changed || []).map((c) => b.pickNames?.[c] || c);
    this.notify('8:30 재확인', (names.length ? `새로 들어온 종목: ${names.join('·')}. ` : '새로 들어온 종목은 없어요. ') + (b.changeNote || '') + (b.preMarket === 0 ? ' (장전 가격은 받지 못했어요)' : ''));
  }
  // 08:55가 넘어도 오지 않으면 하루 한 번 알린다
  #missing(today, m, title, text) {
    if (m < 8 * 60 + 55 || m > 9 * 60 + 8 + M.lateOf(today) || this.s.missDay === today) return;
    this.s.missDay = today; this.save(this.s); this.notify(title, text);
  }
  // 08:30 재확인(같은 날 두 번째 브리프, rev 2)이 올라오면 바꾼다. 종목은 개장 1분 뒤에 정하므로 장이 열릴 때(09:00)까지만 본다
  async #recheck(t, today, m) {
    const old = this.s.brief;
    if (old.rev > 1 || m < 8 * 60 + 30 || m > 9 * 60 + M.lateOf(today) || t < (this.nextRecheckAt || 0)) return;
    this.nextRecheckAt = t + 2 * 60e3;
    try {
      const b = await this.brief();
      if (b?.v !== 1 || b.day !== today || !(b.rev > (old.rev || 1))) return;
      this.s.brief = b; this.save(this.s);
      this.#tell(b);
      this.briefError = null;
    } catch (e) { this.briefError = e.message; }
    finally {   // 08:15 뒤에 만든 브리프는 재확인하지 않는다
      if (this.s.brief === old && !(old.generatedAt && M.minuteKst(Date.parse(old.generatedAt)) >= 8 * 60 + 15)) this.#missing(today, m, '8:30 재확인', '재확인이 오지 않았어요. 새벽 추천을 그대로 써요.');
    }
  }
  async tick() {
    await this.newsTick();
    await this.briefTick();
    const t = this.now(), m = M.minuteKst(t), today = M.dayKst(t).replace(/-/g, ''), w = M.weekday(M.dayKst(t));
    if (this.busy || (w >= 1 && w <= 5 && m >= 9 * 60 && m < 15 * 60 + 40)) return;
    const slot = today + (m >= 15 * 60 + 40 ? 'pm' : 'am');
    if (this.s.checked === slot) return;
    this.busy = true;
    try { await this.#run(); this.s.checked = slot; this.error = null; this.save(this.s); }
    catch (e) { this.error = e.message; console.error('산업 흐름:', e.message); }
    finally { this.busy = false; }
  }
  async #run() {
    const data = {}, errors = [];
    const get = async (fn, code) => { try { data[code] = await fn(code); } catch (e) { errors.push(code); } };
    for (const [c] of [...KR, [KR_BENCH]]) await get(this.kr, c);
    for (const [s] of [...US, [US_BENCH]]) await get(this.us, s);
    if (!data[KR_BENCH] || !data[US_BENCH]) throw new Error('시장 기준 일봉을 받지 못했습니다.');
    const kr = board(KR, data, KR_BENCH), us = board(US, data, US_BENCH);
    // 새로 급락 경고가 붙은 산업만 알린다(하루 한 번 묶어서)
    const crashed = [...kr.rows.map((r) => ['국내', r]), ...us.rows.map((r) => ['미국', r])].filter(([, r]) => r.tags.includes('급락'));
    const fresh = crashed.filter(([g, r]) => !this.s.crashed.includes(g + r.code));
    if (fresh.length) this.notify('산업 급락 경고', fresh.map(([g, r]) => `${g} ${r.name} ${(r.m1 * 100).toFixed(1)}%/1개월`).join(', ') + ' — 해당 산업 비중이 큰 보유가 있으면 확인하세요.');
    this.s.crashed = crashed.map(([g, r]) => g + r.code);
    this.s.view = { updatedAt: M.isoKst(this.now()), kr, us, missing: errors };
    // 오늘 모닝 브리프 채점(장 마감 뒤 한 번). 최근 120일만 둔다.
    if (this.s.brief?.day && !(this.s.briefScores || []).some((x) => x.day === this.s.brief.day)) {
      const sc = scoreBrief(this.s.brief, data);
      if (sc) this.s.briefScores = [...(this.s.briefScores || []), sc].slice(-120);
    }
  }
  view() { return { ...(this.s.view || {}), news: this.s.news || null, newsError: this.newsError || null, brief: this.s.brief || null, briefError: this.briefError || null, briefScore: summarizeScores(this.s.briefScores || []), error: this.error || null }; }
}

module.exports = { SectorLab, metrics, board, scoreBrief, summarizeScores, KR, US };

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
// 2026-12-28 사용자 결정: 국내는 단타(top5)만 — 주력은 미국 S&P500(환노출, 거래 많은 360750).
// 2027-01-02 '마왕 펀드': S&P500 80 · 금 20(장타 몫의 99%, 현금 1%). 근거와 한계는 docs/STRATEGY-PIPELINE.md(fund-a)
// 069500(KODEX 200)·143850(환헤지)은 비중 0으로 남겨 보유분을 팔고, 비교 기준 시세용으로 계속 받는다.
const ASSETS = [
  { code: '069500', name: 'KODEX 200', base: 0, gainTax: false },
  { code: '360750', name: 'TIGER 미국S&P500', base: 0.792, gainTax: true },
  { code: '143850', name: 'TIGER 미국S&P500선물(H)', base: 0, gainTax: true },
  { code: '411060', name: 'ACE KRX금현물', base: 0.198, gainTax: true },
];
const WEEK_TARGET = 0.01;   // 백테스트 통계의 '주 1% 넘은 주' 기준(고정). 사용자의 목표는 state.goal
const GOAL_DEFAULT = { rate: 0.05, period: 'week' };   // 사용자의 목표(2026-12-23부터 5%). 표시 전용 — 매매 규칙은 바꾸지 않는다
const GOAL_PER_YEAR = { week: 52, month: 12, year: 1 };
function goalOk(rate, period) { return typeof rate === 'number' && Number.isFinite(rate) && rate >= 0.001 && rate <= 1 && ['week', 'month', 'year'].includes(period); }
function goalOf(s) { const g = s && s.goal; return g && goalOk(g.rate, g.period) ? g : GOAL_DEFAULT; }
function weeklyOf(g) { return Math.expm1(GOAL_PER_YEAR[g.period] * Math.log1p(g.rate) / 52); }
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

function planOrders(pf, prices, weights, reason, extra = 0, { lots = false } = {}) {
  const eq = equityOf(pf, prices) + extra;   // extra: 주력 밖 보유(단타 몫) 평가액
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
  const out = [...sells, ...buys].filter((o) => o.qty > 0);
  // 소액 적립: 1주 값이 목표 차이보다 커서 아무것도 못 사면, 주력 몫이 남는 만큼 가장 모자란 종목을 1주씩
  // 계좌가 작을 때만(어느 종목이든 목표 금액이 3주 값보다 작음). 큰 계좌는 밴드 규칙 그대로.
  const small = Object.keys(weights).some((c) => weights[c] > 0 && eq * weights[c] < 3 * prices[c]);   // 비중 0(정리 중) 종목은 빼고
  if (lots && small && !out.length) {
    const room = eq * Object.values(weights).reduce((a, w) => a + w, 0) - Object.keys(weights).reduce((a, c) => a + (pf.holdings[c]?.qty || 0) * prices[c], 0);
    const lack = Object.keys(weights).map((c) => ({ c, d: eq * weights[c] - (pf.holdings[c]?.qty || 0) * prices[c] })).filter((x) => x.d > 0 && room >= unitCost(prices[x.c]) && affordable(pf.cash, prices[x.c]) >= 1).sort((a, b) => b.d - a.d)[0];
    if (lack) out.push({ code: lack.c, side: 'buy', qty: 1, reason: reason + '(소액 1주)' });
  }
  return out;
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

module.exports = { ASSETS, WEEK_TARGET, GOAL_DEFAULT, GOAL_PER_YEAR, goalOk, goalOf, weeklyOf, assetOf, targetWeights, equityOf, affordable, planOrders, applyFill };

});
__def("swing", function (module, exports, require, __dirname) {
'use strict';
// swing-v1 계산부(docs/STRATEGY-PIPELINE.md). PC 백테스트(research/swing-backtest.js)와 폰 실전이 같은 식을 쓴다.
// 일봉 행: { d: 'YYYYMMDD', o, h, l, c, v } (오래된 것부터)

const RULE = {
  minTradeValue: 1e9, minPrice: 1000, minBars: 250,
  vcpMin: 60, limitUp: 0.29,
  slots: 5, invest: 0.8, maxWeight: 0.2, maxKosdaq: 0.4,
  stopAtr: 1.5, targetAtr: 3, maxHold: 10,
  flowDays: 4,
  breadthWeak: 30, distDays: 5, distWindow: 25, ftdWindow: 10,
};
const FEE = 0.00015, TAX = 0.002;

// KRX 호가 단위(2023년 개편)
function tick(p) {
  return p < 2000 ? 1 : p < 5000 ? 5 : p < 20000 ? 10 : p < 50000 ? 50 : p < 200000 ? 100 : p < 500000 ? 500 : 1000;
}
const up = (p, n = 1) => { let x = Math.ceil(p / tick(p)) * tick(p); for (let i = 0; i < n; i++) x += tick(x); return x; };
const down = (p, n = 1) => { let x = Math.floor(p / tick(p)) * tick(p); for (let i = 0; i < n; i++) x -= tick(x - 1); return Math.max(x, 1); };
const roundDown = (p) => Math.floor(p / tick(p)) * tick(p);
const roundUp = (p) => Math.ceil(p / tick(p)) * tick(p);

const mean = (a) => a.reduce((s, x) => s + x, 0) / (a.length || 1);

// i번째 날 종가 기준 특징값(그날까지의 자료만 쓴다)
function featuresAt(b, i = b.length - 1) {
  if (i < RULE.minBars - 1) return null;
  const win = (n, f) => { const out = []; for (let k = Math.max(0, i - n + 1); k <= i; k++) out.push(f(b[k], k)); return out; };
  const c = b[i].c;
  const ma = (n, j = i) => { let s = 0; for (let k = j - n + 1; k <= j; k++) s += b[k].c; return s / n; };
  const rng = (x) => (x.h - x.l) / x.c;
  let tr = 0;
  for (let k = i - 13; k <= i; k++) tr += Math.max(b[k].h - b[k].l, Math.abs(b[k].h - b[k - 1].c), Math.abs(b[k].l - b[k - 1].c));
  return {
    c, hi252: Math.max(...win(252, (x) => x.h)),
    ma50: ma(50), ma150: ma(150), ma200: ma(200), ma200lag: ma(200, i - 20),
    rng10: mean(win(10, rng)), rng40: mean(b.slice(i - 49, i - 9).map(rng)),
    vol10: mean(win(10, (x) => x.v)), vol50: mean(win(50, (x) => x.v)),
    tv20: mean(win(20, (x) => x.c * x.v)), atr: tr / 14,
    ret1: c / b[i - 1].c - 1, ret20: c / b[i - 20].c - 1,
  };
}

const lin = (x, zero, full) => Math.max(0, Math.min(1, (x - zero) / (full - zero)));
// VCP 점수(각 25점): 고점 근접 · 꾸준한 상승 · 흔들림 감소 · 거래량 마름
function vcp(f) {
  const near = 25 * lin(f.c / f.hi252, 0.75, 0.95);
  const trend = 6.25 * [f.c > f.ma50, f.ma50 > f.ma150, f.ma150 > f.ma200, f.ma200 > f.ma200lag].filter(Boolean).length;
  const tight = 25 * lin(f.rng10 / f.rng40, 1.0, 0.5);
  const dry = 25 * lin(f.vol10 / f.vol50, 1.2, 0.5);
  return { score: near + trend + tight + dry, parts: [near, trend, tight, dry].map((x) => Math.round(x * 10) / 10) };
}
const liquid = (f) => f && f.tv20 >= RULE.minTradeValue && f.c >= RULE.minPrice;

// 시장 폭: 대상 종목 특징값 목록으로
function breadth(fs) {
  const a = fs.filter(Boolean); if (!a.length) return null;
  const pct = (p) => a.filter(p).length / a.length;
  return 100 * (pct((f) => f.c > f.ma50) + pct((f) => f.c > f.ma200) + pct((f) => f.ret20 > 0)) / 3;
}
// 분배일(069500): 최근 25거래일 중 0.2% 이상 하락 + 거래량 증가
function distribution(ix, i) {
  let n = 0;
  for (let k = Math.max(1, i - RULE.distWindow + 1); k <= i; k++) if (ix[k].c / ix[k - 1].c - 1 <= -0.002 && ix[k].v > ix[k - 1].v) n++;
  return n;
}
// 바닥 확인: 최근 10거래일 안에, 20일 최저 종가 뒤 4~12일째 +1.5% 이상 & 거래량 증가
function ftdRecent(ix, i) {
  for (let k = i; k > i - RULE.ftdWindow && k > 21; k--) {
    if (!(ix[k].c / ix[k - 1].c - 1 >= 0.015 && ix[k].v > ix[k - 1].v)) continue;
    let lowK = k - 1;
    for (let j = k - 1; j >= k - 20; j--) if (ix[j].c < ix[lowK].c) lowK = j;
    const age = k - lowK;
    if (age >= 4 && age <= 12) return true;
  }
  return false;
}
function gate(ix, i, br) {
  let s = 0; for (let k = i - 49; k <= i; k++) s += ix[k].c;
  const below50 = ix[i].c < s / 50, dist = distribution(ix, i), ftd = ftdRecent(ix, i);
  const weak = br != null && br < RULE.breadthWeak, top = dist >= RULE.distDays && below50;
  return { block: (weak || top) && !ftd, weak, top, ftd, dist, below50, breadth: br };
}
// 수급: 그날까지 외국인 또는 기관 연속 순매수 일수(rows: [[YYYYMMDD, 외국인, 기관]...] 오름차순, day 이하만 본다)
function flowStreak(rows, day) {
  let j = rows.length - 1; while (j >= 0 && rows[j][0] > day) j--;
  if (j < 0 || rows[j][0] !== day) return 0;
  const run = (col) => { let n = 0; for (let k = j; k >= 0 && rows[k][col] > 0; k--) n++; return n; };
  return Math.max(run(1), run(2));
}

// 고르기: cands = [{ code, mkt:'P'|'Q', score }] 점수순. held = 이미 든 종목 코드 Set
// 상위 5개를 점수 비례로 80%를 나누되 한 종목 20%, 코스닥 합계 40% 이하
function pick(cands, held = new Set(), heldKosdaqWeight = 0) {
  const list = [], R = RULE;
  let kq = heldKosdaqWeight;
  for (const c of cands) {
    if (list.length >= R.slots) break;
    list.push(c);
  }
  const total = list.reduce((s, c) => s + c.score, 0) || 1;
  const out = [];
  for (const c of list) {
    if (held.has(c.code)) continue;
    const w = Math.min(R.maxWeight, R.invest * c.score / total);
    if (c.mkt === 'Q' && kq + w > R.maxKosdaq + 1e-9) continue;
    if (c.mkt === 'Q') kq += w;
    out.push({ ...c, weight: w });
  }
  return out;
}
function plan(entry, atr) {
  return { stop: roundDown(entry - RULE.stopAtr * atr), target: roundUp(entry + RULE.targetAtr * atr) };
}

// 주문 전 리스크 승인(영상 1장의 체크리스트). 하나라도 걸리면 주문하지 않는다.
function approve({ gate: g, weights, kosdaq, cash, equity, orders }) {
  const fails = [];
  if (g?.block) fails.push('시장 게이트 차단');
  if (weights.some((w) => w > RULE.maxWeight + 1e-9)) fails.push('한 종목 20% 초과');
  if (kosdaq > RULE.maxKosdaq + 1e-9) fails.push('코스닥 40% 초과');
  if (equity > 0 && cash / equity < 1 - RULE.invest - 1e-9) fails.push('현금 20% 미만');
  if (orders.some((o) => !(o.qty >= 1 && o.price > 0))) fails.push('주문 수량·가격 이상');
  return { ok: !fails.length, fails };
}

module.exports = { RULE, FEE, TAX, tick, up, down, roundDown, roundUp, featuresAt, vcp, liquid, breadth, distribution, ftdRecent, gate, flowStreak, pick, plan, approve };

});
__def("universe-refresh", function (module, exports, require, __dirname) {
'use strict';
// 개별 주식 목록(시장 게이트용)을 폰에서 일주일에 한 번 새로 받는다. tools/build-universe.js와 같은 규칙.
// 네이버 시가총액 순 목록에서 코스피·코스닥 보통주만(ETF·ETN·스팩·우선주·리츠 제외).
const num = (s) => Number(String(s ?? '').replace(/,/g, '')) || 0;

async function fetchUniverse(get = (u) => fetch(u, { signal: AbortSignal.timeout(15000) })) {
  const rows = [];
  for (const m of ['KOSPI', 'KOSDAQ']) {
    for (let page = 1; page < 60; page++) {
      const r = await get(`https://m.stock.naver.com/api/stocks/marketValue/${m}?page=${page}&pageSize=100`);
      if (!r.ok) throw new Error(`종목 목록 ${m} ${page}: ${r.status}`);
      const list = (await r.json()).stocks || [];
      for (const s of list) {
        const name = s.stockName || '';
        if (s.stockEndType !== 'stock' || !/^\d{6}$/.test(s.itemCode) || !s.itemCode.endsWith('0')) continue;
        if (/스팩|리츠|우$|우B$|우C$|\(전환\)/.test(name)) continue;
        rows.push([s.itemCode, name, m === 'KOSPI' ? 'P' : 'Q', num(s.marketValue)]);
      }
      if (list.length < 100) break;
    }
  }
  if (rows.length < 1500) throw new Error(`종목 목록이 너무 적습니다(${rows.length}).`);   // 응답이 이상하면 쓰지 않는다
  rows.sort((a, b) => b[3] - a[3]);
  return rows;
}
module.exports = { fetchUniverse };

});
__def("universe.json", function (module) { module.exports = {"at":"2026-12-22","stocks":[["005930","삼성전자","P",10558379],["000660","SK하이닉스","P",8432113],["402340","SK스퀘어","P",934022],["373220","LG에너지솔루션","P",822510],["009150","삼성전기","P",718553],["207940","삼성바이오로직스","P",682767],["005380","현대차","P",639902],["032830","삼성생명","P",551000],["028260","삼성물산","P",508395],["105560","KB금융","P",500110],["068270","셀트리온","P",492114],["000270","기아","P",420084],["012330","현대모비스","P",405989],["055550","신한지주","P",388383],["034730","SK","P",383539],["012450","한화에어로스페이스","P",375382],["006400","삼성SDI","P",341463],["034020","두산에너빌리티","P",333092],["086790","하나금융지주","P",298953],["329180","HD현대중공업","P",297040],["066570","LG전자","P",272657],["000810","삼성화재","P",261188],["035420","NAVER","P",248981],["010120","LS ELECTRIC","P",229500],["018260","삼성에스디에스","P",227104],["011200","HMM","P",222133],["005490","POSCO홀딩스","P",217914],["316140","우리금융지주","P",215862],["010130","고려아연","P",208104],["298040","효성중공업","P",202716],["267260","HD현대일렉트릭","P",199341],["009540","HD한국조선해양","P",191087],["051910","LG화학","P",188835],["086280","현대글로비스","P",171000],["015760","한국전력","P",169318],["033780","KT&G","P",165474],["042700","한미반도체","P",163174],["042660","한화오션","P",161173],["003550","LG","P",157542],["096770","SK이노베이션","P",156543],["017670","SK텔레콤","P",155938],["003670","포스코퓨처엠","P",155033],["024110","기업은행","P",144653],["028050","삼성E&A","P",142786],["010140","삼성중공업","P",142560],["006800","미래에셋증권","P",139556],["272210","한화시스템","P",136778],["035720","카카오","P",136666],["307950","현대오토에버","P",128207],["196170","알테오젠","Q",125058],["030200","KT","P",117946],["267250","HD현대","P",115093],["180640","한진칼","P",113696],["005830","DB손해보험","P",110761],["003490","대한항공","P",109177],["278470","에이피알","P",106699],["047810","한국항공우주","P",105176],["010950","S-Oil","P",105152],["247540","에코프로비엠","Q",104607],["323410","카카오뱅크","P",102819],["277810","레인보우로보틱스","Q",101655],["079550","LIG디펜스앤에어로스페이스","P",97350],["086520","에코프로","Q",97080],["064400","LG씨엔에스","P",95626],["000150","두산","P",94821],["000720","현대건설","P",94207],["005940","NH투자증권","P",91194],["443060","HD현대마린솔루션","P",90339],["259960","크래프톤","P",89555],["047050","포스코인터내셔널","P",86818],["003230","삼양식품","P",84144],["071050","한국금융지주","P",80858],["011070","LG이노텍","P",80104],["090430","아모레퍼시픽","P",79667],["064350","현대로템","P",78692],["161390","한국타이어앤테크놀로지","P",78289],["352820","하이브","P",76084],["016360","삼성증권","P",71708],["006260","LS","P",69576],["326030","SK바이오팜","P",68524],["000500","가온전선","P",68191],["036930","주성엔지니어링","Q",68188],["021240","코웨이","P",67113],["039490","키움증권","P",65571],["078930","GS","P",65120],["032640","LG유플러스","P",62179],["128940","한미약품","P",57075],["000100","유한양행","P",56022],["007660","이수페타시스","P",55571],["000880","한화","P",51729],["009830","한화솔루션","P",50938],["029780","삼성카드","P",50688],["047040","대우건설","P",46923],["088980","맥쿼리인프라","P",45857],["271560","오리온","P",45735],["241560","두산밥캣","P",45723],["377300","카카오페이","P",45473],["000250","삼천당제약","Q",45461],["175330","JB금융지주","P",43833],["222800","심텍","Q",42926],["062040","산일전기","P",42195],["267270","HD건설기계","P",41892],["004020","현대제철","P",41435],["310210","보로노이","Q",41146],["138930","BNK금융지주","P",41086],["058470","리노공업","Q",40773],["001440","대한전선","P",40472],["353200","대덕전자","P",39929],["192820","코스맥스","P",39723],["008930","한미사이언스","P",39135],["036570","NC","P",39102],["108490","로보티즈","Q",38805],["001450","현대해상","P",38362],["028300","HLB","Q",38185],["018880","한온시스템","P",37920],["053800","안랩","Q",37774],["002380","KCC","P",37347],["039030","이오테크닉스","Q",37328],["454910","두산로보틱스","P",37207],["022100","포스코DX","P",36032],["240810","원익IPS","Q",35880],["403870","HPSP","Q",35019],["001040","CJ","P",34983],["034220","LG디스플레이","P",34950],["051900","LG생활건강","P",34818],["010060","OCI홀딩스","P",34161],["036460","한국가스공사","P",34063],["088350","한화생명","P",33916],["031980","피에스케이홀딩스","Q",33659],["012750","에스원","P",33506],["011790","SKC","P",33231],["000990","DB하이텍","P",32871],["161890","한국콜마","P",31041],["009420","한올바이오파마","P",29777],["298380","에이비엘바이오","Q",29729],["103590","일진전기","P",29708],["111770","영원무역","P",29695],["302440","SK바이오사이언스","P",29343],["052690","한전기술","P",29162],["066970","엘앤에프","P",28766],["035250","강원랜드","P",28433],["007340","DN오토모티브","P",27997],["085620","미래에셋생명","P",27915],["028670","팬오션","P",27691],["097950","CJ제일제당","P",27624],["457190","이수스페셜티케미컬","P",27620],["004990","롯데지주","P",26610],["226950","올릭스","Q",26469],["006360","GS건설","P",26402],["004170","신세계","P",26116],["319660","피에스케이","Q",25867],["031210","서울보증보험","P",25799],["011780","금호석유화학","P",25767],["082740","한화엔진","P",25743],["095340","ISC","Q",25458],["437730","삼현","Q",25375],["251270","넷마블","P",25134],["017800","현대엘리베이터","P",25038],["026960","동서","P",24925],["141080","리가켐바이오","Q",24775],["004800","효성","P",24742],["145020","휴젤","Q",24552],["005850","에스엘","P",24525],["139130","iM금융지주","P",24158],["214450","파마리서치","Q",24000],["011170","롯데케미칼","P",23869],["058610","에스피지","Q",23774],["282330","BGF리테일","P",23477],["030530","원익홀딩스","Q",23364],["020150","롯데에너지머티리얼즈","P",23250],["087010","펩트론","Q",23084],["181710","NHN","P",23018],["489790","한화비전","P",22619],["010170","대한광통신","Q",22032],["383220","F&F","P",22002],["281820","케이씨텍","P",21798],["218410","RFHIC","Q",21714],["000240","한국앤컴퍼니","P",21693],["450080","에코프로머티","P",21634],["003690","코리안리","P",21542],["001720","신영증권","P",21536],["319400","현대무벡스","Q",21529],["009970","영원무역홀딩스","P",21349],["204320","HL만도","P",21248],["089860","롯데렌탈","P",21168],["004370","농심","P",20924],["002790","아모레퍼시픽홀딩스","P",20911],["140410","메지온","Q",20818],["041510","에스엠","Q",20765],["023530","롯데쇼핑","P",20679],["095610","테스","Q",20175],["005440","현대지에프홀딩스","P",20151],["014680","한솔케미칼","P",20077],["064760","티씨케이","Q",20022],["131290","티에스이","Q",19612],["375500","DL이앤씨","P",19540],["279570","케이뱅크","P",19271],["139480","이마트","P",18967],["018670","SK가스","P",18817],["257720","실리콘투","Q",18722],["030000","제일기획","P",18719],["336260","두산퓨얼셀","P",18698],["347850","디앤디파마텍","Q",18357],["178320","서진시스템","Q",18193],["068760","셀트리온제약","Q",18183],["357780","솔브레인","Q",18085],["263750","펄어비스","Q",17911],["080220","제주반도체","Q",17738],["112610","씨에스윈드","P",17712],["020560","아시아나항공","P",17612],["098460","고영","Q",17597],["005290","동진쎄미켐","Q",17534],["237690","에스티팜","Q",17495],["023590","다우기술","P",17423],["294870","IPARK현대산업개발","P",17367],["483650","달바글로벌","P",17353],["007070","GS리테일","P",17307],["084370","유진테크","Q",17164],["007810","코리아써키트","P",17148],["069960","현대백화점","P",17066],["440110","파두","Q",16947],["006040","동원산업","P",16818],["035900","JYP Ent.","Q",16807],["214150","클래시스","Q",16733],["051600","한전KPS","P",16470],["462870","시프트업","P",16270],["078600","대주전자재료","Q",15908],["081660","미스토홀딩스","P",15901],["067310","하나마이크론","Q",15860],["000120","CJ대한통운","P",15558],["439260","대한조선","P",15331],["103140","풍산","P",15301],["214370","케어젠","Q",15228],["036540","SFA반도체","Q",14974],["001800","오리온홀딩스","P",14829],["073240","금호타이어","P",14679],["011210","현대위아","P",14631],["323280","태성","Q",14490],["043260","성호전자","Q",14419],["006280","녹십자","P",14351],["328130","루닛","Q",14281],["204270","제이앤티씨","Q",14144],["032820","우리기술","Q",14066],["001430","세아베스틸지주","P",14058],["950260","인제니아테라퓨틱스(Reg.S)","Q",14018],["008770","호텔신라","P",13992],["347700","스피어","Q",13764],["083650","비에이치아이","Q",13492],["071970","HD현대마린엔진","P",13450],["003380","하림지주","Q",13407],["232140","와이씨","Q",13283],["280360","롯데웰푸드","P",13273],["192080","더블유게임즈","P",13255],["293490","카카오게임즈","Q",12991],["006120","SK디스커버리","P",12677],["007390","네이처셀","Q",12640],["131970","두산테스나","Q",12640],["096530","씨젠","Q",12501],["001120","LX인터내셔널","P",12481],["415640","KB발해인프라","P",12414],["012630","HDC","P",12392],["060370","LS마린솔루션","Q",12250],["298020","효성티앤씨","P",12204],["241710","코스메카코리아","Q",12197],["195940","HK이노엔","Q",12196],["007310","오뚜기","P",12140],["229640","LS에코에너지","P",12112],["089030","테크윙","Q",11820],["140860","파크시스템스","Q",11760],["001740","SK네트웍스","P",11735],["039200","오스코텍","Q",11707],["290650","엘앤씨바이오","Q",11549],["300720","한일시멘트","P",11473],["086450","DK센텔리안","Q",11421],["069620","대웅제약","P",11413],["100790","미래에셋벤처투자","Q",11394],["005070","코스모신소재","P",11160],["000080","하이트진로","P",11123],["475150","SK이터닉스","P",11106],["420770","기가비스","Q",11028],["097230","HJ중공업","P",11007],["082920","비츠로셀","Q",10969],["468530","프로티나","Q",10961],["356860","티엘비","Q",10855],["120110","코오롱인더","P",10840],["032500","케이엠더블유","Q",10675],["003240","태광산업","P",10655],["099320","쎄트렉아이","Q",10480],["003540","대신증권","P",10421],["030190","NICE평가정보","P",10372],["491000","리브스메드","Q",10317],["065350","신성델타테크","Q",10169],["003090","대웅","P",10140],["056190","SFA","Q",10090],["093370","후성","P",9849],["035760","CJ ENM","Q",9824],["445680","큐리옥스바이오시스템즈","Q",9812],["000210","DL","P",9724],["001820","삼화콘덴서","P",9709],["003530","한화투자증권","P",9682],["089970","브이엠","Q",9624],["295310","에이치브이엠","Q",9616],["950160","코오롱티슈진","Q",9568],["032190","다우데이타","Q",9518],["009450","경동나비엔","P",9513],["192400","쿠쿠홀딩스","P",9495],["005300","롯데칠성","P",9492],["121600","나노신소재","Q",9491],["160190","하이젠알앤엠","Q",9436],["356680","엑스게이트","Q",9434],["456160","지투지바이오","Q",9332],["322000","HD현대에너지솔루션","P",9285],["253450","스튜디오드래곤","Q",9198],["251970","펌텍코리아","Q",9176],["476830","알지노믹스","Q",9089],["115180","큐리언트","Q",9061],["000370","한화손해보험","P",8919],["185750","종근당","P",8889],["361610","SK아이이테크놀로지","P",8841],["122870","와이지엔터테인먼트","Q",8738],["030610","교보증권","P",8673],["006110","삼아알미늄","P",8666],["458870","씨어스","Q",8666],["281740","레이크머티리얼즈","Q",8617],["006340","대원전선","P",8594],["183300","코미코","Q",8542],["093320","케이아이엔엑스","Q",8540],["003160","디아이","P",8504],["298050","HS효성첨단소재","P",8503],["034230","파라다이스","P",8439],["009240","한샘","P",8437],["166090","하나머티리얼즈","Q",8415],["004000","롯데정밀화학","P",8411],["090710","휴림로봇","Q",8396],["000400","롯데손해보험","P",8239],["083450","GST","Q",8170],["195870","해성디에스","P",8101],["079160","CJ CGV","P",8031],["466100","클로봇","Q",8029],["285130","SK케미칼","P",8018],["127120","제이에스링크","Q",8002],["003570","SNT다이내믹스","P",7999],["003470","유안타증권","P",7987],["036830","솔브레인홀딩스","Q",7884],["085660","차바이오텍","Q",7847],["189300","인텔리안테크","Q",7828],["071320","지역난방공사","P",7781],["003850","보령","P",7764],["126340","비나텍","Q",7719],["059090","미코","Q",7636],["089590","제주항공","P",7629],["137310","에스디바이오센서","P",7565],["007700","F&F홀딩스","P",7553],["092870","엑시콘","Q",7543],["171090","선익시스템","Q",7464],["000640","동아제약","P",7419],["417200","LS머트리얼즈","Q",7306],["252990","샘씨엔에스","Q",7298],["031330","에스에이엠티","Q",7260],["425420","티에프이","Q",7211],["052400","코나아이","Q",7154],["005180","빙그레","P",7153],["388720","유일로보틱스","Q",7151],["093050","LF","P",7091],["101490","에스앤에스텍","Q",7078],["017960","한국카본","P",6971],["268280","미원에스씨","P",6725],["050890","쏠리드","Q",6708],["214320","이노션","P",6704],["041960","코미팜","Q",6581],["004490","세방전지","P",6556],["079940","가비아","Q",6543],["090360","로보스타","Q",6542],["094800","맵스리얼티","P",6508],["122640","예스티","Q",6506],["032350","롯데관광개발","P",6474],["358570","지아이이노베이션","Q",6465],["053610","프로텍","Q",6426],["074600","원익QnC","Q",6401],["023160","태광","Q",6391],["041830","인바디","Q",6370],["137400","피엔티","Q",6337],["001570","금양","P",6333],["038500","삼표시멘트","Q",6324],["327260","RF머트리얼즈","Q",6296],["002840","미원상사","P",6287],["036810","에프에스티","Q",6278],["014820","동원시스템즈","P",6277],["064960","SNT모티브","P",6268],["005880","대한해운","P",6265],["317450","명인제약","P",6263],["077970","STX엔진","P",6239],["453340","현대그린푸드","P",6220],["014620","성광벤드","Q",6173],["476060","온코닉테라퓨틱스","Q",6171],["001060","JW중외제약","P",6170],["033100","제룡전기","Q",6168],["006730","서부T&D","Q",6158],["048410","현대바이오","Q",6147],["029460","케이씨","P",6127],["025540","한국단자","P",6120],["100090","SK오션플랜트","P",6073],["161580","필옵틱스","Q",6002],["006650","대한유화","P",5935],["036530","SNT홀딩스","P",5899],["086900","메디톡스","Q",5890],["490470","세미파이브","Q",5882],["456010","아이씨티케이","Q",5855],["102710","이엔에프테크놀로지","Q",5801],["060250","NHN KCP","Q",5775],["263860","지니언스","Q",5756],["005690","파미셀","P",5730],["383800","LX홀딩스","P",5706],["222080","SFA넥셀","Q",5694],["290550","디케이티","Q",5690],["002960","한국쉘석유","P",5681],["112040","위메이드","Q",5669],["033790","피노","Q",5668],["042000","카페24","Q",5658],["499790","GS피앤엘","P",5652],["001680","대상","P",5610],["090460","비에이치","P",5583],["253590","네오셈","Q",5576],["475960","토모큐브","Q",5559],["079900","전진건설로봇","P",5516],["000670","영풍","P",5514],["033240","자화전자","P",5455],["064290","인텍플러스","Q",5435],["001530","DI동일","P",5426],["004690","삼천리","P",5404],["100840","SNT에너지","P",5375],["024850","HLB이노베이션","Q",5308],["002350","넥센타이어","P",5294],["248070","솔루엠","P",5279],["011810","STX","P",5263],["058650","세아홀딩스","P",5252],["030520","한컴","Q",5235],["174900","앱클론","Q",5206],["003300","한일홀딩스","P",5195],["125490","한라캐스트","Q",5187],["211050","인카금융서비스","Q",5126],["003030","세아제강지주","P",5119],["284740","쿠쿠홈시스","P",5104],["001270","부국증권","P",5097],["448900","한국피아이엠","Q",5096],["017940","E1","P",5076],["456040","OCI","P",4995],["340570","티앤엘","Q",4990],["397030","에이프릴바이오","Q",4968],["376300","디어유","Q",4949],["225570","넥슨게임즈","Q",4920],["119850","지엔씨에너지","Q",4910],["124500","아이티센글로벌","Q",4908],["005810","풍산홀딩스","P",4895],["046890","서울반도체","Q",4845],["009520","포스코엠텍","Q",4835],["052020","에스티큐브","Q",4827],["005250","녹십자홀딩스","P",4797],["236200","슈프리마","Q",4784],["027410","BGF","P",4771],["027360","아주IB투자","Q",4725],["089890","코세스","Q",4710],["072710","농심홀딩스","P",4647],["213420","덕산네오룩스","Q",4641],["460860","동국제강","P",4638],["219130","타이거일렉","Q",4616],["015750","성우하이텍","Q",4592],["001500","현대차증권","P",4569],["069260","TKG휴켐스","P",4554],["376900","로킷헬스케어","Q",4522],["161000","애경케미칼","P",4510],["002240","고려제강","P",4501],["045100","한양이엔지","Q",4489],["377740","바이오노트","P",4488],["004700","조광피혁","P",4448],["012030","DB","P",4446],["034950","한국기업평가","Q",4445],["215200","메가스터디교육","Q",4436],["145990","삼양사","P",4428],["000070","삼양홀딩스","P",4425],["204620","글로벌텍스프리","Q",4414],["005090","SGC에너지","P",4380],["348340","뉴로메카","Q",4377],["016380","KG스틸","P",4345],["094170","동운아나텍","Q",4316],["019210","와이지-원","Q",4311],["383310","에코프로에이치엔","Q",4300],["019170","신풍제약","P",4293],["009410","태영건설","P",4287],["178920","PI첨단소재","P",4285],["053300","한국정보인증","Q",4273],["039130","하나투어","P",4253],["399720","가온칩스","Q",4240],["249420","일동제약","P",4227],["484870","엠앤씨솔루션","P",4210],["003620","KG모빌리티","P",4209],["114090","GKL","P",4200],["029530","신도리코","P",4194],["044490","태웅","Q",4192],["033640","네패스","Q",4190],["144960","뉴파워프라즈마","Q",4177],["368770","파이버프로","Q",4169],["475830","오름테라퓨틱","Q",4165],["002810","삼영무역","P",4164],["001510","SK증권","P",4159],["192650","드림텍","P",4151],["214430","아이쓰리시스템","Q",4143],["060720","KH바텍","Q",4132],["034310","NICE","P",4116],["037460","삼지전자","Q",4112],["075580","세진중공업","P",4087],["017900","광전자","P",4056],["101730","위메이드맥스","Q",4038],["078160","메디포스트","Q",4030],["101160","월덱스","Q",4029],["036710","심텍홀딩스","Q",4025],["494120","큐리오시스","Q",4021],["008060","대덕","P",4020],["082270","젬백스","Q",4020],["073490","LIG아큐버","Q",4007],["187660","페니트리움바이오","Q",3991],["067160","SOOP","Q",3989],["093520","매커스","Q",3987],["104830","원익머트리얼즈","Q",3984],["009900","명신산업","P",3977],["018290","브이티","Q",3960],["336370","솔루스첨단소재","P",3946],["372320","큐로셀","Q",3937],["452260","한화갤러리아","P",3935],["003000","부광약품","P",3932],["025770","한국정보통신","Q",3924],["108320","LX세미콘","P",3903],["099190","아이센스","Q",3898],["016590","신대양제지","P",3869],["104700","한국철강","P",3867],["170920","엘티씨","Q",3861],["332570","PS일렉트로닉스","Q",3859],["394800","쓰리빌리언","Q",3855],["486990","노타","Q",3848],["010780","아이에스동서","P",3846],["203650","드림시큐리티","Q",3844],["013030","하이록코리아","Q",3825],["078130","에스엠국일","Q",3819],["035890","서희건설","Q",3818],["033500","동성화인텍","Q",3812],["121440","골프존홀딩스","Q",3812],["272450","진에어","P",3805],["145720","덴티움","P",3795],["009160","SIMPAC","P",3785],["388210","씨엠티엑스","Q",3775],["002030","아세아","P",3757],["001940","KISCO홀딩스","P",3757],["069540","빛과전자","Q",3753],["069080","웹젠","Q",3750],["016610","DB증권","P",3731],["092730","네오팜","Q",3727],["002990","금호건설","P",3692],["340450","지씨지놈","Q",3682],["020000","한섬","P",3681],["460930","현대힘스","Q",3679],["079370","제우스","Q",3660],["092230","KPX홀딩스","P",3637],["014830","유니드","P",3627],["403550","쏘카","P",3603],["271940","일진하이솔루스","P",3580],["036800","나이스정보통신","Q",3558],["095660","네오위즈","Q",3557],["003280","흥아해운","P",3541],["067390","아스트","Q",3541],["001200","유진투자증권","P",3540],["015860","일진홀딩스","P",3538],["009290","광동제약","P",3521],["015360","INVENI","P",3520],["170900","동아에스티","P",3517],["077360","덕산하이메탈","Q",3503],["024720","콜마홀딩스","P",3495],["126560","현대퓨처넷","P",3480],["078340","컴투스","Q",3476],["336570","원텍","Q",3463],["159010","아스플로","Q",3454],["092190","서울바이오시스","Q",3436],["003800","에이스침대","Q",3421],["194370","제이에스코퍼레이션","P",3392],["005610","삼립","P",3383],["005430","한국공항","P",3347],["005720","넥센","P",3347],["000700","유수홀딩스","P",3344],["031430","신세계인터내셔날","P",3334],["138080","오이솔루션","Q",3330],["306200","세아제강","P",3310],["136540","윈스테크넷","Q",3309],["244920","에이플러스에셋","P",3301],["344820","KCC글라스","P",3298],["389500","에스비비테크","Q",3298],["294570","쿠콘","Q",3295],["060980","HL홀딩스","P",3291],["278280","천보","Q",3290],["046970","우리로","Q",3280],["041190","우리기술투자","Q",3276],["017890","한국알콜","Q",3275],["089010","켐트로닉스","Q",3274],["455900","엔젤로보틱스","Q",3261],["006220","제주은행","P",3258],["039440","에스티아이","Q",3241],["054950","제이브이엠","Q",3236],["389470","인벤티지랩","Q",3227],["117730","티로보틱스","Q",3226],["000650","천일고속","P",3223],["004710","한솔테크닉스","P",3220],["101930","인화정공","Q",3217],["025980","아난티","Q",3211],["078350","한양디지텍","Q",3209],["047920","HLB제약","Q",3180],["206650","유바이오로직스","Q",3152],["056080","유진로봇","Q",3151],["130660","한전산업","P",3146],["001230","동국홀딩스","P",3141],["025320","시노펙스","Q",3112],["002320","한진","P",3106],["064260","다날","Q",3098],["234340","헥토파이낸셜","Q",3081],["107640","한중엔시에스","Q",3069],["078020","LS증권","Q",3068],["005420","코스모화학","P",3065],["477850","마키나락스","Q",3059],["105630","한세실업","P",3056],["069510","에스텍","Q",3055],["035810","이지홀딩스","Q",3045],["298690","에어부산","P",3040],["354320","알멕","Q",3033],["017810","풀무원","P",3027],["016800","퍼시스","P",3013],["080580","오킨스전자","Q",3008],["471800","에이엘로봇","Q",3007],["011760","현대코퍼레이션","P",3003],["097520","엠씨넥스","P",3001],["200880","서연이화","P",2995],["286940","롯데이노베이트","P",2990],["199800","툴젠","Q",2981],["084690","대상홀딩스","P",2973],["002900","TYM","P",2968],["003350","한국화장품제조","P",2968],["017390","서울가스","P",2945],["026890","스틱인베스트먼트","P",2939],["096760","JW홀딩스","P",2927],["001750","한양증권","P",2919],["183190","아세아시멘트","P",2900],["475400","씨메스로보틱스","Q",2897],["098120","마이크로컨텍솔","Q",2885],["200470","에이팩트","Q",2885],["049070","인탑스","Q",2871],["025860","남해화학","P",2866],["091810","트리니티항공","P",2854],["077500","유니퀘스트","P",2838],["007690","국도화학","P",2834],["042510","라온시큐어","Q",2832],["053030","바이넥스","Q",2817],["068930","디지털대성","Q",2813],["002020","코오롱","P",2807],["134380","미원화학","P",2798],["035600","KG이니시스","Q",2797],["488900","비츠로넥스텍","Q",2793],["452430","사피엔반도체","Q",2792],["126720","수산인더스트리","P",2787],["005500","삼진제약","P",2784],["272290","이녹스첨단소재","Q",2781],["060280","큐렉소","Q",2781],["136480","하림","Q",2772],["215600","신라젠","Q",2767],["084010","대한제강","P",2763],["122900","아이마켓코리아","P",2758],["190510","나무가","Q",2756],["010580","에스엠벡셀","P",2753],["033270","유나이티드제약","P",2748],["489460","바이오비쥬","Q",2748],["044820","코스맥스비티아이","P",2728],["091580","상신이디피","Q",2726],["298830","슈어소프트테크","Q",2726],["084110","휴온스글로벌","Q",2722],["317400","자이에스앤디","P",2715],["018250","애경산업","P",2710],["441270","파인엠텍","Q",2698],["309710","아이티켐","Q",2684],["000430","대원강업","P",2682],["493280","아이엠바이오로직스","Q",2681],["439090","마녀공장","Q",2680],["377450","리파인","Q",2674],["037710","광주신세계","P",2670],["005680","삼영전자","P",2658],["033160","엠케이전자","Q",2655],["182400","엔케이젠바이오텍코리아","Q",2655],["018000","유니슨","Q",2651],["036620","감성코퍼레이션","Q",2646],["092200","디아이씨","P",2644],["043150","바텍","Q",2631],["900290","GRT","Q",2616],["110990","디아이티","Q",2614],["036200","유니셈","Q",2610],["023410","유진기업","Q",2602],["003200","일신방직","P",2594],["067630","HLB생명과학","Q",2591],["424870","이뮨온시아","Q",2591],["002710","TCC스틸","P",2587],["493410","넥스아이","Q",2586],["304360","에스바이오메딕스","Q",2584],["010690","화신","P",2578],["123890","한국자산신탁","P",2570],["200670","휴메딕스","Q",2568],["121800","비덴트","Q",2563],["100120","뷰웍스","Q",2561],["267980","매일유업","Q",2557],["206640","바디텍메드","Q",2544],["365340","성일하이텍","Q",2536],["377460","큐에이드","Q",2532],["004430","송원산업","P",2506],["071200","인피니트헬스케어","Q",2506],["448280","에코아이","Q",2498],["034830","한국토지신탁","P",2497],["034120","SBS","P",2491],["226320","잇츠한불","P",2480],["389260","대명에너지","Q",2472],["036030","케이티알파","Q",2471],["051500","CJ프레시웨이","Q",2469],["005710","대원산업","Q",2465],["002310","아세아제지","P",2459],["030210","다올투자증권","P",2458],["001790","대한제당","P",2449],["094360","칩스앤미디어","Q",2449],["012210","삼미금속","Q",2441],["052710","아모텍","Q",2434],["389650","넥스트바이오메디컬","Q",2431],["241770","메카로","Q",2431],["160980","싸이맥스","Q",2431],["042370","비츠로테크","Q",2429],["108860","셀바스AI","Q",2414],["425040","티이엠씨","Q",2405],["051160","지어소프트","Q",2402],["003920","남양유업","P",2400],["043370","피에이치에이","Q",2400],["287840","인투셀","Q",2388],["086390","유니테스트","Q",2388],["348210","넥스틴","Q",2384],["013580","계룡건설","P",2381],["462860","더즌","Q",2373],["950210","프레스티지바이오파마","P",2371],["461300","아이스크림미디어","Q",2367],["044450","KSS해운","P",2359],["006910","보성파워텍","Q",2343],["004310","현대약품","P",2342],["200130","콜마비앤에이치","Q",2337],["023760","한국캐피탈","Q",2332],["058430","포스코스틸리온","P",2328],["484590","삼양컴텍","Q",2324],["200710","에이디테크놀로지","Q",2324],["452280","한선엔지니어링","Q",2317],["032620","GC메디아이","Q",2307],["035510","신세계 I&C","P",2299],["008730","율촌화학","P",2299],["004360","세방","P",2298],["092460","한라IMS","Q",2298],["009680","모토닉","P",2293],["265520","AP시스템","Q",2281],["001470","삼부토건","P",2278],["099430","바이오플러스","Q",2275],["005950","이수화학","P",2272],["114810","한솔아이원스","Q",2271],["381970","KG모빌리티플랫폼","P",2265],["025000","KPX케미칼","P",2264],["001390","KG케미칼","P",2258],["025900","동화기업","Q",2257],["011560","세보엠이씨","Q",2254],["001460","BYC","P",2252],["215000","골프존","Q",2250],["038290","마크로젠","Q",2239],["003120","일성아이에스","P",2234],["010820","퍼스텍","P",2234],["199430","케이엔알시스템","Q",2232],["217590","티엠씨","P",2226],["000050","경방","P",2221],["011930","신성이엔지","P",2217],["393890","더블유씨피","Q",2212],["214180","헥토이노베이션","Q",2209],["054920","한컴위드","Q",2204],["065710","서호전기","Q",2204],["018310","삼목에스폼","Q",2199],["003960","사조대림","P",2195],["001250","GS글로벌","P",2191],["092790","넥스틸","P",2179],["394280","오픈엣지테크놀로지","Q",2179],["378340","필에너지","Q",2173],["417840","저스템","Q",2168],["094480","갤럭시아머니트리","Q",2165],["099440","스맥","Q",2163],["058970","엠로","Q",2149],["472850","폰드그룹","Q",2145],["352480","씨앤씨인터내셔널","Q",2141],["100250","진양홀딩스","P",2137],["108670","LX하우시스","P",2125],["228760","지노믹트리","Q",2123],["129920","대성하이텍","Q",2114],["376270","HEM파마","Q",2105],["028100","동아지질","P",2104],["273940","데스틴파워","Q",2100],["033920","무학","P",2098],["158430","아톤","Q",2091],["089980","상아프론테크","Q",2091],["001340","PKC","P",2085],["304100","솔트룩스","Q",2083],["078520","에이블씨엔씨","P",2082],["380540","옵티코어","Q",2067],["003070","코오롱글로벌","P",2057],["330860","네패스아크","Q",2055],["039830","오로라","Q",2054],["338840","와이바이오로직스","Q",2053],["176750","듀켐바이오","Q",2048],["475560","더본코리아","P",2045],["037270","YG PLUS","P",2044],["011500","한농화성","P",2042],["016580","환인제약","P",2040],["212560","네오오토","Q",2035],["217730","강스템바이오텍","Q",2032],["091700","파트론","Q",2020],["339770","교촌에프앤비","P",2016],["230240","에치에프알","Q",2002],["034810","해성산업","Q",1999],["232680","라온로보틱스","Q",1994],["036190","금화피에스시","Q",1992],["000320","노루홀딩스","P",1990],["439960","코스모로보틱스","Q",1986],["007160","사조산업","P",1983],["064550","바이오니아","Q",1982],["003610","방림","P",1978],["033290","로젠","Q",1977],["144510","지씨셀","Q",1973],["000540","흥국화재","P",1963],["237880","클리오","Q",1963],["243070","휴온스","Q",1959],["105840","우진","P",1953],["098070","한텍","Q",1952],["264850","이랜시스","Q",1951],["095570","AJ네트웍스","P",1950],["141000","비아트론","Q",1946],["036890","진성티이씨","Q",1943],["053690","한미글로벌","P",1934],["487570","HS효성","P",1930],["416180","신성에스티","Q",1925],["082800","비보존 제약","Q",1916],["402030","코난테크놀로지","Q",1916],["013120","동원개발","Q",1916],["000480","CR홀딩스","P",1913],["024840","KBI메탈","Q",1910],["136490","선진","P",1909],["053210","스카이라이프","P",1906],["036560","KZ정밀","Q",1903],["482630","삼양엔씨켐","Q",1902],["064820","케이프","Q",1901],["450950","아스테라시스","Q",1900],["462350","이노스페이스","Q",1892],["012860","모베이스전자","Q",1875],["016790","현대사료","Q",1873],["468670","브릴스","Q",1872],["114190","강원에너지","Q",1870],["241520","DSC인베스트먼트","Q",1870],["128820","대성산업","P",1868],["008490","서흥","P",1863],["143240","사람인","Q",1860],["086670","비엠티","Q",1859],["950170","JTC","Q",1857],["001630","종근당홀딩스","P",1851],["484120","도우인시스","Q",1850],["308430","셀비온","Q",1850],["039570","HDC랩스","P",1846],["452450","피아이이","Q",1841],["001080","MH머트리얼즈","P",1840],["009470","삼화전기","P",1839],["039860","나노엔텍","Q",1834],["445090","에이직랜드","Q",1833],["117580","대성에너지","P",1829],["254490","미래반도체","Q",1829],["314930","바이오다인","Q",1828],["168360","펨트론","Q",1827],["067280","멀티캠퍼스","Q",1825],["211270","AP위성","Q",1822],["000680","LS네트웍스","P",1820],["042520","한스바이오메드","Q",1818],["272110","케이엔제이","Q",1818],["488280","에스투더블유","Q",1817],["220100","퓨쳐켐","Q",1815],["003650","미창석유","P",1811],["033530","SJG세종","P",1807],["151860","KG에코솔루션","Q",1802],["180400","DXVX","Q",1801],["351320","넥사다이내믹스","Q",1800],["317330","덕산테코피아","Q",1792],["119610","인터로조","Q",1790],["256840","한국비엔씨","Q",1789],["051630","진양화학","P",1783],["000860","강남제비스코","P",1782],["900140","엘브이엠씨홀딩스","P",1779],["001130","대한제분","P",1778],["003220","대원제약","P",1772],["443670","에스피소프트","Q",1760],["464080","에스오에스랩","Q",1756],["045390","대아티아이","Q",1748],["115500","케이씨에스","Q",1746],["000140","하이트진로홀딩스","P",1745],["041520","이엘씨","Q",1745],["138610","나이벡","Q",1744],["080160","모두투어","Q",1743],["000300","DH오토넥스","P",1740],["102260","동성케미컬","P",1732],["194700","노바렉스","Q",1731],["112290","와이씨켐","Q",1725],["419530","SAMG엔터","Q",1721],["078150","HB테크놀러지","Q",1721],["002100","경농","P",1720],["234080","JW생명과학","P",1720],["451760","컨텍","Q",1720],["004560","현대비앤지스틸","P",1719],["004980","성신양회","P",1719],["052330","코텍","Q",1718],["002150","도화엔지니어링","P",1713],["405100","큐알티","Q",1706],["095500","미래나노텍","Q",1706],["403850","더핑크퐁컴퍼니","Q",1703],["122990","와이솔","Q",1700],["102460","이연제약","P",1699],["204610","티쓰리","Q",1694],["289080","SV인베스트먼트","Q",1693],["357550","석경에이티","Q",1691],["003460","유화증권","P",1690],["049430","코메론","Q",1682],["007860","서연","P",1679],["061090","세나테크놀로지","Q",1676],["245620","EDGC","Q",1671],["067080","대화제약","Q",1668],["035150","백산","P",1667],["038390","레드캡투어","Q",1664],["013990","아가방컴퍼니","Q",1661],["025560","미래산업","P",1658],["016450","한세예스24홀딩스","P",1658],["014940","오리엔탈정공","Q",1654],["004380","삼익THK","P",1650],["092130","이크레더블","Q",1649],["014710","사조씨푸드","P",1646],["005010","휴스틸","P",1644],["234690","녹십자웰빙","Q",1642],["459510","나우로보틱스","Q",1641],["243840","신흥에스이씨","Q",1641],["005160","동국산업","Q",1641],["108380","대양전기공업","Q",1640],["126600","BGF에코머티리얼즈","Q",1640],["115440","우리넷","Q",1636],["300080","플리토","Q",1632],["950140","잉글우드랩","Q",1629],["083930","아바코","Q",1626],["216080","제테마","Q",1620],["000390","SP삼화","P",1619],["353810","이지바이오","Q",1614],["083310","엘오티베큠","Q",1612],["264450","유비쿼스","Q",1609],["104480","티케이케미칼","Q",1602],["090350","노루페인트","P",1598],["261780","아리바이오랩","Q",1598],["066410","버킷스튜디오","Q",1596],["046440","KG파이낸셜","Q",1595],["143160","아이디스","Q",1595],["123410","코리아에프티","Q",1595],["088800","에이스테크","Q",1589],["064850","에프앤가이드","Q",1587],["019010","베뉴지","Q",1583],["089600","KT나스미디어","Q",1583],["061970","LB세미콘","Q",1577],["066620","국보디자인","Q",1575],["020120","키다리스튜디오","P",1572],["314130","지놈앤컴퍼니","Q",1572],["093190","빅솔론","Q",1568],["085910","네오티스","Q",1567],["382800","지앤비에스 에코","Q",1563],["015230","대창단조","P",1561],["213500","한솔제지","P",1557],["388050","지투파워","Q",1557],["041020","폴라리스오피스","Q",1555],["475040","스트라드비젼","Q",1550],["011040","경동제약","Q",1548],["102940","코오롱생명과학","Q",1547],["041920","메디아나","Q",1546],["000520","삼일제약","P",1544],["365270","큐라클","Q",1543],["023910","대한약품","Q",1539],["481070","에이유브랜즈","Q",1537],["396300","HT로보틱스","Q",1537],["484810","티엑스알로보틱스","Q",1534],["094840","슈프리마에이치큐","Q",1534],["072870","메가스터디","Q",1531],["118990","모트렉스","Q",1529],["054210","이랜텍","Q",1520],["004100","태양금속","P",1519],["094820","일진파워","Q",1517],["307180","아이엘","Q",1514],["078070","유비쿼스홀딩스","Q",1511],["054800","아이디스홀딩스","Q",1510],["046120","오르비텍","Q",1508],["007330","푸른저축은행","Q",1507],["065660","안트로젠","Q",1505],["035080","그래디언트","Q",1498],["123330","제닉","Q",1496],["059120","아진엑스텍","Q",1490],["101970","우양에이치씨","Q",1485],["068790","DMS","Q",1484],["446540","메가터치","Q",1483],["150900","파수AI","Q",1481],["382900","범한퓨얼셀","Q",1481],["270660","에브리봇","Q",1481],["071280","로체시스템즈","Q",1481],["293480","하나제약","P",1479],["240550","동방메디컬","Q",1476],["024090","디씨엠","P",1471],["348370","엔켐","Q",1470],["000970","한국주철관","P",1468],["260970","에스앤디","Q",1464],["272550","삼양패키징","P",1462],["000020","동화약품","P",1461],["005960","동부건설","P",1459],["480200","인터엑스","Q",1457],["114840","아이패밀리에스씨","Q",1451],["255220","SG","Q",1450],["017860","DS단석","P",1448],["126730","코칩","Q",1445],["170790","파이오링크","Q",1443],["003830","대한화섬","P",1437],["386380","스카이랩스","Q",1432],["024060","흥구석유","Q",1430],["134580","엔키AX","Q",1425],["037070","파세코","Q",1422],["002170","SYTS","P",1421],["187870","디바이스","Q",1414],["052460","아이크래프트","Q",1413],["036630","세종텔레콤","Q",1413],["004150","한솔홀딩스","P",1407],["084850","아이티엠반도체","Q",1404],["005990","매일홀딩스","Q",1402],["004960","한신공영","P",1400],["199820","제일일렉트릭","Q",1393],["101360","에코앤드림","Q",1391],["003480","한진중공업홀딩스","P",1385],["084990","헬릭스미스","Q",1383],["125020","티씨머티리얼즈","Q",1383],["001540","안국약품","Q",1381],["008350","남선알미늄","P",1377],["126640","화신정공","Q",1376],["179290","엠아이텍","Q",1376],["290690","아리바이오홀딩스","Q",1372],["065680","우주일렉트로","Q",1368],["271160","하나에어로","Q",1362],["036170","에이치엠넥스","Q",1362],["318060","그래피","Q",1360],["149950","아바텍","Q",1359],["285490","노바텍","Q",1356],["004970","신라교역","P",1354],["013890","지누스","P",1353],["023600","삼보판지","Q",1353],["008970","KBI동양철관","P",1349],["032580","피델릭스","Q",1345],["007570","일양약품","P",1344],["067920","이글루","Q",1344],["035610","솔본","Q",1341],["054450","텔레칩스","Q",1337],["274090","켄코아에어로스페이스","Q",1336],["271980","제일약품","P",1335],["042420","네오위즈홀딩스","Q",1335],["107590","미원홀딩스","P",1334],["420610","인텔리빅스","Q",1332],["053580","웹케시","Q",1332],["460850","동국씨엠","P",1330],["049630","재영솔루텍","Q",1329],["015890","태경산업","P",1321],["094280","효성ITX","P",1320],["101170","우림피티에스","Q",1320],["003100","선광","Q",1318],["086890","이수앱지스","Q",1317],["345290","영광와이케이엠씨","Q",1316],["267290","경동도시가스","P",1315],["049950","미래컴퍼니","Q",1313],["005800","신영와코루","P",1312],["059210","메타바이오메드","Q",1309],["418550","제이오","Q",1308],["049960","쎌바이오텍","Q",1305],["220260","켐트로스","Q",1305],["060150","인선이엔티","Q",1301],["049720","고려신용정보","Q",1300],["078000","텔코웨어","P",1295],["462520","조선내화","P",1295],["032940","원익","Q",1295],["115310","인포바인","Q",1293],["163730","핑거","Q",1293],["067290","JW신약","Q",1292],["101530","해태제과식품","P",1288],["004080","신흥","P",1287],["473980","노머스","Q",1286],["432720","퀄리타스반도체","Q",1285],["411080","샌즈랩","Q",1284],["264660","씨앤지하이테크","Q",1284],["282880","코윈로보틱스","Q",1278],["126700","하이비젼시스템","Q",1275],["293780","압타바이오","Q",1274],["142210","유니트론텍","Q",1274],["119830","아이텍","Q",1260],["001780","알루코","P",1258],["051370","인터플렉스","Q",1257],["036690","코맥스","Q",1257],["003520","영진약품","P",1256],["179880","멜콘","Q",1250],["474170","루미르","Q",1249],["210980","SK디앤디","P",1248],["323350","다원넥스뷰","Q",1247],["147830","제룡산업","Q",1246],["071840","롯데하이마트","P",1242],["002420","우양피앤엘","P",1242],["039560","다산네트웍스","Q",1239],["003780","진양산업","P",1238],["267850","아시아나IDT","P",1233],["417010","나노팀","Q",1232],["042500","링네트","Q",1230],["489500","엘케이켐","Q",1227],["445180","퓨릿","Q",1226],["123860","아나패스","Q",1222],["014280","금강공업","P",1220],["408920","메쎄이상","Q",1220],["297890","HB솔루션","Q",1220],["027710","팜스토리","Q",1217],["018470","조일알미늄","P",1216],["086820","바이오솔루션","Q",1215],["138360","앤로보틱스","Q",1214],["310200","애니플러스","Q",1213],["016880","웅진","P",1212],["024800","유성티엔에스","Q",1212],["266690","덕산넵코어스","Q",1211],["321550","티움바이오","Q",1211],["079650","서산","Q",1206],["372170","윤성에프앤씨","Q",1206],["130580","나이스디앤비","Q",1203],["227840","현대코퍼레이션홀딩스","P",1199],["081000","일진다이아","P",1197],["194480","데브시스터즈","Q",1194],["214390","경보제약","P",1192],["267320","나인테크","Q",1191],["102120","어보브반도체","Q",1191],["012610","경인양행","P",1190],["298000","효성화학","P",1189],["016740","두올","P",1189],["950190","고스트스튜디오","Q",1187],["371950","풍원정밀","Q",1186],["251370","와이엠티","Q",1183],["004090","한국석유","P",1181],["235980","메드팩토","Q",1181],["021320","KCC건설","Q",1179],["039840","디오","Q",1179],["205500","원","Q",1174],["003720","삼영","P",1171],["452190","한빛레이저","Q",1170],["417500","제이아이테크","Q",1168],["034590","인천도시가스","P",1164],["092070","디엔에프","Q",1162],["041590","플래스크","Q",1161],["047310","파워로직스","Q",1159],["052860","아이앤씨","Q",1154],["001360","삼성제약","P",1153],["016710","대성홀딩스","P",1152],["053260","금강철강","Q",1151],["006060","화승인더","P",1148],["173130","오파스넷","Q",1148],["009270","신원","P",1147],["474610","RF시스템즈","Q",1145],["009580","무림P&P","P",1143],["049520","유아이엘","Q",1140],["025820","이구산업","P",1139],["002460","HS화성","P",1133],["093640","케이알엠","Q",1133],["338220","뷰노","Q",1127],["053350","이니텍","Q",1116],["209640","와이제이링크","Q",1115],["297090","씨에스베어링","Q",1114],["361390","제노코","Q",1114],["265740","엔에프씨","Q",1113],["002620","제일파마홀딩스","P",1110],["052260","현대바이오랜드","Q",1110],["307750","국전","Q",1109],["413630","씨피시스템","Q",1109],["282720","금양그린파워","Q",1108],["389030","지니너스","Q",1107],["006840","AK홀딩스","P",1106],["067900","와이엔텍","Q",1103],["469610","이노테크","Q",1102],["478340","나라스페이스테크놀로지","Q",1102],["067990","도이치모터스","Q",1101],["259630","엠플러스","Q",1098],["012200","계양전기","P",1095],["362320","청담글로벌","Q",1095],["000490","대동","P",1093],["148150","세경하이테크","Q",1091],["210540","디와이파워","P",1090],["388790","라이콤","Q",1090],["009070","KCTC","P",1086],["002390","한독","P",1086],["125210","아모그린텍","Q",1084],["010280","아이티센엔텍","Q",1084],["013570","디와이","P",1082],["047560","이스트소프트","Q",1082],["089470","HDC현대EP","P",1081],["228850","레이언스","Q",1080],["018120","진로발효","Q",1078],["001520","동양","P",1077],["100700","세운메디칼","Q",1071],["023450","동남합성","P",1066],["419050","삼기에너지솔루션즈","Q",1066],["054050","NH농우바이오","Q",1064],["014530","극동유화","P",1062],["053080","케이엔솔","Q",1062],["388870","파로스아이바이오","Q",1059],["058850","KTcs","P",1058],["038540","상상인","Q",1058],["040300","YTN","Q",1056],["223250","드림씨아이에스","Q",1055],["474650","링크솔루션","Q",1055],["140670","알에스오토메이션","Q",1052],["015590","DKME","P",1050],["248170","샘표식품","P",1048],["084670","동양고속","P",1047],["122450","KX","Q",1047],["048910","대원미디어","Q",1045],["010100","한국무브넥스","P",1044],["214420","토니모리","P",1043],["035000","HS애드","P",1042],["079960","동양이엔피","Q",1041],["063570","NICE인프라","Q",1040],["201490","미투온","Q",1038],["010640","진양폴리","P",1037],["056090","시지메드텍","Q",1035],["037560","LG헬로비전","P",1032],["073560","우리손에프앤지","Q",1030],["073010","케이에스피","Q",1029],["039340","한국경제TV","Q",1029],["021820","세원정공","P",1027],["123690","한국화장품","P",1027],["352090","스톰테크","Q",1027],["042600","새로닉스","Q",1026],["120240","대정화금","Q",1025],["255440","야스","Q",1025],["339950","아이비김영","Q",1025],["048870","시너지이노베이션","Q",1023],["083420","그린케미칼","P",1022],["131030","옵투스제약","Q",1020],["009780","엠에스씨","Q",1017],["086960","MDS테크","Q",1014],["250060","모비스","Q",1013],["156100","엘앤케이바이오","Q",1011],["105740","디케이락","Q",1011],["008700","아남전자","P",1010],["119650","KC코트렐","P",1008],["006620","동구바이오제약","Q",1005],["083500","에프엔에스테크","Q",1004],["105330","케이엔더블유","Q",1000],["017550","수산세보틱스","P",998],["109610","에스와이","Q",998],["950130","엑세스바이오","Q",997],["004250","NPC","P",995],["092220","KEC","P",994],["246720","아스타","Q",994],["396470","워트","Q",993],["079430","현대리바트","P",992],["182360","큐브엔터","Q",992],["033560","블루콤","Q",990],["226590","엠디바이스","Q",986],["032560","황금에스티","P",983],["453450","그리드위즈","Q",983],["104040","디에스엠","Q",979],["498150","엠비디","Q",978],["051360","토비스","Q",977],["061040","알에프텍","Q",977],["418420","라온텍","Q",976],["146320","비씨엔씨","Q",974],["066790","씨씨에스","Q",974],["090850","현대이지웰","Q",968],["086980","쇼박스","Q",967],["068240","다원시스","Q",966],["273060","와이즈버즈","Q",965],["002210","동성제약","P",963],["096250","와이즈넛","Q",963],["241590","화승엔터프라이즈","P",962],["293580","나우IB","Q",962],["095190","신화프리텍","Q",962],["099750","이지케어텍","Q",960],["072950","빛샘전자","Q",959],["008260","NI스틸","P",955],["323990","박셀바이오","Q",954],["012320","경동인베스트","P",953],["486510","글로벌테크놀로지","Q",953],["041460","한국전자인증","Q",949],["108230","톱텍","Q",947],["014440","영보화학","P",944],["041440","현대에버다임","Q",944],["095700","제넥신","Q",943],["389020","자람테크놀로지","Q",942],["017510","세명전기","Q",938],["007540","샘표","P",935],["900300","오가닉티코스메틱","Q",935],["002450","삼익악기","P",932],["056360","코위버","Q",932],["322180","LS티라유텍","Q",931],["088130","동아엘텍","Q",930],["381620","제닉스로보틱스","Q",929],["242040","나무AX","Q",929],["011690","와이투솔루션","P",927],["013520","화승코퍼레이션","P",927],["067830","세이브존I&C","P",925],["032300","한국파마","Q",925],["014790","HL D&I","P",924],["115450","HLB테라퓨틱스","Q",923],["330730","스톤브릿지벤처스","Q",920],["053700","삼보모터스","Q",919],["256940","킵스파마","Q",918],["123040","엠에스오토텍","Q",917],["309960","LB인베스트먼트","Q",916],["299030","하나기술","Q",915],["475580","에이럭스","Q",914],["217270","넵튠","Q",912],["038680","에스넷","Q",909],["040420","정상제이엘에스","Q",909],["008040","사조동아원","P",908],["330350","위더스제약","Q",908],["012790","신일제약","Q",907],["322310","오로스테크놀로지","Q",907],["002200","한국수출포장","P",906],["380550","뉴로핏","Q",905],["070960","모나용평","P",903],["214330","금호에이치티","P",900],["010660","화천기계","P",899],["037350","성도이엔지","Q",899],["131370","알서포트","Q",893],["222040","코스맥스엔비티","Q",893],["014580","태경비케이","P",892],["336680","탑런토탈솔루션","Q",891],["246710","티앤알바이오팹","Q",890],["049480","오픈베이스","Q",888],["058630","엠게임","Q",886],["321370","센서뷰","Q",885],["120030","조선선재","P",882],["004890","동일산업","P",880],["066590","스모트로닉","Q",878],["006660","삼성공조","P",874],["122350","삼기","Q",872],["017650","대림제지","Q",872],["402490","그린리소스","Q",867],["036580","팜스코","P",865],["003010","혜인","P",864],["092040","아미코젠","Q",864],["004650","창해에탄올","Q",864],["900260","로스웰","Q",864],["264900","크라운제과","P",862],["065450","빅텍","Q",860],["478560","블랙야크아이앤씨","Q",859],["058860","KTis","P",857],["333430","일승","Q",857],["001290","상상인증권","P",856],["456070","이엔셀","Q",856],["089230","THE E&M","Q",856],["072020","중앙백신","Q",856],["009300","삼아제약","Q",856],["153890","져스텍","Q",855],["047770","코데즈컴바인","Q",855],["045970","코아시아","Q",855],["101330","모베이스","Q",852],["012800","대창","P",851],["091120","이엠텍","Q",851],["002600","조흥","P",850],["000590","CS홀딩스","P",849],["331380","포커스에이아이","Q",849],["058400","KNN","Q",849],["030960","양지사","Q",849],["140070","서플러스글로벌","Q",847],["205100","엑셈","Q",847],["055490","테이팩스","P",845],["217820","원익피앤이","Q",845],["023900","풍국주정","Q",844],["192250","케이사인","Q",844],["021080","에이티넘인베스트","Q",843],["289930","웨이비스","Q",842],["363280","티와이홀딩스","P",841],["032850","비트컴퓨터","Q",841],["049180","셀루메드","Q",840],["183490","엔지켐생명과학","Q",838],["001210","금호전기","P",837],["074430","아미노로직스","Q",836],["355150","코스텍시스","Q",835],["307930","컴퍼니케이","Q",834],["063170","서울옥션","Q",830],["096240","크레버스","Q",828],["387690","레메디","Q",827],["025620","차AI헬스케어","P",824],["308080","바이젠셀","Q",823],["348350","위드텍","Q",820],["950200","소마젠","Q",819],["093920","서원인텍","Q",817],["023000","삼원강재","P",815],["066430","아이로보틱스","Q",813],["124560","태웅로직스","Q",811],["412540","제일엠앤에스","Q",811],["009180","한솔로지스틱스","P",809],["066310","큐에스아이","Q",809],["078140","대봉엘에스","Q",809],["005860","한일사료","Q",808],["100590","머큐리","Q",807],["013310","아진산업","Q",807],["011370","서한","Q",803],["000180","성창기업지주","P",799],["334970","프레스티지바이오로직스","Q",799],["052420","오성첨단소재","Q",798],["109740","디에스케이","Q",797],["036640","HRS","Q",796],["357230","에이치피오","Q",794],["029480","광무","Q",789],["192440","슈피겐코리아","Q",789],["302550","리메드","Q",788],["139990","아주스틸","P",787],["263720","디앤씨미디어","Q",786],["013700","까뮤이앤씨","P",785],["365330","에스와이스틸텍","Q",785],["234300","에스트래픽","Q",785],["366030","나인앤컴퍼니","Q",784],["019180","티에이치엔","P",783],["016090","대현","P",782],["011280","태림포장","P",780],["106190","하이텍팜","Q",780],["432470","케이엔에스","Q",780],["036010","아비코전자","Q",779],["037760","쎄니트","Q",778],["032540","TJ미디어","Q",777],["086710","선진뷰티사이언스","Q",777],["062970","한국첨단소재","Q",777],["080720","한국유니온제약","Q",776],["331740","아우토크립트","Q",772],["002230","피에스텍","Q",772],["005740","크라운해태홀딩스","P",771],["004840","DRB동일","P",771],["493330","지에프아이","Q",771],["031820","아이티센씨티에스","P",770],["044990","에이치엔에스하이텍","Q",769],["162300","신스틸","Q",769],["317770","엑스페릭스","Q",767],["039980","폴라리스AI","Q",765],["066700","테라젠이텍스","Q",765],["073640","테라사이언스","Q",761],["007590","동방아그로","P",760],["460940","피앤에스로보틱스","Q",759],["493260","옵토닉스","Q",757],["088280","쏘닉스","Q",757],["023800","인지컨트롤스","P",756],["006090","사조오양","P",755],["377480","마음AI","Q",754],["175250","아이큐어","Q",750],["451250","삐아","Q",748],["185490","아이진","Q",747],["126880","제이엔케이글로벌","Q",746],["085670","뉴프렉스","Q",746],["007210","벽산","P",745],["215100","로보로보","Q",745],["001260","남광토건","P",744],["017370","우신시스템","P",744],["037030","파워넷","Q",744],["225530","HC보광산업","Q",743],["418470","KT밀리의서재","Q",743],["006140","피제이전자","Q",742],["004590","한국가구","Q",739],["011700","한신기계","P",738],["010960","삼호개발","P",737],["189330","씨이랩","Q",737],["048530","인트론바이오","Q",737],["002780","진흥기업","P",736],["457550","우진엔텍","Q",736],["007820","엠엑스로보틱스","Q",736],["013870","지엠비코리아","P",734],["052900","KX하이텍","Q",734],["950250","테라뷰","Q",732],["475230","엔알비","Q",731],["226400","오스테오닉","Q",729],["439580","블루엠텍","Q",724],["142280","녹십자엠에스","Q",724],["251120","바이오에프디엔씨","Q",721],["104460","디와이피엔에프","Q",721],["298540","더네이쳐홀딩스","Q",719],["216050","인크로스","Q",718],["234920","자이글","Q",718],["217190","제너셈","Q",718],["198440","강동씨앤엘","Q",716],["004140","동방","P",715],["007980","TP","P",715],["054540","삼영엠텍","Q",715],["166480","코아스템켐온","Q",715],["069730","DSR제강","P",713],["100130","동국S&C","Q",713],["163560","동일고무벨트","P",712],["282620","기도산업","Q",712],["067000","조이시티","Q",712],["137080","나래나노텍","Q",710],["246960","SCL사이언스","Q",706],["025950","동신건설","Q",706],["311320","지오엘리먼트","Q",705],["024880","케이피에프","Q",703],["095720","웅진씽크빅","P",701],["155650","와이엠씨","Q",701],["170030","현대공업","Q",701],["014950","삼익제약","Q",700],["307870","비투엔","Q",700],["253840","수젠텍","Q",697],["263800","데이타솔루션","Q",694],["017480","삼현철강","Q",693],["004830","덕성","P",692],["439270","크리에이츠","Q",692],["172670","에이엘티","Q",692],["100220","비상교육","P",691],["000850","화천기공","P",691],["010470","오리콤","Q",691],["005750","대림바스","P",690],["060310","3S","Q",689],["002700","신일전자","P",686],["100030","인지소프트","Q",686],["317530","에피소드컴퍼니","Q",686],["041930","SY동아","Q",686],["111380","동인기연","P",685],["475430","키스트론","Q",685],["004720","팜젠사이언스","P",684],["011330","유니켐","P",683],["001560","제일연마","P",683],["045660","에이텍","Q",683],["049550","잉크테크","Q",681],["322510","제이엘케이","Q",680],["208140","정다운","Q",680],["011320","유니크","Q",677],["085310","엔케이","P",674],["225190","LK삼양","Q",673],["043710","코스리거글로벌","Q",673],["382150","온코크로스","Q",673],["078890","가온그룹","Q",672],["067570","엔브이에이치코리아","Q",671],["068290","삼성출판사","P",670],["082210","옵트론텍","Q",670],["053280","예스24","Q",670],["060590","씨티씨바이오","Q",670],["357580","아모센스","Q",670],["265560","영화테크","Q",668],["079810","APS이노베이션","Q",667],["435570","에르코스","Q",663],["038110","에코플라스틱","Q",663],["050960","수산아이앤티","Q",663],["357880","SKAI","Q",661],["090470","제이스로보틱스","Q",661],["013360","일성건설","P",660],["027970","한국제지","P",659],["347890","엠엑스온","Q",659],["306620","지아이에스","Q",659],["040910","아이씨디","Q",659],["321820","아티스트컴퍼니","Q",659],["171120","라이온켐텍","Q",658],["419080","엔젯","Q",656],["012700","리드코프","Q",655],["241690","유니테크노","Q",655],["036220","오상헬스케어","Q",654],["039610","화성밸브","Q",654],["054670","대한뉴팜","Q",653],["041910","폴라리스AI파마","Q",652],["137950","제이씨케미칼","Q",651],["024830","세원물산","Q",650],["026150","특수건설","Q",650],["149980","하이로닉","Q",649],["036120","서울평가정보","Q",648],["222110","팬젠","Q",647],["047820","초록뱀미디어","Q",647],["008370","원풍","Q",646],["002720","국제약품","P",645],["104620","노랑풍선","Q",645],["191420","테고사이언스","Q",645],["092300","현우산업","Q",645],["417970","모델솔루션","Q",644],["002220","한일철강","P",643],["443250","레뷰코퍼레이션","Q",643],["011150","CJ씨푸드","P",642],["155660","DSR","P",642],["332370","아이디피","Q",642],["054620","APS","Q",640],["039010","현대에이치티","Q",640],["109860","동일금속","Q",639],["487580","폴레드","Q",637],["228670","레이","Q",635],["063160","종근당바이오","P",634],["025550","한국선재","Q",634],["067370","선바이오","Q",634],["110790","크리스에프앤씨","Q",634],["168330","내츄럴엔도텍","Q",634],["043650","국순당","Q",633],["004780","대륙제관","Q",632],["347000","센코","Q",630],["019540","일지테크","Q",628],["095270","웨이브일렉트로","Q",628],["217330","싸이토젠","Q",628],["064240","홈캐스트","Q",627],["413390","엠오티","Q",626],["417790","트루엔","Q",626],["001840","이화공영","Q",626],["102370","케이옥션","Q",626],["234030","싸이닉솔루션","Q",626],["018500","동원모빌리티","P",620],["039020","이건홀딩스","Q",620],["020710","시공테크","Q",619],["359410","영광","Q",619],["004540","깨끗한나라","P",617],["153710","옵티팜","Q",617],["058820","CMG제약","Q",616],["007610","선도전기","P",615],["084730","팅크웨어","Q",615],["039420","케이엘넷","Q",615],["084680","이월드","P",613],["005670","푸드웰","Q",613],["048770","TPC로보틱스","Q",613],["005870","휴니드","P",612],["065510","휴비츠","Q",612],["424960","스마트레이더시스템","Q",612],["136150","원일티엔아이","Q",611],["036000","예림당","Q",610],["094860","네오리진","Q",610],["009770","삼정펄프","P",609],["203400","에이비온","Q",609],["002800","신신제약","Q",608],["461030","아이엠비디엑스","Q",607],["054040","한국컴퓨터","Q",606],["006980","우성","P",603],["060570","드림어스컴퍼니","Q",603],["006880","신송홀딩스","P",602],["066670","디티씨","Q",602],["000220","유유제약","P",601],["048430","유라테크","Q",599],["348150","고바이오랩","Q",599],["104540","코렌텍","Q",598],["000230","일동홀딩스","P",597],["002760","보락","P",597],["058730","다스코","P",597],["199550","레이저옵텍","Q",597],["037440","희림","Q",596],["024900","디와이덕양","P",594],["024740","한일단조","Q",594],["412350","레이저쎌","Q",594],["019680","대교","P",593],["001020","페이퍼코리아","P",592],["065530","와이어블","Q",592],["089850","유비벨록스","Q",592],["080010","이상네트웍스","Q",592],["071090","하이스틸","P",591],["003580","HLB글로벌","P",590],["063080","컴투스홀딩스","Q",590],["291650","츌립앤사이언스","Q",589],["052790","액토즈소프트","Q",588],["241790","티이엠씨씨엔에스","Q",587],["023810","인팩","P",586],["117670","알파칩스","Q",586],["111710","남화산업","Q",584],["111110","호전실업","P",583],["033130","디지틀조선","Q",582],["088390","이녹스","Q",582],["147760","피엠티","Q",581],["045340","토탈소프트","Q",581],["009200","무림페이퍼","P",580],["208370","셀바스헬스케어","Q",580],["451220","아이엠티","Q",580],["950220","네오이뮨텍","Q",580],["038460","바이오스마트","Q",580],["081150","티플랙스","Q",580],["053620","태양","Q",580],["054930","유신","Q",579],["004450","삼화왕관","P",578],["214680","디알텍","Q",578],["187790","나노","Q",578],["318160","셀바이오휴먼텍","Q",575],["014470","부방","Q",573],["251630","브이원텍","Q",571],["465480","인스피언","Q",571],["010240","흥국","Q",570],["027050","코리아나","Q",570],["129260","인터지스","P",568],["097800","윈팩","Q",568],["014160","대영포장","P",567],["192410","오늘이엔엠","Q",565],["303360","프로티아","Q",564],["263690","디알젬","Q",563],["123420","위메이드플레이","Q",563],["067170","오텍","Q",560],["355690","에이텀","Q",559],["396270","넥스트칩","Q",558],["020760","일진디스플","P",555],["340930","성원에너텍","Q",555],["066980","한성크린텍","Q",555],["184230","SGA솔루션즈","Q",555],["004770","써니전자","P",554],["128660","피제이메탈","Q",554],["347740","피엔케이피부임상연구센타","Q",554],["004440","삼일씨엔에스","P",551],["037950","엘컴텍","Q",551],["448710","코츠테크놀로지","Q",550],["096350","대창솔루션","Q",550],["417030","니어스랩","Q",550],["123010","MSDI","Q",549],["214260","라파스","Q",549],["075180","새론오토모티브","P",548],["007680","대원","Q",548],["217480","에스디생명공학","Q",548],["232830","아이티센피엔에스","Q",548],["480370","씨케이솔루션","P",547],["294630","서남","Q",547],["495910","이에스티","Q",547],["360070","탑머티리얼","Q",547],["033320","제이씨현시스템","Q",546],["036670","삼양케이씨아이","Q",541],["187420","HLB제넥스","Q",540],["382840","원준","Q",540],["205470","휴마시스","Q",538],["347860","알체라","Q",537],["260930","씨티케이","Q",536],["044340","위닉스","Q",536],["483350","딜리셔스","Q",536],["079980","휴비스","P",535],["064800","포니링크","Q",534],["460870","에스엠씨지","Q",534],["277880","티에스아이","Q",534],["010040","한국내화","P",533],["002410","범양건영","P",532],["059270","해성에어로보틱스","Q",532],["214270","FSN","Q",532],["006890","태경케미컬","P",530],["000950","전방","P",530],["459100","위츠","Q",529],["352910","오비고","Q",527],["039240","경남스틸","Q",527],["278650","HLB바이오스텝","Q",526],["291230","컴투스엔","Q",526],["033230","인성정보","Q",525],["228340","동양파일","Q",525],["025530","SJM홀딩스","P",523],["420570","제이투케이바이오","Q",523],["389140","포바이포","Q",522],["315640","딥노이드","Q",521],["000440","중앙에너비스","Q",521],["094850","참좋은여행","Q",521],["294140","레몬","Q",521],["109070","주성코퍼레이션","P",520],["487400","케이앤에스아이앤씨","Q",520],["299170","더블유에스아이","Q",519],["175140","아고스","Q",519],["303810","동국생명과학","Q",519],["038010","제일테크노스","Q",518],["476040","오가노이드사이언스","Q",518],["263600","덕우전자","Q",517],["238120","얼라인드","Q",516],["091590","남화토건","Q",515],["288180","케이피항공산업","Q",515],["430690","한싹","Q",515],["382480","지아이텍","Q",514],["007370","진양제약","Q",514],["109670","씨싸이트","Q",512],["053270","구영테크","Q",512],["072130","유엔젤","P",509],["273640","와이엠텍","Q",509],["250030","진코스텍","Q",509],["046310","백금T&A","Q",508],["107600","새빗켐","Q",507],["061250","화일약품","Q",507],["457370","한켐","Q",505],["393970","대진첨단소재","Q",504],["302430","이노메트리","Q",503],["337930","젝시믹스","Q",502],["016250","SGC E&C","Q",500],["008830","대동기어","Q",500],["418250","시큐레터","Q",500],["092440","기신정기","P",499],["391710","코닉오토메이션","Q",499],["024950","삼천리자전거","Q",499],["221800","지구홀딩스","Q",499],["004410","서울식품","P",498],["163280","에어레인","Q",498],["014970","삼륭물산","Q",498],["123700","SJM","P",496],["463020","뉴엔AI","Q",496],["007280","한국특강","P",495],["109080","옵티시스","Q",495],["053050","지에스이","Q",492],["065170","비엘팜텍","Q",491],["307280","원바이오젠","Q",488],["314140","알피바이오","Q",488],["317830","에스피시스템스","Q",488],["088910","동우팜투테이블","Q",486],["318020","포인트모바일","Q",486],["011000","진원생명과학","P",485],["215360","우리산업","Q",485],["094940","푸른로보틱스","Q",484],["105760","포스뱅크","Q",484],["009320","아진전자부품","P",482],["900270","헝셩그룹","Q",482],["048550","SM C&C","Q",482],["011390","부산산업","P",481],["003310","대주산업","Q",481],["001550","조비","P",480],["393210","토마토시스템","Q",479],["015710","코콤","Q",478],["063440","SM Life Design","Q",476],["299660","셀리드","Q",474],["208640","썸에이지","Q",473],["229000","젠큐릭스","Q",473],["050120","ES큐브","Q",472],["043610","KT지니뮤직","Q",472],["012690","모나리자","P",471],["046210","HLB파나진","Q",471],["021050","서원","P",470],["023440","제이스코홀딩스","Q",470],["119500","포메탈","Q",469],["010770","평화홀딩스","P",468],["053450","세코닉스","Q",468],["408470","한패스","Q",467],["331920","셀레믹스","Q",467],["032960","동일기연","Q",467],["101140","인바이오젠","P",465],["222420","쎄노텍","Q",465],["069460","대호에이엘","P",463],["127710","아시아경제","Q",463],["019990","에너토크","Q",462],["189980","흥국에프엔비","Q",461],["227950","엔투텍","Q",461],["068330","일신바이오","Q",459],["002870","신풍","P",456],["051390","YW","Q",456],["084870","TBH글로벌","P",454],["114450","그린생명과학","Q",454],["370090","퓨런티어","Q",454],["040610","SG&G","Q",453],["464490","쿼드메디슨","Q",453],["413640","비아이매트릭스","Q",451],["453860","에이에스텍","Q",451],["129890","앱코","Q",450],["290740","액트로","Q",450],["036090","위지트","Q",450],["074610","이엔플러스","P",448],["290660","다이나믹솔루션","Q",447],["122310","제노레이","Q",447],["263700","원익에이치앤엑스","Q",447],["394420","리센스메디컬","Q",446],["204840","지엘팜텍","Q",446],["440290","HB인베스트먼트","Q",446],["069640","한세엠케이","P",444],["290270","휴네시온","Q",443],["145170","노브랜드","Q",441],["288330","파라택시스코리아","Q",441],["046940","우원개발","Q",441],["054300","팬스타엔터프라이즈","Q",441],["476080","M83","Q",440],["049080","기가레인","Q",440],["086040","바이오톡스텍","Q",440],["033340","좋은사람들","Q",439],["189690","포시에스","Q",439],["071670","에이테크솔루션","Q",439],["131400","이브이첨단소재","Q",438],["089790","제이티","Q",437],["434480","모니터랩","Q",436],["002140","고려산업","P",434],["143540","영우디에스피","Q",431],["002290","삼일기업공사","Q",431],["005320","온타이드","P",430],["317850","대모","Q",430],["019550","SBI인베스트먼트","Q",429],["083550","케이엠","Q",429],["261520","이지스","Q",428],["001620","케이비아이동국실업","P",427],["033310","엠투엔","Q",427],["053160","프리엠스","Q",427],["384470","코어라인소프트","Q",427],["000910","유니온","P",425],["040350","크레오에스지","Q",425],["024910","경창산업","Q",424],["053980","오상자이엘","Q",424],["372910","한컴라이프케어","P",422],["002360","SH에너지화학","P",422],["007530","와이엠","Q",422],["060560","HC홈센타","Q",421],["333620","엔시스","Q",420],["186230","그린플러스","Q",419],["003080","SB성보","P",415],["072990","에이치시티","Q",414],["073110","엘엠에스","Q",414],["019490","엑시큐어하이트론","P",413],["250000","보라티알","Q",412],["378850","화승알앤에이","P",410],["479960","위너스일렉","Q",410],["066900","디에이피","Q",409],["191410","육일씨엔에쓰","Q",409],["045510","정원엔시스","Q",408],["094970","제이엠티","Q",408],["263810","상신전자","Q",406],["452400","이닉스","Q",405],["340810","시선AI","Q",405],["014990","인디에프","P",404],["017040","광명전기","P",404],["040160","누리플렉스","Q",404],["140520","대창스틸","Q",402],["219550","디와이디","Q",401],["256150","한독크린텍","Q",401],["179900","유티아이","Q",401],["022220","티케이지애강","Q",400],["424980","마이크로투나노","Q",400],["049470","비트플래닛","Q",400],["086060","진바이오텍","Q",400],["900110","딥커머스","Q",399],["900120","씨엑스아이","Q",399],["134790","시디즈","P",398],["025880","케이씨피드","Q",398],["217500","러셀","Q",398],["064090","인크레더블버즈","Q",397],["050110","캠시스","Q",397],["049830","승일","Q",397],["466410","사이냅소프트","Q",396],["348080","큐라티스","Q",396],["002920","유성기업","P",395],["376290","씨유테크","Q",395],["263020","디케이앤디","Q",394],["203450","유니온바이오메트릭스","Q",394],["008420","문배철강","P",393],["356890","싸이버원","Q",393],["081180","쎄크","Q",392],["160550","NEW","Q",392],["311690","CJ 바이오사이언스","Q",391],["027040","서울전자통신","Q",391],["051980","중앙첨단소재","Q",390],["348030","모비릭스","Q",389],["131090","시큐브","Q",389],["178780","일월지엠엘","Q",389],["092780","DYP","P",387],["042110","에스씨디","Q",387],["189860","서전기전","Q",387],["014190","원익큐브","Q",386],["091440","한울소재과학","Q",386],["099520","DGI","Q",384],["065130","탑엔지니어링","Q",383],["133750","메가엠디","Q",383],["056700","신화인터텍","Q",382],["246690","TS인베스트먼트","Q",382],["033170","시그네틱스","Q",381],["190650","코리아에셋투자증권","Q",380],["258610","케일럼","Q",380],["361570","알비더블유","Q",380],["360350","코셈","Q",380],["289220","자이언트스텝","Q",380],["321260","프로이천","Q",379],["446070","유니드비티플러스","P",377],["008870","금비","P",377],["471820","셀로맥스사이언스","Q",375],["038070","서린바이오","Q",375],["261200","덴티스","Q",375],["099410","동방선기","Q",375],["263770","유에스티","Q",374],["009190","대양금속","P",373],["106240","파인테크닉스","Q",373],["004910","조광페인트","P",372],["023960","에쓰씨엔지니어링","P",372],["457600","벡트로보틱스","Q",372],["220180","폴라리스AI핸디","Q",372],["023350","한국종합기술","P",371],["070590","인티큐브","Q",371],["027830","대성창투","Q",371],["078860","아이오케이이엔엠","Q",371],["049800","우진플라임","P",369],["419120","산돌","Q",368],["090080","평화산업","P",366],["002630","오리엔트바이오","P",366],["041650","상신브레이크","P",366],["100660","서암기계공업","Q",366],["417860","오브젠","Q",366],["450330","하스","Q",366],["460470","아이빔테크놀로지","Q",364],["224110","에이텍모빌리티","Q",364],["042040","케이피엠테크","Q",364],["900340","윙입푸드","Q",364],["900250","크리스탈신소재","Q",363],["011230","삼화전자","P",362],["463480","모티브링크","Q",362],["159580","제로투세븐","Q",362],["234100","폴라리스세원","Q",361],["032790","엠젠솔루션","Q",361],["277070","린드먼아시아","Q",361],["019770","서연탑메탈","Q",361],["446840","지슨","Q",361],["359090","씨엔알리서치","Q",360],["042940","상지건설","Q",360],["284620","카이노스메드","Q",360],["026940","부국철강","P",359],["004060","SG세계물산","P",357],["068940","셀피글로벌","Q",357],["212710","아이에스티이","Q",357],["256630","포인트엔지니어링","Q",357],["088790","진도","P",355],["044960","이글벳","Q",354],["007460","에이프로젠","P",353],["263050","유틸렉스","Q",353],["198080","캐프","Q",353],["017180","명문제약","P",352],["009810","MDS스피어","P",351],["076610","해성옵틱스","Q",351],["002070","비비안","P",350],["352700","씨앤투스","Q",350],["221980","케이디켐","Q",349],["027740","마니커","P",348],["239610","에이치엘사이언스","Q",348],["057540","옴니시스템","Q",347],["332290","누보","Q",346],["397810","애드포러스","Q",345],["066130","하츠","Q",345],["084650","랩지노믹스","Q",344],["237820","플레이디","Q",344],["000890","보해양조","P",343],["037230","한국팩키지","Q",343],["072470","우리산업홀딩스","Q",343],["064480","브리지텍","Q",343],["013000","세우글로벌","P",342],["148930","에이치와이티씨","Q",342],["258790","소프트캠프","Q",342],["012620","원일특강","Q",341],["024120","KB오토시스","Q",341],["096630","에스코넥","Q",340],["188260","세니젠","Q",339],["236810","엔비티","Q",338],["221840","하이즈항공","Q",338],["052600","한네트","Q",337],["143210","핸즈코퍼레이션","P",336],["079190","케스피온","Q",335],["169330","엠브레인","Q",335],["200780","비씨월드제약","Q",335],["173940","에프엔씨엔터","Q",335],["450520","인스웨이브","Q",335],["296640","이노에이엑스","Q",335],["014570","고려제약","Q",334],["153460","네이블","Q",334],["317690","퀀타매트릭스","Q",334],["045060","오공","Q",333],["060850","영림원소프트랩","Q",333],["059100","아이컴포넌트","Q",331],["187270","신화콘텍","Q",331],["050860","아세아텍","Q",330],["012280","영화금속","P",329],["101240","씨큐브","Q",329],["071850","캐스텍코리아","Q",329],["320000","한울반도체","Q",329],["011420","갤럭시아에스엠","P",328],["078590","휴림에이텍","Q",327],["365660","레몬헬스케어","Q",326],["089140","넥스턴앤롤코리아","Q",326],["364950","에이아이코리아","Q",326],["225220","제놀루션","Q",326],["123570","이엠넷","Q",326],["099390","브레인즈컴퍼니","Q",325],["020180","대신정보통신","Q",325],["001070","대한방직","P",324],["037370","EG","Q",324],["136410","아셈스","Q",323],["006740","블루산업개발","P",322],["387570","파인메딕스","Q",322],["199480","뱅크웨어글로벌","Q",322],["208350","지란지교시큐리티","Q",320],["081580","성우전자","Q",320],["336060","웨이버스","Q",320],["065500","오리엔트정공","Q",320],["012170","아센디오","P",319],["459550","알트","Q",319],["219420","링크제니시스","Q",319],["038950","파인디지털","Q",319],["065440","이루온","Q",318],["097870","효성오앤비","Q",318],["238090","앤디포스","Q",318],["033830","티비씨","Q",317],["000760","이화산업","P",316],["052220","iMBC","Q",316],["373200","엑스플러스","Q",316],["301300","바이브컴퍼니","Q",316],["005820","원림","P",315],["051490","나라엠앤디","Q",315],["021650","한국큐빅","Q",314],["006920","모헨즈","Q",313],["068050","팬엔터테인먼트","Q",313],["131220","대한과학","Q",312],["258830","세종메디칼","Q",312],["262260","에이프로","Q",311],["065690","파커스","Q",311],["153490","우리이앤엘하루틴","Q",310],["215090","솔디펜스","Q",310],["177900","쓰리에이로직스","Q",310],["290720","푸드나무","Q",309],["011300","우성머티리얼스","P",308],["075130","플랜티넷","Q",308],["003060","에이프로젠바이오로직스","P",307],["218150","미래생명자원","Q",306],["033250","체시스","P",304],["073570","리튬포어스","Q",304],["363250","진시스템","Q",303],["333050","이노테나","Q",303],["246250","에스엘에스바이오","Q",302],["045300","성우테크론","Q",302],["007110","일신석재","P",301],["452160","제이엔비","Q",301],["335810","프리시젼바이오","Q",300],["373160","데이원컴퍼니","Q",300],["376980","원티드랩","Q",299],["082850","우리바이오","Q",299],["080520","오디텍","Q",299],["262840","아이퀘스트","Q",298],["087600","픽셀플러스","Q",298],["452300","캡스톤파트너스","Q",298],["121890","에스디시스템","Q",298],["317870","엔바이오니아","Q",298],["031310","아이즈비전","Q",297],["060540","에스에이티","Q",297],["310870","디와이씨","Q",296],["196450","코아시아씨엠","Q",295],["008250","이건산업","P",294],["064520","테크엘","Q",294],["260660","알리코제약","Q",294],["171010","램테크놀러지","Q",294],["010400","우진아이엔에스","P",293],["069140","누리플랜","Q",293],["133820","화인베스틸","P",292],["197140","디지캡","Q",292],["053950","경남제약","Q",292],["239890","피엔에이치테크","Q",292],["014910","성문전자","P",291],["204020","그리티","Q",291],["290670","대보마그네틱","Q",291],["051780","큐로홀딩스","Q",291],["012160","영흥","P",290],["304840","타임X AI","Q",290],["207760","미스터블루","Q",290],["002880","디와이에이","P",289],["067010","이씨에스","Q",289],["075970","동국알앤에스","Q",289],["475460","미트박스","Q",289],["057030","YBM넷","Q",288],["033540","파라텍","Q",287],["318410","비비씨","Q",287],["277410","인산가","Q",287],["408900","스튜디오미르","Q",286],["025890","한국주강","P",285],["066360","체리부로","Q",285],["223310","한국첨단솔루션","Q",285],["290120","DH오토리드","Q",284],["270870","뉴트리","Q",284],["215380","콜마바이오텍","Q",282],["043220","티에스넥스젠","Q",282],["016670","디모아","Q",282],["065950","웰크론","Q",281],["196300","HLB펩","Q",281],["452200","민테크","Q",280],["031510","오스템","Q",280],["035460","기산텔레콤","Q",279],["090410","덕신이피씨","Q",279],["900070","글로벌에스엠","Q",279],["026040","제이에스티나","Q",278],["317240","TS트릴리온","Q",278],["208710","포톤","Q",277],["109820","진매트릭스","Q",277],["196700","웹스","Q",277],["088340","유라클","Q",277],["039290","인포뱅크","Q",276],["046390","삼화네트웍스","Q",276],["104200","NHN벅스","Q",275],["047400","유니온머티리얼","P",274],["090370","메타랩스","P",274],["140430","카티스","Q",274],["038620","위즈코프","Q",274],["009460","한창제지","P",273],["016920","카스","Q",273],["093380","풍강","Q",272],["099220","SDN","Q",272],["134060","이퓨쳐","Q",272],["036420","콘텐트리중앙","P",271],["083790","CG인바이츠","Q",271],["043590","웰킵스하이텍","Q",271],["049120","파인디앤씨","Q",271],["195500","마니커에프앤지","Q",271],["122690","서진오토모티브","Q",269],["069410","엔텔스","Q",268],["464280","티디에스팜","Q",268],["127980","화인써키트","Q",268],["030720","동원수산","P",267],["043910","자연과환경","Q",266],["367000","플래티어","Q",266],["072770","멤레이비티","Q",266],["271830","팸텍","Q",266],["044780","에이치케이","Q",264],["247660","나노씨엠에스","Q",264],["318010","팜스빌","Q",264],["024070","WISCOM","P",262],["406820","뷰티스킨","Q",262],["047080","한빛소프트","Q",262],["006370","대구백화점","P",261],["219750","한국비티비","Q",261],["080530","코디","Q",261],["128540","에코캡","Q",261],["039740","한국정보공학","Q",261],["115160","휴맥스","Q",260],["054780","키이스트","Q",260],["079000","와토스코리아","Q",260],["096690","에이루트","Q",259],["025440","DH오토웨어","Q",259],["298060","풍전약품","Q",258],["006570","대림통상","P",257],["462310","뉴키즈온","Q",257],["222980","한국맥널티","Q",256],["388610","지에프씨생명과학","Q",256],["091340","S&K글로벌","Q",256],["297570","아틀라스링크","Q",256],["065370","위세아이텍","Q",255],["068100","케이웨더","Q",255],["079170","한창산업","Q",254],["007770","한일화학","Q",254],["130500","GH신소재","Q",253],["038870","에코심플렉스","Q",252],["900310","컬러레이","Q",252],["200350","스튜디오쏠쏠","Q",252],["363260","모비데이즈","Q",252],["208860","다산디엠씨","Q",250],["407400","꿈비","Q",248],["016600","큐캐피탈","Q",248],["053290","NE능률","Q",247],["365590","하이딥","Q",247],["032750","삼진","Q",247],["263920","휴엠앤씨","Q",246],["146060","율촌","Q",246],["139670","키네마스터","Q",246],["432430","와이랩","Q",246],["037330","인지디스플레","Q",245],["200230","텔콘RF제약","Q",244],["417180","핑거스토리","Q",243],["188040","바이오포트","Q",243],["123840","뉴온","Q",243],["311390","네오크레마","Q",242],["057680","티사이언티픽","Q",242],["179530","애드바이오텍","Q",242],["148250","스퀘어텍","Q",242],["206560","덱스터","Q",241],["023150","MH에탄올","P",240],["317120","라닉스","Q",240],["469750","아이비젼웍스","Q",239],["114630","폴라리스우노","Q",239],["415380","스튜디오삼익","Q",239],["063760","이엘피","Q",239],["058110","멕아이씨에스","Q",238],["043200","파루","Q",238],["014130","한익스프레스","P",237],["177830","파버나인","Q",237],["462980","아이지넷","Q",237],["060380","동양에스텍","Q",237],["115480","씨유메디칼","Q",237],["073540","에프알텍","Q",236],["091970","LSK아이로봇","Q",236],["362990","드림인사이트","Q",236],["017000","신원종합개발","Q",235],["274400","이노시뮬레이션","Q",235],["019570","GMI벤처","Q",234],["009310","참엔지니어링","P",233],["300120","라온피플","Q",233],["378800","샤페론","Q",233],["000040","다이나맥","P",232],["007720","소노스퀘어","Q",232],["002680","한탑","Q",232],["053060","세동","Q",232],["001810","무림SP","Q",232],["032280","삼일","Q",231],["033050","제이엠아이","Q",230],["090150","아이윈","Q",230],["051380","피씨디렉트","Q",230],["290090","트윔","Q",230],["138070","신진에스엠","Q",229],["424760","벨로크","Q",229],["007120","미래아이앤지","P",228],["267790","배럴","Q",228],["004920","씨아이테크","P",227],["210120","빅텐츠","Q",227],["067730","로지시스","Q",227],["008470","부스타","Q",225],["004870","티웨이홀딩스","P",224],["130740","티피씨글로벌","Q",224],["089150","케이씨티","Q",224],["318000","KBG","Q",224],["226340","본느","Q",224],["021040","대호특수강","Q",224],["275630","에스에스알","Q",223],["351330","이삭엔지니어링","Q",222],["187220","디티앤씨","Q",222],["003680","한성기업","P",221],["098660","에스티오","Q",221],["368970","오에스피","Q",220],["021880","메이슨캐피탈","Q",220],["066910","손오공","Q",220],["109960","앱토크롬","Q",219],["013720","청보","Q",219],["076080","웰크론한텍","Q",218],["048470","대동스틸","Q",218],["432980","엠에프씨","Q",218],["351870","차이커뮤니케이션","Q",217],["303530","이노뎁","Q",217],["105550","엣지파운드리","Q",216],["032860","더라미","Q",216],["093240","형지엘리트","P",215],["032800","판타지오","Q",215],["458350","에스팀","Q",214],["373170","엠아이큐브솔루션","Q",214],["444530","심플랫폼","Q",214],["290560","파라택시스이더리움","Q",213],["308170","씨티알모빌리티","P",212],["043340","에쎈테크","Q",212],["464580","닷밀","Q",212],["032080","아즈텍WB","Q",212],["290520","신도기연","Q",212],["103840","우양","Q",211],["131180","딜리","Q",210],["069920","엑시온그룹","Q",210],["389680","유디엠텍","Q",210],["016100","리더스코스메틱","Q",210],["192390","윈하이텍","Q",209],["038880","아이에이","Q",209],["154030","아시아종묘","Q",209],["322780","코퍼스코리아","Q",209],["009620","삼보산업","Q",209],["011090","에넥스","P",208],["376180","피코그램","Q",208],["033200","모아텍","Q",208],["361670","삼영에스앤씨","Q",208],["118000","메타케어","P",207],["131100","티엔엔터테인먼트","Q",207],["276730","한울앤제주","Q",206],["464500","아이언디바이스","Q",206],["001380","SG글로벌","P",205],["368600","아이씨에이치","Q",205],["065060","지엔코","Q",205],["017250","인터엠","Q",204],["036480","대성미생물","Q",204],["039310","세중","Q",204],["403490","우듬지팜","Q",204],["018620","우진비앤지","Q",204],["438700","버넥트","Q",204],["101680","한국정밀기계","Q",203],["018700","졸스","Q",203],["014100","메디앙스","Q",203],["027580","상보","Q",203],["002690","동일제강","P",202],["193250","링크드","Q",202],["018680","서울제약","Q",202],["237750","피앤씨테크","Q",202],["123750","알톤","Q",200],["015020","이스타코","P",199],["475660","에스켐","Q",199],["088290","이원컴포텍","Q",199],["154040","다산솔루에타","Q",199],["405920","나라셀라","Q",199],["226330","신테카바이오","Q",198],["035200","프럼파스트","Q",198],["342870","오아","Q",198],["069330","유아이디","Q",197],["238200","비피도","Q",197],["440320","오픈놀","Q",197],["286750","나노실리칸첨단소재","Q",197],["352940","인바이오","Q",196],["238490","힘스","Q",196],["198940","한주라이트메탈","Q",195],["032680","소프트센","Q",195],["050090","비케이홀딩스","Q",194],["083470","이엠앤아이","Q",194],["073190","듀오백","Q",194],["037400","우리엔터프라이즈","Q",193],["344860","이노진","Q",192],["214610","롤링스톤","Q",192],["148780","비큐AI","Q",192],["101400","엔시트론","Q",192],["215480","토박스코리아","Q",192],["241840","에이스토리","Q",191],["227610","아우딘퓨쳐스","Q",191],["050760","에스폴리텍","Q",191],["254120","자비스","Q",191],["383930","디티앤씨알오","Q",190],["137940","넥스트아이","Q",190],["038060","루멘스바이오스","Q",190],["377330","이지트로닉스","Q",189],["043360","디지아이","Q",187],["279600","미디어젠","Q",187],["031860","디에이치엑스컴퍼니","Q",187],["328380","솔트웨어","Q",187],["005360","모나미","P",186],["113810","디젠스","Q",186],["009140","케이아이이","P",185],["431190","케이쓰리아이","Q",185],["257370","피엔티엠에스","Q",185],["085810","알티캐스트","Q",185],["054940","엑사이엔씨","Q",182],["429270","시지트로닉스","Q",181],["083660","CSA 코스믹","Q",181],["331520","밸로프","Q",181],["376930","노을","Q",181],["365900","브이씨","Q",178],["340440","세림B&G","Q",177],["052300","오션인더블유","Q",177],["008600","윌비스","P",176],["009440","KC그린홀딩스","P",176],["195990","루트K","Q",176],["419540","비스토스","Q",176],["083640","인콘","Q",175],["347770","핌스","Q",175],["377030","비트맥스","Q",174],["023790","동일스틸럭스","Q",173],["288620","에스프리즘","Q",171],["080470","성창오토텍","Q",170],["054090","삼진엘앤디","Q",170],["054220","비츠로시스","Q",168],["241820","피씨엘","Q",168],["004270","남성","P",166],["084440","유비온","Q",165],["353590","오토앤","Q",165],["372800","아이티아이즈","Q",164],["225590","패션플랫폼","Q",164],["065150","대산F&B","Q",164],["095910","에스에너지","Q",163],["110020","전진바이오팜","Q",163],["001420","태원물산","P",162],["115570","스타플렉스","Q",160],["306040","에스제이그룹","Q",159],["065650","하이퍼코퍼레이션","Q",158],["239340","이스트에이드","Q",157],["079950","인베니아","Q",156],["092600","앤씨앤","Q",156],["024940","PN풍년","Q",155],["309930","온길 넥스트","Q",154],["418620","E8","Q",154],["006490","프리티","P",153],["023770","플레이위드","Q",152],["030350","드래곤플라이","Q",152],["020400","대동금속","Q",151],["048830","엔피케이","Q",150],["101000","KS인더스트리","Q",149],["215790","이노인스트루먼트","Q",146],["398120","에스지헬스케어","Q",146],["060900","에이전트AI","Q",146],["252500","세화피앤씨","Q",145],["115530","씨엔플러스","Q",145],["462510","라메디텍","Q",143],["405000","플라즈맵","Q",143],["025750","한솔홈데코","P",140],["054410","케이피티유","Q",140],["096870","엘디티","Q",136],["352770","셀레스트라","Q",136],["354200","엔젠바이오","Q",136],["013810","스페코","Q",135],["244460","올리패스","Q",134],["103230","에스앤더블류","Q",133],["044480","빌리언스","Q",132],["006200","한국전자홀딩스","P",129],["355390","크라우드웍스","Q",127],["054180","중앙오션","Q",127],["009730","이렘","Q",125],["101670","하이드로리튬","Q",124],["070300","퀀텀레일","Q",124],["065570","삼영이엔씨","Q",123],["373110","엑셀세라퓨틱스","Q",121],["012340","뉴인텍","Q",120],["002820","SUN&L","P",117],["465770","STX그린로지스","P",116],["060230","제이케이시냅스","Q",115],["045520","크린앤사이언스","Q",115],["303030","지니틱스","Q",110],["019660","글로본","Q",108],["024890","대원화성","P",106],["060480","국일신동","Q",106],["043100","알파AI","Q",105],["071950","코아스","P",104],["034940","조아제약","Q",103],["270520","앱튼","Q",102],["305090","마이크로디지탈","Q",102],["455180","케이지에이","Q",101],["115610","이미지스","Q",100],["335870","윙스풋","Q",98],["145210","다이나믹디자인","P",95],["340360","다보링크","Q",95],["106080","케이이엠텍","Q",95],["131760","파인텍","Q",93],["006050","국영지앤엠","Q",92],["353190","휴럼","Q",90],["001000","신라섬유","Q",89],["065770","CS","Q",88],["060260","뉴보텍","Q",88],["224060","더코디","Q",88],["038530","케이바이오랩스","Q",87],["285800","진영","Q",87],["067770","세진티에스","Q",87],["056730","CNT85","Q",86],["377220","프롬바이오","Q",86],["177350","베셀","Q",83],["015260","에이엔피","P",81],["087260","모바일어플라이언스","Q",80],["035620","바른손이앤에이","Q",78],["308100","형지글로벌","Q",78],["199730","바이오인프라","Q",76],["079970","투비소프트","Q",76],["026910","광진실업","Q",75],["289010","아이스크림에듀","Q",73],["065420","에스아이리소스","Q",73],["240600","유진테크놀로지","Q",72],["276040","스코넥","Q",71],["250930","예선테크","Q",70],["044380","주연테크","P",61],["291810","핀텔","Q",57],["044180","KD","Q",55],["313760","캐리","Q",52],["001770","SHD","P",48],["900100","파이온엑스","Q",48],["052770","아이톡시","Q",45],["225430","케이엠제약","Q",45],["025870","신라에스지","Q",42],["288980","모아데이타","Q",39],["011080","형지I&C","Q",37],["058450","한주에이알티","Q",32],["142760","모아라이프플러스","Q",25],["035290","골드앤에스","Q",18],["312610","에이에프더블류","Q",7]]}; });
__def("versus", function (module, exports, require, __dirname) {
'use strict';
// '장타 · 단타 비교'(2026-12-28 사용자 결정: 장타 = 미국 S&P500, 단타 = top5). 실제 기록만 쓰고 추정하지 않는다.
//  1) 내 계좌 vs 전부 장타(TIGER 미국S&P500 360750)  2) 단타 vs 국내 시장(KODEX 200)  3) 단타로 번 돈 vs 그 돈을 장타에 넣었다면
// 기준점은 12-28 직전 거래일 마감. 분배금·세금은 뺀 가격 변화다.
const START = '2026-12-28', SP = '360750', K2 = '069500';

// history: 엔진의 하루 기록 [{ date, equity, nav, bm }], top5: 데스크의 하루 기록 [{ day, start, end, in, ret }]
function versus({ history = [], top5 = [], start = START }) {
  const ok = history.filter((e) => e.bm?.[SP] > 0 && e.bm?.[K2] > 0 && (e.nav ?? e.equity) > 0);
  const base = ok.filter((e) => e.date < start).at(-1) || ok[0], after = base ? ok.filter((e) => e.date > base.date) : [];
  if (!base) return null;
  const v = (e) => e.nav ?? e.equity, b = after.at(-1);
  if (!b) return { since: base.date, days: 0 };
  const by = new Map(top5.map((d) => [d.day, d]));
  let nav = 1, won = 0, alt = 0, n = 0, k2 = 1, all = base.equity, prev = history[history.indexOf(base)];
  for (const e of history.filter((x) => x.date > base.date && x.date <= b.date && v(x) > 0)) {
    const r = (c) => (e.bm?.[c] > 0 && prev.bm?.[c] > 0 ? e.bm[c] / prev.bm[c] - 1 : null), s = r(SP), k = r(K2);
    all = all * (1 + (s ?? 0)) + e.equity - prev.equity * v(e) / v(prev);   // 전부 S&P500이었다면: 넣고 뺀 돈은 똑같이 넣고 뺀다
    const d = by.get(e.date), cap = d ? d.start + (d.in || 0) : 0;   // 그날 단타에 들어가 있던 돈(비율을 바꾼 날은 바뀐 뒤 금액)
    if (d && cap > 0 && Number.isFinite(d.end) && s != null && k != null) {   // 견줄 값이 다 있는 날만, 셋 다 같은 날로
      const w = d.end - cap;
      nav *= 1 + (Number.isFinite(d.ret) ? d.ret : w / cap); won += w; alt += cap * s; k2 *= 1 + k; n++;
    }
    prev = e;
  }
  const mine = v(b) / v(base) - 1, sp = b.bm[SP] / base.bm[SP] - 1, k200 = n ? k2 - 1 : b.bm[K2] / base.bm[K2] - 1;
  return { since: after[0].date, to: b.date, days: after.length, mine, sp, k200, gap: Math.round(b.equity - all), top5: n ? nav - 1 : null, won: n ? Math.round(won) : null, alt: n ? Math.round(alt) : null };
}
// 장타의 하루 손익 = 계좌 전체 − 단타 − 직접 매매. sleeves: 그날의 몫별 기록 [{ day, start, end, in }]
// 넣고 뺀 돈이 있던 날(좌수가 바뀐 날)은 나눠 낼 수 없어 null
const units = (e) => (e.nav > 0 ? e.equity / e.nav : 0);
const sameUnits = (t, y) => y.equity > 0 && Math.abs(units(t) - units(y)) <= units(y) * 1e-5;
function longDay(history, sleeves, equity = history.at(-1)?.equity) {
  const t = history.at(-1), y = history.at(-2);
  if (!t || !y || !sameUnits(t, y)) return null;
  const parts = sleeves.filter((d) => d?.day === t.date && Number.isFinite(d.end) && d.start >= 0);
  if (!parts.length || sleeves.some((d) => d && d.day !== t.date && (d.end || d.start) > 0)) return null;   // 한쪽 몫의 기록이 비면 그 손익이 장타로 섞인다
  const cap = y.equity - parts.reduce((s, d) => s + d.start + (d.in || 0), 0), won = equity - y.equity - parts.reduce((s, d) => s + d.end - (d.in || 0) - d.start, 0);
  return cap > y.equity * 0.01 ? { day: t.date, won: Math.round(won), ret: won / cap } : null;
}
module.exports = { versus, longDay, sameUnits, START };

});
__def("main", function (module, exports, require, __dirname) {
'use strict';
// 폰 엔진의 진입점(PC의 server/server.js 대신). HTTP 서버·로그인 없이, 폰 앱(Kotlin)이 부르는 함수만 둔다.
//   init(opts)  : 시작. opts = { mode: 'watch'|'trade', kis: { broker, appKey, appSecret, account, token, … } | null }
//                 broker: 'kis'(기본, 한국투자증권 모의계좌) 또는 'kb'(KB증권 시세 + 앱 안 가상 계좌, cash: 시작 금액)
//   probe(kis)  : 키를 저장하기 전에 되는지 확인. { ok, text, token } 또는 { ok: false, error }
//   onEvent(evs): 한투 실시간(웹소켓) 통신선에서 온 것. 앱 2.10.0부터(opts.ws = true)
//   loop()      : 10초마다. top5·주문 데스크·일봉 비교는 늘, 실제 매매 점검은 장중 1분/장외 15분마다(mode='trade'일 때만).
//   api(method, path, query, body) : 화면 요청. { status, body }
// 파일은 런타임의 메모리 파일(data/...)에 있고, 쓰면 Kotlin이 앱 저장소에 저장한다.
const fs = require('fs');
const { Engine, CODES } = require('./engine');
const { writeJson, readJson } = require('./store');
const { report } = require('./backtest');
const { chart, RANGES, EquityLog } = require('./chart');
const { Kis } = require('./kis');
const { KbFeed } = require('./kb');
const { PaperBroker } = require('./paper');
const { DayRules, whenOn, hhmm } = require('./day-rules');
const { KisEngine } = require('./kis-engine');
const { Lab } = require('./lab');
const { MarketGate } = require('./market-gate');
const { buildReport, reportSlot } = require('./report');
const { versus, longDay } = require('./versus');
const { Desk } = require('./desk');
const { KisLive } = require('./live');
const { Alloc } = require('./alloc');
const { CoreLab } = require('./core-lab');
const { SectorLab } = require('./sector-lab');
const { NightBook } = require('./night');
const { FocusBook, parseMovers } = require('./focus');
const { fetchUniverse } = require('./universe-refresh');
// 계좌 나누기(사용자 결정 2026-12-23, 철학 "검증 전엔 작게"): 주력 ETF 85% · 단타 실험 10% · 현금 5% (이전 45/45/10)
// 2026-12-23 오후 사용자 결정: 현금 5%를 단타 실험에 더 넣는다 → 85/15/0 (실제 현금은 주력 몫의 1%만 남음)
// 2026-12-24 사용자 결정: 주력 40 · 단타 10 · 단일종목 top5 50 (업종 무관, 그날 오를 종목 5개, server/focus.js)
// 2026-12-28 사용자 결정: ETF 단타를 없애고 비율은 앱에서 사용자가 정한다. 처음 값 주력 50 · top5 50 · 직접 0 (server/alloc.js)
const M = require('./market');

const D = 'data';
const F = { lab: `${D}/lab.json`, intraday: `${D}/intraday.json`,
  kisState: `${D}/state-kis.json`, state: `${D}/state.json`, backtest: `${D}/backtest.json`, phone: `${D}/phone.json`, gate: `${D}/market-gate.json`, coreLab: `${D}/core-lab.json`, universe: `${D}/universe.json`, sectors: `${D}/sector-lab.json`, reports: `${D}/reports.json`, alerts: `${D}/alerts.json`, focus: `${D}/focus.json`, focusExec: `${D}/focus-exec.json`, desk: `${D}/desk.json`, alloc: `${D}/alloc.json`, rules: `${D}/day-rules.json`, paper: `${D}/paper.json`, night: `${D}/night.json`, account: `${D}/account.json` };   // focusExec: 2.9까지의 top5 장부(처음 한 번 읽어 이어받는다)
// 증권사. live: 실시간 시세가 있는지, virtual: 체결을 앱이 흉내 내는지
const BROKERS = { kis: { id: 'kis', name: '한국투자증권', short: '한투', label: '한국투자증권 모의계좌', live: true, virtual: false }, kb: { id: 'kb', name: 'KB증권', short: 'KB증권', label: 'KB증권 시세 · 앱 안 가상 계좌', live: false, virtual: true } };
const brokerOf = (k) => BROKERS[k?.broker] || BROKERS.kis;
const ready = (k) => !!(k && k.appKey && k.appSecret && (k.account || k.broker === 'kb'));
// Kotlin에 알리기(기다리지 않음). PC 시험 host에서도 같은 요청으로 받는다.
/* global __push */
const emit = (event, data) => { if (typeof __push === 'function') __push({ type: 'emit', event, data }); };
// 알림 종류별 켜고 끄기(설정 탭). 오류·멈춤·점검 같은 안전 알림은 종류가 없어서 끌 수 없다.
const ALERTS = [['core', '장타 매매 체결'], ['day', '단타·직접 매매 체결'], ['dayInfo', '단타 몫 조정·시작'], ['news', '모닝 브리프·뉴스·산업 급락'], ['report', '매일 매매 리포트'], ['gate', '시장 게이트 바뀜']];
const alertKind = (t) => /^(직접|단타) (매수|매도) 체결/.test(t) ? 'day' : /^단타 (몫|모의 주문 시작)/.test(t) ? 'dayInfo' : /^(매수|매도) 체결/.test(t) ? 'core'
  : /^(모닝 브리프|뉴스·정책 분석|산업 급락)/.test(t) ? 'news' : /매매 리포트/.test(t) ? 'report' : /^시장 게이트/.test(t) ? 'gate' : null;
function notify(d) { const k = alertKind(d.title); if (k && (readJson(F.alerts) || {})[k] === false) return; emit('notify', d); }

// 계좌마다 따로 두는 기록. 증권사나 계좌를 바꾸면 옛 기록은 옆에 치워 두고(되돌리면 다시 쓴다) 섞지 않는다
const OWN = ['kisState', 'intraday', 'focus', 'focusExec', 'desk', 'alloc', 'reports', 'phone', 'paper'];
function fnv(t) { let h = 0x811c9dc5; for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 0x01000193) >>> 0; return h.toString(36); }
// 옮기는 도중에 꺼져도 되게: 옛 기록을 모두 치워 둔 다음 moving을 적고, 그 뒤에 새 계좌 것으로 바꾼다. moving이 남아 있으면 치워 둔 것에서 다시 바꾼다
function ownAccount(k) {
  const who = fnv(brokerOf(k).id + ':' + (k.account || '')), a = readJson(F.account);
  if (a?.who === who && !a.moving) return;
  const aside = (n, id) => F[n].replace(/\.json$/, `-${id}.json`), put = (f, x) => { if (x) writeJson(f, x); else if (readJson(f)) fs.unlinkSync(f); };
  if (a) {
    if (!a.moving) { for (const n of OWN) put(aside(n, a.who), readJson(F[n])); writeJson(F.account, { ...a, moving: true }); }
    for (const n of OWN) put(F[n], readJson(aside(n, who)));
  }
  writeJson(F.account, { who, at: M.isoKst() });
}

let night = null, dayRules, info = null, focusBook, desk, live, alloc, sectorLab, coreLab, gate, engine, lab, equityLog, mode = 'trade', nextEngineAt = 0, nextBacktestAt = 0, started = false;

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function init(opts = {}) {
  // 폰이 직접 주문한다. 'watch'는 PC 시험용으로만 남긴다.
  mode = opts.mode === 'watch' ? 'watch' : 'trade';
  const k = opts.kis;
  info = ready(k) ? brokerOf(k) : null;
  if (info) ownAccount(k);
  dayRules = new DayRules({ state: readJson(F.rules), save: (s) => writeJson(F.rules, s) });
  alloc = new Alloc({ state: readJson(F.alloc), save: (s) => writeJson(F.alloc, s), flat: () => !desk || desk.flat('top5'),
    total: () => engine.equity?.(), navs: () => ({ core: engine.s.coreNav || 1, top5: desk ? desk.nav('top5') : 1, direct: desk ? desk.nav('direct') : 1 }),
    apply: (c) => { engine.setShare?.(c.core); desk?.setShares(c); } });
  night?.stop(); desk = null; live = null; night = null;
  if (info) {
    // 토큰은 Kotlin이 키와 함께 암호화해 보관한다
    const onToken = (token) => emit('token', token), state = readJson(F.kisState);
    const broker = info.virtual ? new PaperBroker({ feed: new KbFeed(k, { onToken, market: marketOf }), cash: k.cash >= 1e6 && k.cash <= 1e9 ? k.cash : 1e7, state: readJson(F.paper), save: (s) => writeJson(F.paper, s), etf: (c) => CODES.includes(c), names: nameFor }) : new Kis(k, { onToken });
    engine = new KisEngine({ broker, label: info.label, share: mode === 'trade' ? alloc.cur.core : 1, state, save: (s) => writeJson(F.kisState, s) });
    // 처음 연결한 계좌는 멈춘 채로 시작한다: 비율과 규칙을 보고 직접 시작을 눌러야 사고판다
    if (!state && mode === 'trade') { Object.assign(engine.s, { fresh: true, status: 'paused', statusReason: '아직 시작 전이에요. 비율과 규칙을 확인하고 시작을 눌러 주세요.' }); writeJson(F.kisState, engine.s); }
  } else {
    engine = new Engine({ state: readJson(F.state), save: (s) => writeJson(F.state, s) });
  }
  if (!info) engine.brokerName = '내부 가상 체결';
  equityLog = new EquityLog(() => readJson(F.intraday), (p) => writeJson(F.intraday, p));
  try { lab = new Lab({ strategies: require('./lab-strategies'), state: readJson(F.lab), save: (s) => writeJson(F.lab, s) }); } catch (e) { console.error('전략 비교:', e.message); }
  try { focusBook ||= makeFocus(); } catch (e) { console.error('top5:', e.message); }
  if (mode === 'trade' && engine instanceof KisEngine) {
    const broker = engine.broker;
    // 한투 실시간. opts.ws가 없는 옛 앱에서는 send가 없어 REST 현재가로만 돈다
    live = new KisLive({ approval: () => broker.approval(), minutes: (c, d, h) => broker.todayMinutes(c, d, h), htsId: k.htsId, send: opts.ws && info.live ? ({ id, ...r }) => __push({ type: 'ws', conn: id, ...r }) : null,
      onTick, onNotice: (n) => desk?.onNotice(n), onReady: () => { desk?.recheck(); } });   // 끊긴 사이 온 체결을 놓쳤을 수 있다
    if (focusBook) desk = new Desk({ broker, engine, follow: focusBook, price: (c) => priceOf(c, 2), live: (c) => live.price(c)?.c ?? null, noticeOn: () => live.noticeOn, names: nameFor, shares: alloc.cur,
      state: readJson(F.desk), old: readJson(F.focusExec), save: (s) => writeJson(F.desk, s), notify: (title, text) => notify({ title, text }) });
    engine.sideLeft = () => (desk ? desk.left() : 0);
    // 밤 단타(가상): 일봉을 주는 한투에서만 된다
    try { night = broker.candles ? new NightBook({ universe: () => readJson(F.universe)?.stocks || require('./universe.json').stocks, candles: (c) => engine.broker.candles(c), quote: (c) => engine.broker.quote(c, -1), isOpen: (d) => engine.s?.marketDate === d, model: require('./night-model.json'), state: readJson(F.night), save: (s) => writeJson(F.night, s) }) : null; } catch (e) { console.error('밤 단타:', e.message); }
  }
  try { sectorLab ||= new SectorLab({ state: readJson(F.sectors), save: (s) => writeJson(F.sectors, s), notify: (title, text) => notify({ title, text }) }); } catch (e) { console.error('산업 흐름:', e.message); }
  try { coreLab ||= new CoreLab({ state: readJson(F.coreLab), save: (s) => writeJson(F.coreLab, s) }); } catch (e) { console.error('장타 후보:', e.message); }
  try { gate ||= new MarketGate({ universe: readJson(F.universe)?.stocks || require('./universe.json').stocks, state: readJson(F.gate), save: (s) => writeJson(F.gate, s) }); } catch (e) { console.error('시장 게이트:', e.message); }
  if (!started) engine.log('info', `폰 엔진 시작 (${mode === 'trade' ? '실제 모의 주문' : '관찰 모드: 주문하지 않음'})`);
  started = true;
  return { mode, broker: engine.brokerName, live: live?.view().state || 'off' };
}

// 지금 가격: 한투 실시간 → 끊겼으면 한투 REST 현재가. 다른 곳 시세로는 판단하지 않는다
async function priceOf(code, rank = 0) { return live?.price(code)?.c ?? (await quoteOf(code, rank))?.c ?? null; }   // rank: 주문하려고 묻는 가격은 먼저
const restQ = new Map();   // code → { at, q, busy } (REST 현재가는 3초 동안 같이 쓴다)
async function quoteOf(code, rank = 0) {
  const p = live?.price(code);
  if (p) return p;
  if (!engine?.broker?.quote) return null;
  const x = restQ.get(code) || {}; restQ.set(code, x);
  if (x.q && Date.now() - x.at < 3000) return x.q;
  x.busy ||= engine.broker.quote(code, rank).then((q) => { x.q = { ...q, at: Date.now(), src: 'rest' }; x.at = Date.now(); return x.q; }).finally(() => { x.busy = null; });
  return x.busy;
}
let nameMap = null, kosdaq = null;
function marketOf(code) { kosdaq ||= new Set((readJson(F.universe)?.stocks || require('./universe.json').stocks).filter((x) => x[2] === 'Q').map((x) => x[0])); return kosdaq.has(code) ? 'Q' : 'P'; }
function nameFor(code) {
  nameMap ||= new Map((readJson(F.universe)?.stocks || require('./universe.json').stocks).map((x) => [x[0], x[1]]));
  return nameMap.get(code) || focusBook?.s?.names?.[code] || null;
}
// 실시간 체결이 올 때마다: 장타 가격은 평가금액에, top5는 살 때·팔 때가 됐는지 바로 본다
function onTick(code, x) {
  engine.livePrice?.(code, x.c);
  if (focusBook?.onPrice(code, x.c, focusBook.s.pos[code] ? null : live.barsNow(code), x) && desk) desk.kick([code]).catch((e) => console.error('주문 데스크:', e.message));
}
// 실시간으로 볼 종목: top5 → 들고 있거나 주문 중인 것 → 브리프 후보 → 장타 ETF → 화면에서 보는 종목
const looking = new Map();
function watch() {
  if (!live) return;
  const b = sectorLab?.s?.brief, now = Date.now();
  for (const [c, at] of looking) if (now - at > 90e3) looking.delete(c);
  live.setCodes([...(focusBook?.s.codes || []), ...(desk?.codes || []), ...(b?.day === M.dayKst() ? b.picks || [] : []), ...CODES, ...looking.keys()], [...(focusBook?.s.codes || []), ...looking.keys()]);
  live.tick();
}
// 통신선에서 온 것(여러 개를 묶어서)
function onEvent(evs) { for (const e of evs || []) if (e.type === 'ws') live?.event({ id: e.conn, op: e.op, data: e.data }); }

// 단타 top5 장부: 모닝 브리프 picks + 장 초반 강세 순위(후보 고르기만 네이버 순위), 시세는 한투
function makeFocus() {
  return new FocusBook({
    signal: (code) => { watch(); if (code) desk?.kick([code]).catch((e) => console.error('주문 데스크:', e.message)); },
    brief: () => sectorLab?.s?.brief,
    // 장 초반 강세: 네이버 코스피·코스닥 상승률 순위(각 100개)
    movers: async () => {
      const out = [], errs = [];   // 한 시장만 실패하면 다른 시장 것은 쓴다
      for (const mk of ['KOSPI', 'KOSDAQ']) {
        try {
          const r = await fetch(`https://m.stock.naver.com/api/stocks/up/${mk}?page=1&pageSize=100`, { signal: AbortSignal.timeout(15000) });
          if (!r.ok) throw new Error(`${mk} ${r.status}`);
          out.push(...parseMovers(await r.json()));
        } catch (e) { errs.push(e.message); }
      }
      if (errs.length === 2) throw new Error(errs.join(', '));
      return out;
    },
    universe: () => readJson(F.universe)?.stocks || require('./universe.json').stocks,
    bars: (code) => live.bars(code),
    price: (c) => priceOf(c),
    snap: (c) => quoteOf(c),
    rules: () => dayRules.cur, money: () => (desk?.synced ? desk.value('top5') : null), tape: (c) => live?.tape(c) || null,
    state: readJson(F.focus), save: (s) => writeJson(F.focus, s),
  });
}

// 종목 목록: 일주일에 한 번, 장 밖에서(새 상장·상장폐지 반영)
let nextUniverseAt = 0;
async function refreshUniverse(active) {
  if (active || Date.now() < nextUniverseAt) return;
  nextUniverseAt = Date.now() + 6 * 3600e3;   // 실패해도 6시간 뒤에 다시
  const old = readJson(F.universe), at = old?.at || require('./universe.json').at;
  if (at && Date.now() - Date.parse(at) < 7 * 864e5) return;
  const stocks = await fetchUniverse();
  writeJson(F.universe, { at: M.isoKst(), stocks });
  if (gate) gate.universe = stocks;
  nameMap = null; kosdaq = null;
  console.error('종목 목록 갱신:', stocks.length);
}

// 멈춤 감시: 장중인데 한투 점검이 5분 넘게 없으면 한 번 알린다(앱은 도는데 증권사 연결이 끊긴 경우)
let staleWarned = null, loopStartedAt = Date.now();
function stallCheck(active) {
  const s = engine?.s, last = s?.lastCheckAt ? Date.parse(s.lastCheckAt) : 0, m = M.minuteKst();
  if (!active || mode !== 'trade' || Date.now() - loopStartedAt < 5 * 60e3 || m < 9 * 60 + 5 + M.lateOf(M.dayKst()) || m > 15 * 60 + 20 || !(engine instanceof KisEngine)) return;
  const late = Date.now() - last > 5 * 60e3;
  if (late && staleWarned !== M.dayKst()) {
    staleWarned = M.dayKst();
    notify({ title: '투자마왕: 증권사 점검 멈춤', text: `${last ? Math.round((Date.now() - last) / 60e3) + '분째' : '오늘'} 증권사 점검이 없어요. ${s?.lastError || '인터넷 연결을 확인해 주세요.'}` });
  }
  if (!late && staleWarned === M.dayKst()) staleWarned = M.dayKst() + '-ok';
}

async function refreshBacktest() {
  const old = readJson(F.backtest);
  if (old && M.dayKst(Date.parse(old.generatedAt)) === M.dayKst()) return;   // 하루 한 번
  const today = M.dayKst(), bars = await M.fetchAll(CODES, 4200);
  for (const c of CODES) bars[c] = bars[c].filter((b) => b.date < today);
  writeJson(F.backtest, report(bars));
}

// 10초마다. 서로 실패해도 영향이 없게 따로 잡는다.
let looping = null, extra = null;   // extra: 매매와 상관없는 일(비교·백테스트·산업 흐름…). 장중에는 끝나길 기다리지 않는다
function loop() { return looping ||= runLoop().finally(() => { looping = null; }); }   // 화면과 서비스가 같이 불러도 한 번만
async function runLoop() {
  if (!engine) throw new Error('init 전입니다.');
  const now = Date.now(), m = M.minuteKst(now), w = M.weekday(M.dayKst(now));
  const openM = 9 * 60 + M.lateOf(M.dayKst(now)), active = w >= 1 && w <= 5 && m >= openM && m <= 15 * 60 + 45;   // 새해 첫 거래일은 10:00
  if (active && nextEngineAt - now > 60e3) nextEngineAt = 0;   // 장외 간격으로 잡힌 예약은 장이 열리면 바로 당긴다
  const jobs = [];
  // 신호 갱신이 실패해도 주문 관리·청산은 계속(새 매수만 막음)
  if (focusBook) jobs.push((async () => {
    let fresh = false;
    watch();
    if (desk) await desk.tick();   // 계좌 확인이 먼저(신호가 나면 바로 주문할 수 있게)
    const brief = sectorLab?.briefTick().catch(() => {});
    if (!focusBook.s.sector || focusBook.s.day !== M.dayKst()) await Promise.race([brief, new Promise((r) => setTimeout(r, 6000))]);   // 오늘 종목을 정하기 전에만 잠깐 기다린다
    watch();
    try { await focusBook.tick(); fresh = true; } catch (e) { console.error('단타 장부:', e.message); }
    watch();
    if (desk) { desk.fresh = fresh; await desk.kick(); }
    alloc.tick();
    if (active && desk?.synced && engine.s?.marketDate === M.dayKst()) alloc.record();
  })());
  if (active) night?.tick();   // 몇 분 걸리므로 기다리지 않는다
  if (now >= nextEngineAt) {
    nextEngineAt = now + (active ? 60e3 : 15 * 60e3) - 2e3;
    // 관찰 모드: 잔고만 읽는다(실제 매매는 아직 PC 서버). 키가 없으면 아무것도 하지 않는다.
    if (mode !== 'trade') { if (engine.observe) jobs.push(engine.observe()); }
    else jobs.push(engine.tick().then(() => {
      const s = engine.s, t = M.minuteKst(), fresh = s.lastCheckAt && Date.parse(s.lastCheckAt) >= now - 1000;
      if (fresh && !s.lastError && s.marketDate === M.dayKst() && t >= openM && t <= 15 * 60 + 35) equityLog.add(s.lastCheckAt, engine.equity());
    }));
  }
  extra ||= extras(now, active).finally(() => { extra = null; });
  if (!active) jobs.push(Promise.race([extra, new Promise((r) => setTimeout(r, Math.min(150e3, m < openM ? Date.parse(`${M.dayKst(now)}T${hhmm(openM)}:00+09:00`) - Date.now() : 150e3)))]));   // 길어지면 놓아 주고 다음 차례에 이어 기다린다(09:00에는 매매를 시작하고, 앱은 180초를 멈춤으로 본다)

  const res = await Promise.allSettled(jobs);
  for (const r of res) if (r.status === 'rejected') console.error(r.reason);
  try { await dailyReport(now); } catch (e) { console.error('매매 리포트:', e.message); }
  try { stallCheck(active); } catch (e) { console.error('멈춤 감시:', e.message); }
  try { notifyNew(); } catch (e) { console.error('알림:', e.message); }
  return { at: M.isoKst(now), mode, active };
}

async function extras(now, active) {
  const jobs = [];
  if (lab) jobs.push(Promise.resolve().then(() => lab.tick()));
  if (coreLab) jobs.push(coreLab.tick());
  if (sectorLab) jobs.push(sectorLab.tick());
  jobs.push(refreshUniverse(active));
  if (gate) { const before = gate.s.history.at(-1); jobs.push(gate.tick().then(() => gateNotice(before))); }
  if (now >= nextBacktestAt) { nextBacktestAt = now + 3600e3; jobs.push(refreshBacktest()); }
  for (const r of await Promise.allSettled(jobs)) if (r.status === 'rejected') console.error(r.reason);
}

// 장 마감 뒤(16:00~, 브리프 채점 뒤) 하루 한 번 매매 리포트를 만들어 둔다. 최근 60일만 보관.
async function dailyReport(now) {
  const day = M.dayKst(now), w = M.weekday(day);
  if (w < 1 || w > 5 || M.minuteKst(now) < 16 * 60 || engine.s?.marketDate !== day) return;
  const old = todayReport(day);
  if (old?.v === 2 && !old.part) return;   // 옛 형식과 장중에 쓴 것은 마무리 리포트로 바꾼다
  if (writing) return;   // 버튼으로 쓰는 중이면 다음 차례에
  const r = await writeReport(now, null);
  if (!r) return;   // 분봉을 더 받고 다음 차례에
  if (old && !old.part) return;
  const a = r.account;
  notify({ title: '오늘의 매매 리포트', text: `계좌 ${a.today == null ? '—' : (a.today * 100).toFixed(2) + '%'} · 체결 ${r.trades.length + (r.top5?.fills.length || 0) + (r.direct?.fills.length || 0)}건 — 리포트 탭에서 확인하세요.` });
}
const todayReport = (day) => { const r = (readJson(F.reports) || [])[0]; return r?.day === day ? r : null; };
const slotNow = (now = Date.now()) => { const day = M.dayKst(now); return reportSlot({ m: M.minuteKst(now), open: !!info && engine.s?.marketDate === day, old: todayReport(day), flat: !desk || desk.flat('top5'), exit: focusBook?.when.exit }); };
let writing = null;
function writeReport(now, part) { return writing ||= makeReport(now, part).finally(() => { writing = null; }); }
async function makeReport(now, part) {
  const day = M.dayKst(now), codes = focusBook?.s.day === day ? Object.keys(focusBook.s.pos) : [], bars = {}; let ok = true;
  if (live && codes.length) {   // 판 뒤 돌아보기용 1분봉. 늦으면 받아 둔 것만으로 쓴다
    let end; ok = await Promise.race([Promise.all(codes.map((c) => live.bars(c).then(() => true, () => false))).then((a) => a.every(Boolean)), new Promise((no) => { end = setTimeout(no, 20e3, false); })]); clearTimeout(end);
    if (!ok && !part && M.minuteKst(now) < 16 * 60 + 20) return null;   // 마무리 리포트는 16:20까지 분봉을 기다린다(받기는 뒤에서 이어진다)
    for (const c of codes) bars[c] = live.barsNow(c);
  }
  const list = readJson(F.reports) || [], old = list[0]?.day === day;
  const r = buildReport({ part, bars, prev: old ? list[0] : null, past: old ? list.slice(1) : list, day, at: M.isoKst(now), core: engine.view(), focus: focusBook && { book: focusBook.view(), exec: desk?.view() }, names: nameFor,
    brief: sectorLab?.s.brief, briefScore: (sectorLab?.s.briefScores || []).at(-1) });
  writeJson(F.reports, [r, ...(old ? list.slice(1) : list)].slice(0, 60));
  return r;
}

// 새 체결·경고를 폰 알림으로. 처음 켤 때는 지난 기록을 알리지 않고 기준점만 잡는다.
function notifyNew() {
  const s = engine.s; if (!s) return;
  const seen = readJson(F.phone) || {}, trades = s.trades || [], events = s.events || [];
  const lastTrade = trades[0]?.at || '', lastEvent = events[0]?.at || '';
  if (seen.trade === undefined) { writeJson(F.phone, { ...seen, trade: lastTrade, event: lastEvent }); return; }
  const newTrades = trades.filter((t) => t.at > seen.trade).slice(0, 5);
  const newEvents = events.filter((e) => e.at > seen.event && (e.level === 'error' || e.level === 'warn')).slice(0, 3);
  for (const t of newTrades.reverse()) notify({ title: `${t.side === 'buy' ? '매수' : '매도'} 체결`, text: `${t.name || t.code} ${t.qty}주 · ${Math.round(t.price).toLocaleString('ko-KR')}원` });
  for (const e of newEvents.reverse()) notify({ title: e.level === 'error' ? '투자마왕 오류' : '투자마왕 알림', text: e.message });
  if (lastTrade !== seen.trade || lastEvent !== seen.event) writeJson(F.phone, { ...seen, trade: lastTrade, event: lastEvent });
}

// 시장 게이트가 바뀌면 알림(드라이런 중: 실제 주문은 하지 않는다)
function gateNotice(before) {
  const now = gate.s.history.at(-1);
  if (!now || !before || now.day === before.day || now.block === before.block) return;
  notify({ title: now.block ? '시장 게이트: 차단' : '시장 게이트: 해제', text: `${now.day.slice(4, 6)}/${now.day.slice(6)} 마감 기준 · 시장 폭 ${now.breadth} · 분배일 ${now.dist}일 (가상 장부만 반영)` });
}

async function api(method, path, query = {}, body = {}) {
  try { return { status: 200, body: await route(method, path, new URLSearchParams(query), body || {}) }; }
  catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    return { status: e instanceof HttpError ? e.status : 500, body: { error: e instanceof HttpError ? e.message : '오류가 발생했습니다.' } };
  }
}

// 장타·단타 비교(server/versus.js): 데스크가 하루씩 적은 단타 기록과 계좌 기록만 쓴다
function compare() {
  const L = desk?.s.sleeves.top5, v = desk?.view(), t = v?.today, history = engine.s?.equityHistory || [];
  const x = versus({ history, top5: [...(L?.days || []), ...(t ? [t] : [])] });
  return x && { ...x, long: longDay(history, [t, v?.direct?.today]) };
}
// 종목별 호재·악재·수급: GitHub이 하루 세 번 만들어 둔 파일(DART 공시, 다음 금융 뉴스·수급, 증권사 리포트). 정보용, 매매에는 안 쓴다
const coCache = new Map();
async function company(code) {
  if (!/^[0-9A-Z]{6}$/.test(code)) throw new HttpError(400, '없는 종목이에요.');
  const b = sectorLab?.s?.brief, pick = b?.pickInfo?.[code] ? { day: b.day, why: b.pickWhy?.[code] || '', ...b.pickInfo[code] } : null;
  let c = coCache.get(code);
  if (!c || Date.now() - c.t > 10 * 60e3) {
    try {
      const r = await fetch(`https://meviuslee.github.io/autoinvest-news/company/${code}.json?t=${Math.floor(Date.now() / 600e3)}`, { signal: AbortSignal.timeout(12000) });
      if (!r.ok && r.status !== 404) throw new Error(`종목 소식 ${r.status}`);
      const j = r.status === 404 ? null : await r.json();
      c = { t: Date.now(), info: j?.v === 1 && j.code === code ? j : null };
      coCache.set(code, c); if (coCache.size > 60) coCache.delete(coCache.keys().next().value);
    } catch (e) { console.error('종목 소식:', e.message); if (!c && !pick) throw new HttpError(502, '종목 소식을 받지 못했어요.'); }
  }
  return { code, info: c?.info || null, pick };
}

// 지금 바꾼 규칙을 언제부터 쓰는지: 오늘 종목을 정하기 전(09:01)이면 오늘부터
function rulesFrom() { const w = M.weekday(M.dayKst()), m = M.minuteKst(), s = focusBook?.s; return w >= 1 && w <= 5 && m <= whenOn(dayRules.cur, M.dayKst()).to && !(s?.day === M.dayKst() && (s.sector || s.rules)) ? 'today' : 'next'; }
// 일주일 안에 장이 늦게 열리는 날이 있으면 그날 시각
function lateDay() { const day = M.lateSoon(M.dayKst()); if (!day) return null; const w = day === M.dayKst() && focusBook?.s.day === day ? focusBook.when : whenOn(dayRules.cur, day); return { day, open: hhmm(540 + M.lateOf(day)), from: hhmm(w.from), to: hhmm(w.to), exit: hhmm(w.exit) }; }
async function probe(k) {
  try {
    if (!ready(k)) throw new Error('키를 모두 넣어 주세요.');
    if (k.broker === 'kb') { const f = new KbFeed(k), q = await f.quote('005930'); return { ok: true, token: f.token, text: `KB증권 시세를 받았어요(삼성전자 ${q.c.toLocaleString('ko-KR')}원).` }; }
    const b = new Kis(k); await b.login();
    const a = await b.balance();
    return { ok: true, token: b.token, text: `모의계좌에 연결됐어요(총 ${Math.round(a.total).toLocaleString('ko-KR')}원).` };
  } catch (e) { return { ok: false, error: e.message }; }
}
const known = (code) => /^\d{6}$/.test(code || '') && !!nameFor(code);
function allocView() {
  const total = engine.equity?.() || 0;
  return { ...alloc.view(), total: Math.round(total), value: desk ? { top5: Math.round(desk.value('top5')), direct: Math.round(desk.value('direct')) } : null, flat: desk ? desk.flat('top5') : true, rules: dayRules.view(), when: rulesFrom(), late: lateDay(),
    trades: desk ? desk.s.fills.filter((f) => f.sleeve === 'direct').slice(0, 60) : [], direct: desk ? desk.view().direct : null };
}

async function route(method, path, query, b) {
  const key = `${method} ${path}`;
  if (key === 'GET /api/hello') return { app: 'autoinvest', api: 1, phone: true };
  if (key === 'GET /api/chart') {
    const code = query.get('code'), range = query.get('range');
    if (!(CODES.includes(code) || known(code)) || !Object.hasOwn(RANGES, range)) throw new HttpError(400, '잘못된 차트 요청입니다.');
    try { return await chart(code, range); } catch (e) { console.error('차트:', e.message); throw new HttpError(502, '시세를 불러오지 못했습니다.'); }
  }
  if (key === 'GET /api/lab') { if (!lab) throw new HttpError(503, '전략 비교를 준비하지 못했습니다.'); return lab.view(); }
  if (key === 'GET /api/gate') { if (!gate) throw new HttpError(503, '시장 게이트를 준비하지 못했습니다.'); return gate.view(); }
  if (key === 'GET /api/sectors') { if (!sectorLab) throw new HttpError(503, '산업 흐름을 준비하지 못했습니다.'); return sectorLab.view(); }
  if (key === 'GET /api/core-lab') { if (!coreLab) throw new HttpError(503, '장타 후보 비교를 준비하지 못했습니다.'); return coreLab.view(); }
  if (key === 'GET /api/night') { if (!night) throw new HttpError(503, '밤 단타는 한국투자증권을 연결했을 때만 볼 수 있어요.'); return night.view(); }
  if (key === 'GET /api/focus') {
    const book = focusBook?.view() || null, exec = desk ? desk.view() : { off: true };
    const codes = [...new Set([...(book?.codes || []), ...(exec.held || []).map((h) => h.code), ...(exec.direct?.held || []).map((h) => h.code)])];
    // 실시간이면 바로, 아니면 REST로 받아 둔 값(기다리지 않고 다음 화면 갱신 때 보인다)
    const items = {};
    for (const c of codes) { const p = live?.price(c) || (restQ.get(c)?.q && Date.now() - restQ.get(c).at < 60e3 ? restQ.get(c).q : null); if (p) items[c] = { c: p.c, r: p.r, at: M.isoKst(p.at), src: p.src }; }
    if (live && M.minuteKst() >= 540 && M.minuteKst() <= 930) for (const c of codes) if (!live.price(c) && M.weekday(M.dayKst()) % 6 && !(Date.now() - restQ.get(c)?.at < 15e3)) quoteOf(c).catch(() => {});
    const bars = query.get('bars') ? Object.fromEntries((book?.codes || []).map((c) => [c, (live?.barsNow(c) || []).map((b) => [b.t, b.o, b.h, b.l, b.c])])) : undefined;
    return { book, exec, bars, late: lateDay(), live: { ...(live ? live.view() : { state: 'off' }), broker: info }, open: !!desk?.marketOpen(), quotes: Object.keys(items).length ? { at: M.isoKst(), items } : null };
  }
  if (key === 'GET /api/fills') return { fills: desk ? desk.s.fills.map((f) => ({ ...f, sleeve: f.sleeve || 'top5', name: nameFor(f.code) || focusBook?.view()?.names?.[f.code] || f.code })) : [] };   // 기록 탭
  if (key === 'GET /api/find') {   // 종목 찾기(이름·코드)
    const q = String(query.get('q') || '').trim().toLowerCase().replace(/\s/g, '');
    if (!q) return { items: [] };
    nameFor('');
    const hit = [];
    for (const [code, name] of nameMap) { const n = name.toLowerCase().replace(/\s/g, ''), i = code === q ? 0 : n === q ? 1 : n.startsWith(q) ? 2 : code.startsWith(q) ? 3 : n.includes(q) ? 4 : 9; if (i < 9) hit.push([i, name.length, code, name]); }
    return { items: hit.sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, 12).map(([, , code, name]) => ({ code, name })) };
  }
  if (key === 'GET /api/quote') {
    const code = query.get('code') || '';
    if (!known(code)) throw new HttpError(400, '없는 종목이에요.');
    looking.set(code, Date.now()); watch();
    let q = null;
    try { q = await quoteOf(code); } catch (e) { console.error('현재가:', e.message); }
    if (!q) throw new HttpError(502, '증권사 가격을 받지 못했어요.');
    return { code, name: nameFor(code), c: q.c, r: q.r, at: M.isoKst(q.at), src: q.src, open: !!desk?.marketOpen(), limits: desk ? desk.limits(code) : null, bars: (live?.barsNow(code) || []).map((b) => [b.t, b.o, b.h, b.l, b.c]) };
  }
  if (key === 'POST /api/trade') {
    if (!desk) throw new HttpError(409, '모의 주문이 꺼져 있습니다.');
    if (b.sleeve !== 'top5' && !known(b.code)) throw new HttpError(400, '없는 종목이에요.');
    try { return { ...(await desk.trade({ side: b.side, code: b.code, qty: b.qty, price: b.price, nonce: b.nonce, sleeve: b.sleeve === 'top5' ? 'top5' : 'direct' })), exec: desk.view() }; }
    catch (e) { if (e.status) throw new HttpError(e.status, e.message); throw e; }
  }
  if (key === 'POST /api/trade/cancel') {
    if (!desk) throw new HttpError(409, '모의 주문이 꺼져 있습니다.');
    try { await desk.cancelManual(String(b.id)); return { ok: true, exec: desk.view() }; } catch (e) { if (e.status) throw new HttpError(e.status, e.message); throw e; }
  }
  if (key === 'GET /api/alloc') return allocView();
  if (key === 'POST /api/alloc') {
    if (!desk) throw new HttpError(409, '모의 주문이 꺼져 있습니다.');
    try { alloc.set({ core: b.core, top5: b.top5, direct: b.direct }); } catch (e) { throw new HttpError(e.status || 500, e.message); }
    engine.kick().catch((e) => console.error(e));
    return allocView();
  }
  if (key === 'GET /api/rules') return { ...dayRules.view(), when: rulesFrom() };
  if (key === 'POST /api/rules') {
    try { dayRules.set(b); } catch (e) { throw new HttpError(e.status || 500, e.message); }
    return allocView();
  }
  if (key === 'POST /api/focus') {
    if (!desk) throw new HttpError(409, '단타 모의 주문이 꺼져 있습니다.');
    if (b.action === 'resume') { try { desk.resume(); } catch (e) { throw new HttpError(e.status || 400, e.message); } } else if (b.action === 'pause') desk.pause(); else throw new HttpError(400, '잘못된 요청입니다.');
    return { book: focusBook.view(), exec: desk.view() };
  }
  if (key === 'GET /api/alerts' || key === 'POST /api/alerts') {   // 표시용 설정이라 관찰 모드에서도 바꿀 수 있다
    const cfg = readJson(F.alerts) || {};
    if (method === 'POST') {
      if (!ALERTS.some(([id]) => id === b.id) || typeof b.on !== 'boolean') throw new HttpError(400, '잘못된 요청입니다.');
      cfg[b.id] = b.on; writeJson(F.alerts, cfg);
    }
    return { kinds: ALERTS.map(([id, name]) => ({ id, name, on: cfg[id] !== false })) };
  }
  if (key === 'GET /api/reports') return { reports: readJson(F.reports) || [], slot: slotNow() };
  if (key === 'POST /api/reports') {
    const s = slotNow();
    if (!s?.can) throw new HttpError(409, s?.text || '지금은 쓸 수 없어요.');
    await writeReport(Date.now(), s.part);
    return { reports: readJson(F.reports) || [], slot: slotNow() };
  }
  if (key === 'GET /api/equity') return { points: equityLog.points };
  if (key === 'GET /api/state') return { ...engine.view(), versus: compare(), login: false, phone: { mode }, brokerInfo: info, fresh: !!engine.s.fresh, noKey: !info };
  if (key === 'GET /api/company') return company(query.get('code') || '');
  if (key === 'GET /api/backtest') { const x = readJson(F.backtest); if (!x) throw new HttpError(404, '백테스트를 준비하고 있습니다.'); return x; }
  if (key === 'POST /api/goal') {   // 표시 전용이라 관찰 모드에서도 바꿀 수 있다
    if (!(typeof b.rate === 'number' && b.rate >= 0.001 && b.rate <= 1) || !['week', 'month', 'year'].includes(b.period)) throw new HttpError(400, '목표는 0.1~100% 사이, 기간은 주·월·연 중 하나여야 합니다.');
    await engine.setGoal(b.rate, b.period);
    return engine.view();
  }
  // 폰 안에서만 열리는 화면이라 PIN 대신 폰 잠금을 믿는다. 관찰 모드에서는 매매 조작을 막는다.
  if (key === 'POST /api/control' || key === 'POST /api/settings') {
    if (mode !== 'trade') throw new HttpError(409, '관찰 모드에서는 매매를 조작할 수 없습니다.');
    if (key === 'POST /api/settings') {
      if (!(typeof b.maxDrawdown === 'number' && b.maxDrawdown >= 0.02 && b.maxDrawdown <= 0.2)) throw new HttpError(400, '손실 한도는 2~20% 사이여야 합니다.');
      await engine.setMaxDrawdown(b.maxDrawdown);
      return engine.view();
    }
    if (b.action === 'pause') await engine.pause();
    else if (b.action === 'resume') { try { await engine.resume(); if (engine.s.fresh) { delete engine.s.fresh; engine.save(engine.s); } } catch (e) { if (e.status) throw new HttpError(e.status, e.message); throw e; } }
    else if (b.action === 'emergency' && typeof b.liquidate === 'boolean') await engine.emergency(b.liquidate);
    else throw new HttpError(400, '잘못된 요청입니다.');
    engine.kick().catch((e) => console.error(e));
    desk?.kick().catch((e) => console.error(e));
    return engine.view();
  }
  throw new HttpError(404, '없는 주소입니다.');
}

module.exports = { init, loop, api, onEvent, probe, emit, alertKind };

});
globalThis.__begin = __begin; globalThis.__step = __step; globalThis.__load = __load;