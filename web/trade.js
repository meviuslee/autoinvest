// 매매 탭 '직접 매매' 화면: 종목을 찾아 지정가로 사고판다. 직접 매매 몫의 돈만 쓰고, 자동 매매는 여기서 산 종목을 팔지 않는다.
(() => {
  'use strict';
  const box = document.getElementById('tr-card');
  if (!box) return;
  const { el, won, swon, pct, tone, num, step } = UI, $ = (id) => document.getElementById(id);
  let pick = null, q = null, side = 'buy', qty = 1, seq = 0, nextAt = 0, loading = false, findT, typed = false, got = 0;
  const cancelling = new Set();   // 취소를 보낸 주문번호(2초마다 다시 그려도 버튼이 되살아나지 않게)

  // ---- 찾기 ----
  const input = $('tr-find'), out = $('tr-found');
  input.addEventListener('input', () => { clearTimeout(findT); findT = setTimeout(find, 220); });
  $('tr-form').addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(findT); find().then(() => { if (out.children.length === 1) out.querySelector('button')?.click(); }); input.blur(); });
  async function find() {
    const text = input.value.trim(), my = ++seq;
    if (!text) { out.replaceChildren(); return; }
    let items = [], bad = false;
    try { items = (await UI.call(`/api/find?q=${encodeURIComponent(text)}`)).items || []; } catch { bad = true; }
    if (my !== seq) return;
    out.replaceChildren(...items.slice(0, 8).map((x) => { const li = el('li'), b = el('button', '', x.name); b.type = 'button'; b.append(el('small', '', x.code)); b.onclick = () => choose(x.code, x.name); li.append(b); return li; }));
    if (!items.length) out.replaceChildren(el('li', 'muted small', bad ? '찾지 못했어요. 잠시 뒤 다시 해 주세요.' : '맞는 종목이 없어요. ETF는 비율에서 조절해요.'));
  }
  function choose(code, name, s = 'buy') {
    ++seq; pick = { code, name }; q = null; side = s; qty = 1; typed = false; input.value = ''; out.replaceChildren();
    $('tr-order').hidden = false; draw(); load(true);
  }

  // ---- 가격 ----
  async function load(first = false) {
    if (!pick || loading && !first) return;
    loading = true; const code = pick.code;
    try {
      const r = await UI.call(`/api/quote?code=${code}`);
      if (pick?.code !== code) return;
      q = r; got = Date.now(); if (first && !typed) qty = side === 'sell' ? Math.max(1, r.limits?.direct || 1) : 1;
      $('tr-error').hidden = true;
    } catch (e) { if (pick?.code === code) { $('tr-error').textContent = e.message; $('tr-error').hidden = false; } }
    finally { loading = false; const m = UI.mins(); nextAt = Date.now() + (m >= 540 && m <= 930 ? 1e3 : 20e3); if (pick?.code === code) draw(); }
  }
  setInterval(() => { if (pick && !document.hidden && box.offsetParent && Date.now() >= nextAt) load(); }, 500);

  // 지정가: 바로 체결되기 쉽게 지금 가격보다 한 칸 위(살 때)·아래(팔 때)
  const limit = () => { if (!q) return null; const s = step(q.c); return side === 'buy' ? Math.ceil(q.c / s) * s + s : Math.max(1, Math.floor((q.c - 1) / step(q.c - 1)) * step(q.c - 1)); };
  const most = () => { const p = limit(), L = q?.limits; return !p || !L ? 0 : side === 'buy' ? Math.floor(L.cash / (p * 1.00015)) : L.direct; };

  function draw() {
    if (!pick) return;
    const p = limit(), max = most(), L = q?.limits, buy = side === 'buy';
    $('tr-name').textContent = pick.name; $('tr-code').textContent = pick.code;
    $('tr-price').textContent = q ? won(q.c) : '—'; $('tr-rate').textContent = q ? pct(q.r) : ''; $('tr-rate').className = tone(q?.r);
    $('tr-src').textContent = UI.source(q);
    $('tr-chart').replaceChildren(...(q?.bars?.length > 1 ? [UI.candles(q.bars.slice(-130), { h: 130, label: `${pick.name} 1분봉` })] : []));
    UI.duel($('tr-duel'), q?.bars?.slice(-130) || [], true, pick.code);
    for (const b of $('tr-side').children) b.setAttribute('aria-pressed', String(b.dataset.side === side));
    if (document.activeElement !== $('tr-qty')) $('tr-qty').value = String(qty);
    $('tr-max').textContent = q ? `최대 ${num(max)}주` : '최대';
    $('tr-limit').textContent = p ? `${won(p)} 지정가` : '—';
    $('tr-amt-label').textContent = buy ? '살 금액' : '팔 금액'; $('tr-amt').textContent = p ? won(p * qty) : '—';
    $('tr-left').textContent = L && p ? won(buy ? L.cash - p * qty * 1.00015 : L.cash + p * qty * 0.99785) : '—';
    const why = !q ? '가격을 받는 중이에요.' : Date.now() - got > 15e3 && q.open ? '가격을 다시 받는 중이에요. 새 가격이 오면 주문할 수 있어요.' : !L ? '모의 주문이 꺼져 있어요.' : !q.open ? '장중(09:00~15:19)에만 주문할 수 있어요.' : buy && !L.share ? '직접 매매 비율이 0%예요. 먼저 비율을 정해 주세요.'
      : !buy && !L.direct ? '직접 매매로 산 이 종목이 없어요.' : !(qty >= 1) ? '수량을 넣어 주세요.' : qty > max ? (buy ? `직접 매매에 쓸 수 있는 돈은 ${won(L.cash)}이에요.` : `팔 수 있는 수량은 ${num(L.direct)}주예요.`) : '';
    const go = $('tr-go'); go.disabled = !!why; go.className = `primary full ask-ok ${side}`; go.textContent = `${pick.name} ${num(qty || 0)}주 ${buy ? '매수' : '매도'}`;
    $('tr-why').textContent = why || '누르면 한 번 더 확인하고 주문해요. 직접 산 종목은 자동 매매가 팔지 않아요.';
  }
  $('tr-side').addEventListener('click', (e) => { const b = e.target.closest('[data-side]'); if (b) { side = b.dataset.side; typed = false; qty = side === 'sell' ? Math.max(1, q?.limits?.direct || 1) : 1; draw(); } });
  const setQty = (n) => { typed = true; qty = Math.max(1, Math.min(999999, Math.floor(n) || 1)); draw(); };
  $('tr-minus').onclick = () => setQty(qty - 1); $('tr-plus').onclick = () => setQty(qty + 1); $('tr-max').onclick = () => { document.activeElement?.blur?.(); setQty(most()); };
  $('tr-qty').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6); typed = true; qty = +e.target.value || 0; draw(); });
  $('tr-qty').addEventListener('blur', () => { if (qty < 1) setQty(1); });
  $('tr-go').onclick = () => {
    const opened = Date.now(), o = { side, code: pick.code, qty, price: limit(), nonce: UI.nonce() }, name = pick.name, buy = side === 'buy';   // 창을 열 때의 값으로 주문한다
    UI.ask({ title: `${name} ${buy ? '살까요' : '팔까요'}?`, kind: side, action: `${num(o.qty)}주 ${buy ? '매수' : '매도'} 주문`, rows: [['수량', `${num(o.qty)}주`], [buy ? '이 가격까지 사기' : '이 가격까지 팔기', won(o.price)], [buy ? '살 금액 (최대)' : '팔 금액 (최소)', won(o.price * o.qty)]],
      note: buy ? '모의투자 주문이에요. 이보다 비싸지면 체결되지 않고 기다려요.' : '모의투자 주문이에요. 이보다 싸지면 체결되지 않고 기다려요.',
      run: async () => { if (Date.now() - opened > 60e3) throw new Error('창을 연 지 1분이 지나 가격이 바뀌었을 수 있어요. 닫고 다시 해 주세요.'); await UI.call('/api/trade', o, 40e3); UI.toast(`${name} ${buy ? '매수' : '매도'} 주문을 냈어요.`); load(); } });
  };

  // ---- 보유 · 미체결 · 기록 ----
  function book(v) {
    const d = v.exec?.direct, on = d && !v.exec.off, names = {};
    $('dv-card').hidden = !on; if (!on) return;
    const zero = !(d.share > 0) && !d.held.length && !d.open.length;
    $('tr-zero').hidden = !zero;
    const stat = (k, t, c, w) => { const n = el('div', 'fx-stat'); n.append(el('span', '', k), el('strong', c || '', t)); if (Number.isFinite(w)) n.append(el('small', c || '', swon(w))); return n; };
    $('dv-sum').replaceChildren(stat('평가금액', won(d.value)), stat('쓸 수 있는 돈', won(d.free)), stat('누적', d.share > 0 || d.fills.length ? pct(d.ret + (d.feeR || 0)) : '—', tone(d.ret + (d.feeR || 0)), Number.isFinite(d.won) ? d.won + (d.fees || 0) : null));
    UI.fees($('dv-fee'), d);
    for (const h of [...d.held, ...d.open]) names[h.code] = h.name;
    const held = d.held.map((h) => {
      const now = v.quotes?.items?.[h.code]?.c ?? h.price, r = now / h.avgPrice - 1, li = el('li'), b = el('button', 'fx-sell', '팔기'); b.type = 'button';
      b.onclick = () => { choose(h.code, h.name, 'sell'); box.scrollIntoView({ block: 'start' }); };
      li.append(el('span', 'fx-name', h.name), el('span', 'fx-r ' + tone(r), pct(r)), el('span', 'fx-from', `${num(h.qty)}주 · 산 가격 ${won(h.avgPrice)}`), el('span', 'fx-state ' + tone(r), swon((now - h.avgPrice) * h.qty)), b);
      return li;
    });
    const open = d.open.map((o) => {
      const li = el('li'), b = el('button', 'fx-sell', cancelling.has(o.id) ? '취소하는 중…' : '주문 취소'); b.type = 'button'; b.disabled = cancelling.has(o.id);
      b.onclick = async () => { cancelling.add(o.id); b.disabled = true; b.textContent = '취소하는 중…'; try { await UI.call('/api/trade/cancel', { id: o.id }, 40e3); UI.toast('주문을 취소했어요.'); } catch (e) { UI.toast(e.message); } cancelling.delete(o.id); UI.pull(); };
      li.append(el('span', 'fx-name', `${o.name} ${o.side === 'buy' ? '매수' : '매도'}`), el('span', 'fx-r', won(o.price)), el('span', 'fx-from', `${o.at.slice(11, 16)} 주문`), el('span', 'fx-state muted', `${num(o.filled)}/${num(o.qty)}주 체결`), b);
      return li;
    });
    const list = (items, empty) => { if (!items.length) return el('p', 'muted small', empty); const ul = el('ul', 'fx-list'); ul.append(...items); return ul; };
    $('dv-held').replaceChildren(list(held, '직접 산 종목이 없어요.'));
    $('dv-open-wrap').hidden = !open.length; $('dv-open').replaceChildren(list(open, ''));
    $('dv-fills').replaceChildren(list(d.fills.slice(0, 20).map((f) => {
      const li = el('li'); li.append(el('span', 'fx-name', `${names[f.code] || f.name || f.code} ${f.side === 'buy' ? '매수' : '매도'}`), el('span', 'fx-r ' + tone(f.gross ?? f.pnl), Number.isFinite(f.pnl) ? swon(f.gross ?? f.pnl) : ''), el('span', 'fx-from', `${f.day.slice(5).replace('-', '.')} ${f.at.slice(11, 16)}`), el('span', 'fx-state muted', `${num(f.qty)}주 · ${won(f.price)}`)); return li;
    }), '아직 거래가 없어요.'));
    const alien = v.exec.foreign || []; $('dv-alien').hidden = !alien.length;
    $('dv-alien').textContent = alien.length ? `앱 밖에서 산 종목도 있어요: ${alien.map((x) => `${x.name} ${num(x.qty)}주`).join(', ')}. 앱은 이 종목을 사고팔지 않아요.` : '';
  }
  window.addEventListener('ai:focus', (e) => { if (!document.hidden) book(e.detail); });
  window.addEventListener('ai:view', () => { nextAt = 0; });
})();
