// 매매 탭(top5 · 직접 매매 · 비율)이 같이 쓰는 것: 서버 호출, 한 번 더 확인하는 창, 1분봉 그림, /api/focus 갱신
(() => {
  'use strict';
  const PHONE = location.host === 'appassets.androidplatform.net', NS = 'http://www.w3.org/2000/svg';
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const svg = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; };
  const num = (v) => Math.round(v).toLocaleString('ko-KR');
  const won = (v) => Number.isFinite(v) ? `${v < 0 ? '−' : ''}${num(Math.abs(v))}원` : '—';
  const sign = (v) => (v > 0 ? '+' : v < 0 ? '−' : '');
  const swon = (v) => Number.isFinite(v) ? `${sign(Math.round(v))}${num(Math.abs(v))}원` : '—';
  const pct = (v) => Number.isFinite(v) ? `${sign(v)}${(Math.abs(v) * 100).toFixed(2)}%` : '—';
  // 몫의 하루 손익(원): 넣고 뺀 돈은 뺀다. 수수료·세금(fee)은 빼기 전 값으로 되돌린다
  const dayWon = (d) => (d?.start > 0 && Number.isFinite(d.end) ? Math.round(d.end - (d.in || 0) - d.start + (d.fee || 0)) : null);
  const dayRet = (d) => { const r = Number.isFinite(d?.ret) ? d.ret : d?.start > 0 && Number.isFinite(d.end) ? (d.end - (d.in || 0)) / d.start - 1 : null, cap = (d?.start || 0) + (d?.in || 0); return r === null ? null : r + (cap > 0 ? (d.fee || 0) / cap : 0); };
  // 수수료·세금 한 줄: 위 금액과 %에서 빼지 않았다는 것과, 빼면 얼마인지
  const fees = (box, x) => {
    const f = x?.today?.fee || 0, all = x?.fees || 0; box.hidden = !(all > 0); if (box.hidden) return;
    const w = dayWon(x.today), row = (k, fee, net) => `${k} 수수료·세금 ${won(fee)}${Number.isFinite(net) ? ` → 빼면 ${swon(net)}` : ''}`;
    const t = [...(f > 0 ? [row(x.today.day === today() ? '오늘' : x.today.day.slice(5).replace('-', '.'), Math.round(f), w === null ? null : w - Math.round(f))] : []), row('누적', all, x.won)].join('\n');
    if (box.textContent !== t) box.textContent = t;
  };
  const tone = (v) => (v > 0 ? 'gain' : v < 0 ? 'loss' : '');
  const kst = () => new Date(Date.now() + 9 * 3600e3);
  const today = () => kst().toISOString().slice(0, 10);
  const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const mins = () => kst().getUTCHours() * 60 + kst().getUTCMinutes();
  const step = (p) => (p < 2000 ? 1 : p < 5000 ? 5 : p < 20000 ? 10 : p < 50000 ? 50 : p < 200000 ? 100 : p < 500000 ? 500 : 1000);   // 한국 주식 가격 단위(server/desk.js와 같다)

  async function call(path, body, ms = 15e3) {
    const o = { cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(ms) };
    if (body !== undefined) {
      const json = JSON.stringify(body);
      o.method = 'POST'; Object.assign(o.headers, { 'Content-Type': 'application/json', 'X-AutoInvest': '1' });
      if (PHONE) o.headers['x-autoinvest-body'] = encodeURIComponent(json); else o.body = json;
    }
    let r, j;
    try { r = await fetch(path, o); j = await r.json(); } catch { throw Object.assign(new Error('응답을 받지 못했어요.'), { status: 0 }); }
    if (!r.ok || j.error && !j.ok && body !== undefined) throw Object.assign(new Error(typeof j.error === 'string' ? j.error : '요청을 처리하지 못했어요.'), { status: r.status });
    return j;
  }
  let toastT;
  function toast(text) { const t = document.getElementById('toast'); t.textContent = text; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 4000); }

  // 한 번 더 확인하는 창. 확인을 누르면 run()을 기다리고, 실패하면 이유를 창 안에 보여 준다
  let dlg = null;
  function ask({ title, rows = [], note = '', action, kind = '', run }) {
    if (dlg?.open) return;
    dlg?.remove();
    const d = dlg = el('dialog', 'ask'), dl = el('dl', 'facts'), err = el('p', 'form-error'), ok = el('button', `primary full ask-ok ${kind}`, action), no = el('button', 'ghost full', '취소'), acts = el('div', 'dialog-actions');
    ok.type = no.type = 'button'; err.hidden = true; err.setAttribute('role', 'alert');
    for (const [k, v, c] of rows) { const r = el('div'); r.append(el('dt', '', k), el('dd', c || '', v)); dl.append(r); }
    acts.append(ok, no); d.append(el('h2', '', title), dl); if (note) d.append(el('p', 'muted small', note)); d.append(err, acts);
    let busy = false;
    no.onclick = () => { if (!busy) d.close(); };
    d.addEventListener('cancel', (e) => { if (busy) e.preventDefault(); });
    ok.onclick = async () => {
      if (busy) return;
      busy = true; ok.disabled = no.disabled = true; ok.textContent = '보내는 중…'; err.hidden = true;
      try { await run(); d.close(); }
      catch (e) {
        err.textContent = e.status === 0 || e.status === 202 ? `${e.message} 접수됐을 수도 있으니 다시 누르기 전에 주문 목록을 확인해 주세요.` : e.message;
        err.hidden = false; ok.hidden = true; no.textContent = '닫기';   // 같은 주문이 두 번 나가지 않게, 다시 하려면 창을 새로 연다
      } finally { busy = false; no.disabled = false; pull(); }
    };
    document.body.append(d); d.showModal(); no.focus();
  }

  // 마왕(오른 봉) 대 천사(내린 봉). bars: [[t,시,고,저,종]…]. 봉 몸통 길이의 합을 견준다: 실제 시세만 쓰고, 앞날을 말하지 않는다
  const force = (bars) => bars.reduce((s, b) => { const d = b[4] - b[1]; if (d > 0) s.up += d; else if (d < 0) s.down -= d; return s; }, { up: 0, down: 0 });
  // 값만 있는 줄([t, 값])은 바로 앞 값과의 차이를 봉으로 본다
  const steps = (points) => points.slice(1).map((p, i) => [p[0], points[i][1], 0, 0, p[1]]);
  // 자산 기록: 입금을 오른 것으로 세지 않게, 모든 날에 기준가(nav)가 있으면 그것으로 견준다
  const levels = (points) => { const nav = points.every((p) => p.nav > 0); return points.map((p) => [p.date, nav ? p.nav : p.value ?? p.equity]); };
  // 마지막 봉부터 같은 편이 이어진 수(2봉이면 부하 1마리, 4봉부터 3마리)
  function streak(bars) { let n = 0; const side = (b) => Math.sign(b[4] - b[1]), s = bars.length ? side(bars.at(-1)) : 0; if (s) for (let i = bars.length - 1; i >= 0 && side(bars[i]) === s; i--) n++; return { side: s, n: Math.min(3, Math.max(0, n - 1)) }; }
  const PET = { up: '<svg viewBox="0 0 24 16"><path d="M12 5 L9 1 L9 5 Q4 1 0 6 Q4 6 5 11 Q9 9 12 15 Q15 9 19 11 Q20 6 24 6 Q20 1 15 5 L15 1 Z"/></svg>', down: '<svg viewBox="0 0 24 16"><path d="M5 15 A5 5 0 0 1 5 6 A6 6 0 0 1 16 4 A5.500 5.500 0 0 1 19 15 Z"/></svg>' };   // 아기 박쥐 · 아기 구름
  // id: 무엇의 대결인지(종목·기간). 같은 대결에서 이기는 쪽이 뒤집힐 때만 꽈당 넘어진다
  function duel(host, bars, big = false, id = '') {
    const f = force(bars), all = f.up + f.down;
    host.hidden = !(all > 0) || !window.Devil; if (host.hidden) return host;
    const p = Math.round(f.up / all * 100), lead = p > 52 ? 'up' : p < 48 ? 'down' : 'even', run = streak(bars), key = [p, big, run.side, run.n, id].join();
    if (host.dataset.key === key) return host;
    if (host.dataset.lead !== lead) {   // 이기는 쪽이 바뀔 때만 다시 그려서 움직임이 끊기지 않게
      const flip = host.dataset.id === id && host.dataset.lead && host.dataset.lead !== 'even' && lead !== 'even';
      host.dataset.lead = lead; host.className = `duel ${lead}${big ? ' big' : ''}${flip ? ' flip' : ''}`; host.setAttribute('role', 'img');
      const a = el('span', 'du-a'), b = el('span', 'du-b'), mid = el('span', 'du-mid'), top = el('span', 'du-top'), bar = el('span', 'du-bar');
      a.innerHTML = Devil.svg(lead === 'up' ? 'happy' : lead === 'down' ? 'cry' : 'calm', '', lead === 'up' ? 'crown' : ''); b.innerHTML = Devil.angel(lead === 'down' ? 'happy' : lead === 'up' ? 'cry' : 'calm', '', lead === 'down');
      top.append(el('b', 'gain'), el('small'), el('b', 'loss')); bar.append(el('s'), el('i', 'pets up'), el('i', 'pets down'), el('em', '', lead === 'even' ? '♥' : '')); mid.append(top, bar); host.replaceChildren(a, mid, b);
    }
    host.dataset.key = key; host.dataset.id = id; host.style.setProperty('--p', `${p}%`); host.style.setProperty('--lean', `${((p - 50) * 0.24).toFixed(1)}deg`);
    host.querySelector('.du-top .gain').textContent = `마왕 ${p}%`; host.querySelector('.du-top .loss').textContent = `${100 - p}% 천사`;
    host.querySelector('.du-top small').textContent = p >= 75 ? '마왕 압도' : p <= 25 ? '천사 압도' : { up: '마왕 우세', down: '천사 우세', even: '휴전 중' }[lead];
    for (const [k, s] of [['up', 1], ['down', -1]]) host.querySelector(`.pets.${k}`).innerHTML = run.side === s ? PET[k].repeat(run.n) : '';
    host.setAttribute('aria-label', `마왕(오른 봉) ${p}%, 천사(내린 봉) ${100 - p}%`);
    return host;
  }
  // 얼굴을 얹을 봉: 가장 크게 오른 봉, 가장 크게 내린 봉, 마지막 봉. 겹치면 앞의 것만
  function heroes(bars) {
    let up = -1, down = -1; bars.forEach((b, i) => { const d = b[4] - b[1]; if (d > 0 && (up < 0 || d > bars[up][4] - bars[up][1])) up = i; if (d < 0 && (down < 0 || d < bars[down][4] - bars[down][1])) down = i; });
    const last = bars.length - 1; return [...new Set([up, down, bars[last]?.[4] !== bars[last]?.[1] ? last : -1])].filter((i) => i >= 0);
  }
  // 1분봉. bars: [[t,o,h,l,c]…], lines: [{ y, text, cls }], marks: [{ t, y, side }]
  function candles(bars, { lines = [], marks = [], h = 108, label = '' } = {}) {
    const W = 340, R = bars.at(-1)?.[4] >= 1e6 ? 56 : 46, B = 15, T = 5, n = Math.max(bars.length, 24), w = (W - R) / n;
    const ys = [...bars.flatMap((b) => [b[2], b[3]]), ...lines.map((l) => l.y), ...marks.map((m) => m.y)].filter(Number.isFinite);
    const lo = Math.min(...ys), hi = Math.max(...ys), pad = (hi - lo || hi * 0.002) * 0.06, a = lo - pad, z = hi + pad;
    const Y = (v) => T + (z - v) / (z - a) * (h - B - T), X = (i) => (i + 0.5) * w, s = svg('svg', { viewBox: `0 0 ${W} ${h}`, class: 'mini', role: 'img', 'aria-label': label });
    const at = new Map(bars.map((b, i) => [b[0], i]));
    for (const l of lines) s.append(svg('line', { x1: 0, x2: W - R, y1: Y(l.y), y2: Y(l.y), class: `mini-line ${l.cls || ''}` }));
    const paths = { up: ['', ''], down: ['', ''] };   // [심지, 몸통]
    bars.forEach((b, i) => {
      const p = paths[b[4] >= b[1] ? 'up' : 'down'], x = X(i), bw = Math.min(5, Math.max(1.2, w * 0.7)), y0 = Y(Math.max(b[1], b[4])), y1 = Math.max(Y(Math.min(b[1], b[4])), y0 + 0.9);
      p[0] += `M${x.toFixed(1)} ${Y(b[2]).toFixed(1)}V${Y(b[3]).toFixed(1)}`;
      p[1] += `M${(x - bw / 2).toFixed(1)} ${y0.toFixed(1)}h${bw.toFixed(1)}V${y1.toFixed(1)}h-${bw.toFixed(1)}Z`;
    });
    for (const k of ['up', 'down']) if (paths[k][0]) s.append(svg('path', { d: paths[k][0], class: `mini-wick ${k}` }), svg('path', { d: paths[k][1], class: `mini-body ${k}` }));
    if (window.Devil) { const put = []; for (const i of heroes(bars)) { const c = bars[i], u = c[4] > c[1], x = Math.min(W - R - 7, Math.max(8, X(i))), y = Math.min(h - B - 7, Math.max(8, u ? Y(c[2]) - 9 : Y(c[3]) + 9)); if (put.some((q) => Math.hypot(q[0] - x, q[1] - y) < 14)) continue; put.push([x, y]); s.append(Devil.mark(u, x, y, 16)); } }
    // 오른쪽 가격표: 겹치면 아래로 민다(지금 가격이 먼저)
    const last = bars.at(-1), tags = [...(last ? [{ y: last[4], text: num(last[4]), cls: 'now' }] : []), ...lines], used = [];
    for (const g of tags) { const y = Y(g.y) + 3.5; if (used.some((u) => Math.abs(u - y) < 10)) continue; used.push(y); s.append(svg('text', { x: W - R + 4, y, class: `mini-tag ${g.cls || ''}` }, g.text)); }
    for (const m of marks) {
      const i = at.get(m.t); if (i === undefined || !Number.isFinite(m.y)) continue;
      const x = X(i), y = Y(m.y), d = m.side === 'buy' ? `M${x} ${y + 2}l5 8h-10Z` : `M${x} ${y - 2}l5 -8h-10Z`;
      s.append(svg('path', { d, class: `mini-mark ${m.side}` }));
    }
    let shown = -99;
    bars.forEach((b, i) => { if (/(00|30)$/.test(b[0]) && X(i) - shown > 40 && X(i) < W - R - 12) { shown = X(i); s.append(svg('text', { x: Math.max(0, X(i) - 12), y: h - 3, class: 'mini-time' }, `${b[0].slice(0, 2)}:${b[0].slice(2)}`)); } });
    return s;
  }

  // 시세가 어디서 온 것인지 한 줄로
  const clock = (iso) => (iso ? String(iso).slice(11, 19) : '');
  const brk = () => UI.focus?.live?.broker?.short || '한투';
  const source = (q) => (q ? `${brk()} ${q.src === 'live' ? '실시간' : '조회'} · ${clock(q.at)}` : '증권사 가격을 기다리는 중');

  // /api/focus는 여기서만 읽어 여러 카드가 같이 쓴다. 매매 탭을 보는 장중에는 1초, 아니면 30초마다
  let busy = false, nextAt = 0, down = false;   // down: 누르는 중에 화면을 새로 그리면 버튼이 안 눌린다
  document.addEventListener('pointerdown', () => { down = true; }, true);
  for (const t of ['pointerup', 'pointercancel']) document.addEventListener(t, () => { setTimeout(() => { down = false; }, 60); }, true);
  async function pull() {
    if (busy) return;
    busy = true;
    try { UI.focus = await call('/api/focus?bars=1'); if (!down) window.dispatchEvent(new CustomEvent('ai:focus', { detail: UI.focus })); }
    catch (e) { window.dispatchEvent(new CustomEvent('ai:focus-error', { detail: e })); }
    finally { busy = false; const m = mins(), fast = document.getElementById('daytrade')?.offsetParent && m >= 540 && m <= 930 && kst().getUTCDay() % 6; nextAt = Date.now() + (fast ? 1e3 : 30e3); }
  }
  setInterval(() => { if (!document.hidden && Date.now() >= nextAt) pull(); }, 500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pull(); });
  document.addEventListener('autoinvest:tab', () => { nextAt = Math.min(nextAt, Date.now() + 300); });

  // 매매 탭 안의 세 화면
  const VIEWS = ['top5', 'direct', 'ratio'];
  function view(v, open = false) {
    if (!VIEWS.includes(v)) v = 'top5';
    try { localStorage.setItem('dt-view', v); } catch { /* 저장이 막힌 환경 */ }
    UI.now = v;
    for (const b of document.querySelectorAll('.dt-view')) b.setAttribute('aria-selected', String(b.dataset.view === v));
    for (const p of document.querySelectorAll('[data-pane]')) p.hidden = p.dataset.pane !== v;
    if (open) { document.querySelector('#nav [data-tab="daytrade"]')?.click(); window.scrollTo(0, 0); }
    window.dispatchEvent(new Event('ai:view'));
  }
  // 지금 들고 있는 종목 전부(장타 ETF + top5 + 직접 매매). /api/state에는 장타 ETF만 있어서 매매 데스크가 든 종목을 합친다.
  // 장타 ETF의 수량은 계좌 전체 잔고라 직접 산 것까지 들어 있다(같은 코드를 또 넣으면 두 번 센다). top5와 직접은 장부가 따로라 둘 다 보인다
  function held(state) {
    const eq = state?.equity, x = UI.focus?.exec, out = (state?.holdings || []).filter((h) => h.qty > 0).map((h) => ({ ...h, role: '' }));
    if (!x || x.off) return out;
    for (const [role, list] of [['top5', x.held], ['direct', x.direct?.held]]) for (const h of list || []) {
      if (!(h.qty > 0) || out.some((o) => !o.role && o.code === h.code)) continue;
      const value = h.qty * h.price, paid = h.qty * h.avgPrice;
      out.push({ ...h, role, value, pnl: Math.round(value - paid), pnlRate: paid > 0 ? value / paid - 1 : NaN, weight: eq > 0 ? value / eq : NaN });
    }
    return out;
  }
  window.UI = { held, duel, force, streak, heroes, steps, levels, el, svg, num, won, swon, dayWon, dayRet, fees, pct, tone, kst, today, mins, hm, step, call, toast, ask, candles, clock, source, brk, pull, view, focus: null, now: 'top5' };
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b) view(b.dataset.view, !b.classList.contains('dt-view')); });
  document.addEventListener('DOMContentLoaded', () => { let v; try { v = localStorage.getItem('dt-view'); } catch { /* 저장이 막힌 환경 */ } view(v); pull(); });
})();
