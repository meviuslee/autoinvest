(() => {
  'use strict';
  const root = document.getElementById('lab');
  if (!root) return;
  const NS = 'http://www.w3.org/2000/svg';
  const won = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });
  const pct = (v, sign = true, digits = 2) => Number.isFinite(v) ? `${sign && v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(digits)}%` : '—';
  const day = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? `${+value.slice(5, 7)}월 ${+value.slice(8)}일` : '—';
  let data = null, active = false, timer = 0, request = null, failed = false, seen = 0;
  const open = new Set();

  function el(tag, cls, ...kids) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    e.append(...kids.filter(k => k !== null && k !== undefined));
    return e;
  }
  function svg(tag, attrs) {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    return e;
  }
  const tone = v => v > 0 ? 'gain' : v < 0 ? 'loss' : '';
  const color = i => `lb-c${i % 6}`;

  function chart(items) {
    const days = [...new Set(items.flatMap(s => s.curve.map(p => p[0])))].sort();
    if (days.length < 2) return el('p', 'empty', `${day(data.start)} 시가부터 시작해요. 이틀 치가 쌓이면 그래프가 나와요.`);
    const W = Math.max(260, Math.floor(root.clientWidth) - 44), H = 210, R = W - 54, T = 10, B = 180;
    const rows = items.map(s => s.curve.map(([d, v]) => [days.indexOf(d), v / data.cash - 1]));
    const all = rows.flat().map(p => p[1]).concat(0);
    const pad = Math.max((Math.max(...all) - Math.min(...all)) * .1, .002), hi = Math.max(...all) + pad, lo = Math.min(...all) - pad;
    const x = i => 4 + i / (days.length - 1) * (R - 8), y = v => T + (hi - v) / (hi - lo) * (B - T);
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'lb-svg', role: 'img', 'aria-label': `가상 매매 수익률 비교. ${items.map(q => `${q.name} ${pct(q.ret)}`).join(', ')}` });
    const text = (tx, ty, v, a) => { const t = svg('text', { x: tx, y: ty, 'text-anchor': a, class: 'lb-axis' }); t.textContent = v; s.append(t); };
    for (let i = 0; i < 4; i++) {
      const v = hi - (hi - lo) * i / 3;
      s.append(svg('line', { x1: 4, x2: R, y1: y(v), y2: y(v), class: 'grid-line' }));
      text(W - 1, y(v) + 4, pct(v, true, 1), 'end');
    }
    s.append(svg('line', { x1: 4, x2: R, y1: y(0), y2: y(0), class: 'lb-zero' }));
    rows.forEach((r, i) => {
      if (!r.length) return;
      const idx = data.strategies.indexOf(items[i]);
      s.append(svg('path', { d: r.map((p, k) => `${k ? 'L' : 'M'}${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join(''), class: `lb-line ${color(idx)}` }));
      s.append(svg('circle', { cx: x(r.at(-1)[0]), cy: y(r.at(-1)[1]), r: 3.5, class: `lb-dot ${color(idx)}` }));
    });
    text(4, H - 8, day(days[0]), 'start');
    text(R, H - 8, day(days.at(-1)), 'end');
    return s;
  }
  function facts(rows) {
    const dl = el('dl', 'facts compact');
    for (const [k, v, cls] of rows) dl.append(el('div', '', el('dt', '', k), el('dd', cls || '', v)));
    return dl;
  }
  function card(s) {
    const i = data.strategies.indexOf(s), d = el('details', 'lb-item');
    d.open = open.has(s.id);
    d.addEventListener('toggle', () => { if (d.isConnected) d.open ? open.add(s.id) : open.delete(s.id); });
    const held = s.holdings.length ? s.holdings.map(h => h.name).join(', ') : '현금';
    d.append(el('summary', '',
      el('span', `lb-mark ${color(i)}`),
      el('span', 'lb-name', el('strong', '', s.name), el('span', '', held)),
      el('span', 'lb-value', el('strong', tone(s.ret), pct(s.ret)), el('span', '', `${won.format(s.value)}원`))));
    const body = el('div', 'lb-body', el('p', 'small', s.idea), el('p', 'fine', `약점: ${s.risk}`));
    if (s.by) body.append(el('p', 'fine', `제안: ${s.by}`));
    const chips = [...new Map([...s.holdings, ...s.fills].filter(h => h.code).map(h => [h.code, h.name])).entries()];
    if (chips.length) { const row = el('p', 'pi-chips', el('span', 'fine', '상품 설명:')); for (const [c, n] of chips) { const b = el('span', 'pi-chip tappable', n || c); b.dataset.code = c; b.dataset.name = n || ''; row.append(b); } body.append(row); }
    if (s.holdings.length) body.append(facts(s.holdings.map(h => [h.name, `${pct(h.weight, false, 0)} · ${pct(h.ret)}`, tone(h.ret)])));
    if (s.plan) body.append(el('p', 'fine', `지금 시세로 본 다음 거래일 계획: ${s.plan.length ? s.plan.map(p => `${p.name} ${pct(p.weight, false, 0)}`).join(', ') : '모두 현금'}`));
    if (s.test) body.append(el('h3', '', '과거 시험 결과'), facts([
      ['기간', s.test.period], ['연 수익률', pct(s.test.cagr, true, 1), tone(s.test.cagr)], ['같은 기간 지금 방식', pct(s.test.baseCagr, true, 1)],
      ['가장 크게 떨어졌을 때', pct(s.test.dd, true, 0), 'loss'], ['연간 매매', `${Math.round(s.test.trades)}회`]]));
    body.append(el('h3', '', `매매 내역 ${s.trades}건`));
    if (!s.fills.length) body.append(el('p', 'fine', '아직 매매가 없어요.'));
    for (const f of s.fills) {
      const row = el('p', 'lb-fill tappable',
      el('span', `side ${f.side}`, f.side === 'buy' ? '매수' : '매도'), el('span', '', `${day(f.date)} ${f.name}`),
      el('span', '', `${won.format(f.qty)}주 × ${won.format(f.price)}원`),
      f.side === 'sell' ? el('span', tone(f.profit), `${f.profit > 0 ? '+' : ''}${won.format(f.profit)}원`) : null);
      if (f.code) { row.dataset.code = f.code; row.dataset.name = f.name || ''; }
      body.append(row);
    }
    d.append(body);
    return d;
  }
  function render() {
    if (!active) return;
    seen = root.clientWidth;
    const top = root.scrollTop, title = el('h1', 'page-title', '투자법 비교');
    if (!data) return root.replaceChildren(title, el('p', 'empty', failed ? '불러오지 못했어요. 잠시 후 다시 시도할게요.' : '불러오고 있어요.'));
    const ranked = [...data.strategies].sort((a, b) => b.ret - a.ret);
    const note = failed || data.error ? el('p', 'notice warn', '최근 시세를 가져오지 못해 마지막 결과를 보여주고 있어요.') : null;
    root.replaceChildren(title,
      el('article', 'card', el('div', 'section-head', el('h2', '', '가상 수익률'), el('span', 'tag', '각 1,000만원')), ...(note ? [note] : []), chart(ranked),
        el('div', 'lb-list', ...ranked.map(card))),
      el('p', 'fine', '모두 가상 계산이며 한투 모의계좌의 주문에는 영향이 없어요. 전날까지의 시세로 정하고 다음 거래일 시가에 사고판 것으로 계산해요. 매매 비용과 매매차익 세금 15.4%를 뺀 결과예요.'),
      el('p', 'fine', '과거 시험은 여러 방법 중 성적이 좋은 것을 고른 결과라 앞으로는 이보다 낮을 수 있어요.'));
    root.scrollTop = top;
  }
  async function load() {
    clearTimeout(timer);
    if (!active || document.hidden) return;
    request?.abort();
    const mine = request = new AbortController(), limit = setTimeout(() => mine.abort(), 15000);
    try {
      const r = await fetch('/api/lab', { cache: 'no-store', credentials: 'same-origin', signal: mine.signal });
      if (request !== mine) return;
      if (r.status === 401) { document.dispatchEvent(new CustomEvent('autoinvest:unauthorized')); return; }
      if (!r.ok) throw new Error();
      const next = await r.json();
      if (request !== mine) return;
      const changed = failed || JSON.stringify(next) !== JSON.stringify(data);
      data = next; failed = false;
      if (changed) render();
    } catch {
      if (request !== mine) return;
      failed = true; render();
    } finally {
      clearTimeout(limit);
      if (request === mine) { request = null; if (active) timer = setTimeout(load, 60000); }
    }
  }
  function stop() { clearTimeout(timer); const r = request; request = null; r?.abort(); }
  document.addEventListener('autoinvest:panes', event => {
    const on = Boolean(event.detail?.includes('lab'));
    if (event.detail === null) { data = null; open.clear(); root.replaceChildren(); }
    if (on === active) return;
    active = on;
    if (on) { render(); load(); } else stop();
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); else load(); });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => { if (active && data && root.clientWidth && root.clientWidth !== seen) render(); }).observe(root);
})();
