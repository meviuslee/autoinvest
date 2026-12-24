// 단타 탭 맨 위 '단타 모의계좌' 카드: 한투 모의계좌에서 실제로 낸 단타 주문의 하루 수익률 그래프와 체결 기록(/api/day-exec).
(() => {
  'use strict';
  const box = document.getElementById('da-card');
  if (!box) return;
  const $ = (id) => document.getElementById(id);
  const NS = 'http://www.w3.org/2000/svg';
  const NAMES = { 122630: 'KODEX 레버리지', 114800: 'KODEX 인버스', 233740: '코스닥 레버리지', 251340: '코스닥 인버스' };
  const won = (v) => Number.isFinite(v) ? `${Math.round(v).toLocaleString('ko-KR')}원` : '—';
  const pct = (v) => Number.isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(2)}%` : '—';
  const tone = (v) => (v > 0 ? 'gain' : v < 0 ? 'loss' : '');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const svg = (tag, a) => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); return e; };

  const kst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const dayName = (d) => !d || d === kst() ? '오늘' : d.slice(5).replace('-', '.');   // 쉬는 날에는 마지막 거래일 날짜로 부른다

  // 하루 수익률: 그날 시작 대비 끝(그날 들어온 입금은 뺀다)
  const dayRet = (d) => d.start > 0 && Number.isFinite(d.end) ? (d.end - (d.in || 0)) / d.start - 1 : null;
  function series(v) {
    const days = [...(v.days || [])];
    if (v.today && v.today.start && !days.some((d) => d.day === v.today.day)) days.push(v.today);
    let nav = 1;
    return days.map((d) => { const r = dayRet(d); if (Number.isFinite(r)) nav *= 1 + r; return { day: d.day, r, nav }; });
  }

  // 막대 = 하루 수익률, 선 = 누적
  function chart(rows) {
    const W = 320, H = 112, P = { l: 48, r: 6, t: 12, b: 22 };
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'da-svg', role: 'img', 'aria-label': `단타 모의계좌 하루 수익률 ${rows.length}일` });
    if (!rows.length) return s;
    const rs = rows.map((x) => x.r || 0), cum = rows.map((x) => x.nav - 1);
    const lo = Math.min(0, ...rs, ...cum), hi = Math.max(0, ...rs, ...cum), span = hi - lo || 0.01;
    const y = (v) => P.t + (hi - v) / span * (H - P.t - P.b);
    const slots = Math.max(rows.length, 8), bw = (W - P.l - P.r) / slots, x = (i) => P.l + ((slots - rows.length) / 2 + i) * bw;   // 날이 적으면 최소 8칸 가운데에
    s.append(svg('line', { x1: P.l, x2: W - P.r, y1: y(0), y2: y(0), class: 'da-zero' }));
    for (const v of [hi, lo]) { const t = svg('text', { x: P.l - 4, y: y(v) + 3, 'text-anchor': 'end', class: 'da-axis' }); t.textContent = pct(v); s.append(t); }
    rows.forEach((d, i) => {
      if (!Number.isFinite(d.r)) return;
      const w = Math.min(bw * 0.7, 9);
      s.append(svg('rect', { x: x(i) + (bw - w) / 2, width: Math.max(1, w), y: Math.min(y(0), y(d.r)), height: Math.max(1, Math.abs(y(d.r) - y(0))), class: d.r >= 0 ? 'da-up' : 'da-down' }));
    });
    s.append(svg('path', { d: cum.map((v, i) => `${i ? 'L' : 'M'}${(x(i) + bw / 2).toFixed(1)} ${y(v).toFixed(1)}`).join(''), class: 'da-cum' }));
    if (rows.length === 1) s.append(svg('circle', { cx: x(0) + bw / 2, cy: y(cum[0]), r: 2.5, class: 'da-cum' }));
    const near = x(rows.length - 1) - x(0) < 60;   // 날이 적으면 끝에 기간 하나로
    for (const i of near ? [rows.length - 1] : [0, rows.length - 1]) { const t = svg('text', { x: near ? (x(0) + x(rows.length - 1) + bw) / 2 : i ? x(i) + bw : x(0), y: H - 4, 'text-anchor': near ? 'middle' : i ? 'end' : 'start', class: 'da-axis' }); const md = (k) => rows[k].day.slice(5).replace('-', '.'); t.textContent = near && rows.length > 1 ? `${md(0)}~${md(rows.length - 1)}` : md(i); s.append(t); }
    return s;
  }

  // 체결 기록: 날짜별로 묶고, 매도에는 직전 같은 종목 매수가 대비 손익률을 붙인다(수수료 전)
  function trades(fills) {
    const list = el('div', 'da-trades');
    if (!fills.length) { list.append(el('p', 'muted small', '아직 체결이 없어요.')); return list; }
    const bought = {};   // 매도 전까지 나눠 체결된 매수는 수량 가중 평균가로 본다
    const sellPnl = new Map();
    for (const f of [...fills].reverse()) {
      const b = bought[f.code] ||= { qty: 0, amt: 0 };
      if (f.side === 'buy') { b.qty += f.qty; b.amt += f.qty * f.price; }
      else if (b.qty >= f.qty) { const avg = b.amt / b.qty; sellPnl.set(f, f.price / avg - 1); b.qty -= f.qty; b.amt = b.qty * avg; }
      else b.qty = b.amt = 0;   // 매수 기록이 최근 50건 밖이면 손익률을 붙이지 않는다
    }
    let day = null, ul = null;
    for (const f of fills) {
      if (f.day !== day) { day = f.day; list.append(el('h3', 'da-day', day.replaceAll('-', '.'))); ul = el('ul', 'da-list'); list.append(ul); }
      const li = el('li'); li.dataset.code = f.code; li.dataset.name = NAMES[f.code] || ''; li.className = 'tappable';
      const side = el('span', 'da-side ' + (f.side === 'buy' ? 'gain' : 'loss'), f.side === 'buy' ? '매수' : '매도');
      const p = sellPnl.get(f);
      li.append(el('span', 'da-time', (f.at || '').slice(11, 16)), side, el('span', 'da-name', NAMES[f.code] || f.code),
        el('span', 'da-qty', `${f.qty.toLocaleString('ko-KR')}주 · ${won(f.price)}`), el('span', 'da-pnl ' + tone(p), p == null ? '' : pct(p)));
      ul.append(li);
    }
    return list;
  }

  // 모의(실제 주문) vs 가상(분봉 가격으로 체결됐다고 가정) — 같은 전략, 둘 다 있는 날만 비교
  function compare(v, lab) {
    const book = (lab?.books || []).find((b) => b.id === v.book);
    const box = el('div', 'da-vs');
    if (!book) { box.append(el('p', 'muted small', lab ? '같은 전략의 가상 장부를 찾지 못했어요.' : '가상 장부를 불러오지 못했어요. 잠시 뒤 다시 비교해요.')); return box; }
    const virt = new Map((book.history || []).map((h) => [h.day, h.ret]));
    const t = book.today;
    if (t?.day && !virt.has(t.day) && t.start > 0 && Number.isFinite(t.equity)) virt.set(t.day, t.equity / t.start - 1);
    const both = series(v).filter((d) => Number.isFinite(d.r) && Number.isFinite(virt.get(d.day))).map((d) => ({ day: d.day, m: d.r, g: virt.get(d.day) }));
    if (!both.length) { box.append(el('p', 'muted small', '가상 장부와 겹치는 날이 쌓이면 차이를 보여 줘요.')); return box; }
    const cum = (k) => both.reduce((a, d) => a * (1 + d[k]), 1) - 1;
    const m = cum('m'), g = cum('g');
    const absAvg = both.reduce((a, d) => a + Math.abs(d.m - d.g), 0) / both.length;   // +2, −2가 상쇄돼 0으로 보이지 않게
    const pp = (x) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x * 100).toFixed(2)}%p`;
    const dl = el('dl', 'facts');
    for (const [dt, dd, c] of [['모의계좌 (실제 주문)', pct(m), tone(m)], ['가상 장부 (주문 없음)', pct(g), tone(g)], [`누적 차이 (${both.length}일)`, pp(m - g), tone(m - g)], ['하루 평균 차이', `${(absAvg * 100).toFixed(2)}%p`, '']]) {
      const d = el('div'); d.append(el('dt', '', dt), el('dd', c || '', dd)); dl.append(d);
    }
    const tb = el('table', 'da-vs-table'), head = el('tr');
    for (const h of ['날짜', '모의', '가상', '차이']) head.append(el('th', '', h));
    tb.append(head);
    for (const d of both.slice(-5).reverse()) {
      const tr = el('tr');
      tr.append(el('td', '', d.day.slice(5).replace('-', '.')), el('td', tone(d.m), pct(d.m)), el('td', tone(d.g), pct(d.g)), el('td', tone(d.m - d.g), pp(d.m - d.g)));
      tb.append(tr);
    }
    const gap = absAvg;
    const verdict = both.length < 5 ? `비교한 날이 ${both.length}일뿐이라 아직 판단하긴 일러요(5일부터 판단).` : gap <= 0.001 ? '지금까지는 가상과 실제가 거의 같아요.' : gap <= 0.003 ? '차이가 조금 있어요. 실제 체결가·미체결 영향이에요.' : '차이가 커요. 가상 결과만 보고 판단하면 위험해요.';
    box.append(dl, tb, el('p', 'fine', `${verdict} 가상은 1분봉 가격에 바로 체결됐다고 보고, 모의계좌는 실제로 주문해서 체결가와 시간이 달라져요.`));
    return box;
  }

  function render(v) {
    if (v.off) { box.hidden = true; return; }
    box.hidden = false;
    const rows = series(v);
    const tr = rows.length && rows.at(-1).day === v.today?.day ? rows.at(-1).r : null;
    if (window.Devil && $('da-face')) $('da-face').innerHTML = Devil.svg(!Number.isFinite(tr) ? 'sleep' : tr > 0.002 ? 'happy' : tr < -0.002 ? 'cry' : 'calm', '단타 오늘 기분');
    const why = $('da-why'); if (why) { why.hidden = !v.why; why.textContent = v.why || ''; }
    const cumAll = rows.length ? rows.at(-1).nav - 1 : v.ret;
    const peakAll = rows.reduce((a, d) => Math.max(a, d.nav), 1), ddAll = rows.length ? Math.min(0, rows.at(-1).nav / peakAll - 1) : v.drawdown;
    $('da-sum').replaceChildren(...[['평가금액', v.start ? won(v.value) : '—'], [dayName(v.today?.day), pct(tr), tone(tr)], ['누적', pct(cumAll), tone(cumAll)]]
      .map(([k, val, c]) => { const d = el('div', 'fx-stat'); d.append(el('span', '', k), el('strong', c || '', val)); return d; }));
    const stop = Number.isFinite(v.stop) ? Math.round(v.stop * 100) : 15;
    $('da-legend').textContent = `막대 = 하루, 선 = 누적 수익률. 지금은 고점 대비 ${pct(ddAll)}이고, −${stop}%에 닿으면 전부 팔고 멈춰요.`;
    $('da-chart').replaceChildren(rows.length ? chart(rows) : el('p', 'muted small', '장이 한 번 끝나면 그래프가 생겨요.'));
    $('da-trades').replaceChildren(trades(v.fills || []));
    if ($('da-vs')) $('da-vs').replaceChildren(compare(v, lab));
  }
  let lab = null;

  async function load() {
    if (document.hidden) return;
    const err = $('da-error');
    try {
      const r = await fetch('/api/day-exec', { cache: 'no-store', headers: { Accept: 'application/json' } });
      if (r.status === 404) { box.hidden = true; return; }   // 이 기능이 없는 서버(PC)
      if (!r.ok) throw new Error(r.status);
      const v = await r.json();
      lab = null;
      try { const q = await fetch('/api/daytrade', { cache: 'no-store', headers: { Accept: 'application/json' } }); if (q.ok) lab = await q.json(); } catch {}   // 가상 장부는 없어도 카드는 그린다
      render(v); err.hidden = true;
    } catch {   // 조회 실패와 '기록 없음'을 구분해 보여 준다
      box.hidden = false; err.hidden = false;
      err.textContent = $('da-sum').childElementCount ? '갱신하지 못했어요. 마지막으로 받은 내용을 보여 줘요.' : '단타 기록을 불러오지 못했어요. 잠시 뒤 다시 시도해요.';
    }
  }
  load();
  setInterval(load, 30e3);
  document.addEventListener('visibilitychange', load);
})();
