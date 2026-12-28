// 매매 탭 '비율' 화면: 장타 ETF / top5 / 직접·현금 비율을 정하고, 바꾼 날부터 '안 바꿨다면'과 비교한다(/api/alloc).
(() => {
  'use strict';
  const box = document.getElementById('al2-card');
  if (!box) return;
  const { el, svg, won, pct, tone, num } = UI, $ = (id) => document.getElementById(id), KEYS = ['core', 'top5', 'direct'];
  let v = null, to = null, touched = false, busy = false, gen = 0;   // gen: 저장하기 전에 떠난 조회는 버린다
  const p100 = (x) => Math.round(x * 100), text = (s) => KEYS.map((k) => p100(s[k])).join(' / ');
  const man = (x) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${num(Math.abs(x) / 1e4)}만`;

  function preview() {
    if (!v || !to) return;
    const dirty = KEYS.some((k) => p100(to[k]) !== p100((v.pending || v.cur)[k])), T = v.total, val = v.value && { ...v.value, core: T - v.value.top5 - v.value.direct };
    for (const k of KEYS) { $('al2-b-' + k).style.width = `${p100(to[k])}%`; $('al2-t-' + k).textContent = `${p100(to[k])}%`; }
    $('al2-core').value = p100(to.core); $('al2-top5').value = p100(to.top5);
    for (const k of ['core', 'top5']) $('al2-' + k).style.setProperty('--p', `${p100(to[k])}%`);
    const tb = $('al2-rows'); tb.replaceChildren(...KEYS.map((k) => {
      const now = val && T > 0 ? val[k] : v.cur[k] * T, d = to[k] * T - now, tr = el('tr');
      tr.append(el('td', '', v.names[k]), el('td', '', T > 0 ? `${p100(now / T)}%` : '—'), el('td', '', `${p100(to[k])}%`), el('td', '', Math.abs(d) < 5e3 ? '그대로' : man(d))); return tr;
    }));
    const one = T * to.top5 / v.slots;
    $('al2-note').textContent = to.top5 > 0 ? `top5는 종목당 약 ${num(one / 1e4)}만원씩 사요. 한 종목이 −2% 손절되면 계좌는 약 −${(to.top5 / v.slots * v.sl * 100).toFixed(2)}% 줄어요.` : 'top5 비율이 0%면 새로 사지 않아요.';
    $('al2-go').disabled = !dirty || busy; $('al2-go').textContent = dirty ? '이 비율로 바꾸기' : '지금 비율이에요';
  }
  const slide = (k, other) => $('al2-' + k).addEventListener('input', (e) => { touched = true; const x = +e.target.value / 100, y = Math.min(to[other], Math.round((1 - x) * 20) / 20); to = { ...to, [k]: x, [other]: y }; to.direct = Math.max(0, Math.round((1 - to.core - to.top5) * 20) / 20); preview(); });
  slide('core', 'top5'); slide('top5', 'core');
  async function send(s) { busy = true; ++gen; try { v = await UI.call('/api/alloc', s, 30e3); touched = false; to = { ...(v.pending || v.cur) }; } finally { busy = false; render(); } }
  $('al2-go').onclick = () => {
    const s = { ...to }, held = v.flat === false;
    UI.ask({ title: '비율을 바꿀까요?', action: '이 비율로 바꾸기', rows: KEYS.map((k) => [v.names[k], `${p100(v.cur[k])}% → ${p100(s[k])}%`]),
      note: held ? 'top5가 종목을 들고 있어서, 모두 판 뒤에 바뀌어요. 그 전에는 취소할 수 있어요.' : '장타 ETF는 장중에 맞춰 사고팔고, top5는 다음에 살 때부터 새 금액으로 사요.',
      run: async () => { await send(s); UI.toast(v.pending ? 'top5를 모두 판 뒤에 바뀌어요.' : '비율을 바꿨어요.'); } });
  };
  $('al2-undo').onclick = async () => { $('al2-undo').disabled = true; try { await send({ ...v.cur }); UI.toast('비율 변경을 취소했어요.'); } catch (e) { UI.toast(e.message); } finally { $('al2-undo').disabled = false; } };

  // 바꾼 날부터의 두 선
  function lines(b, trades) {
    const W = 340, H = 150, L = b.line, n = L.length, ys = [0, ...L.flatMap((d) => [d.now, d.old])], lo = Math.min(...ys), hi = Math.max(...ys), pad = Math.max((hi - lo) * 0.14, 0.001);
    const X = (i) => 6 + i / Math.max(1, n - 1) * (W - 60), Y = (y) => 20 + (hi + pad - y) / (hi - lo + 2 * pad) * (H - 42), path = (k) => L.map((d, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(d[k]).toFixed(1)}`).join('');
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'mini', role: 'img', 'aria-label': '비율을 바꾼 계좌와 안 바꿨을 때의 수익률' });
    s.append(svg('line', { x1: 0, x2: W - 50, y1: Y(0), y2: Y(0), class: 'mini-line base' }), svg('line', { x1: X(0), x2: X(0), y1: 14, y2: H - 20, class: 'al-mark' }), svg('text', { x: X(0) + 4, y: 11, class: 'mini-time' }, '비율 바꿈'),
      svg('path', { d: path('old'), class: 'al-line old' }), svg('path', { d: path('now'), class: 'al-line now' }));
    const byDay = new Map(L.map((d, i) => [d.day, i]));
    for (const [day, side] of new Map(trades.map((t) => [`${t.day}/${t.side}`, t.side]))) { const i = byDay.get(day.split('/')[0]); if (i !== undefined) s.append(svg('circle', { cx: X(i), cy: Y(L[i].now), r: 4, class: `al-dot ${side}` })); }
    const a = L.at(-1), ya = Y(a.now), yb = Math.abs(Y(a.old) - ya) < 12 ? ya + (a.old <= a.now ? 12 : -12) : Y(a.old);
    s.append(svg('text', { x: W - 50, y: ya + 4, class: 'mini-tag al-now' }, pct(a.now)), svg('text', { x: W - 50, y: yb + 4, class: 'mini-tag' }, pct(a.old)));
    for (const i of [0, n - 1]) s.append(svg('text', { x: i ? X(i) - 26 : 0, y: H - 4, class: 'mini-time' }, L[i].day.slice(5).replace('-', '.')));
    return s;
  }
  function result() {
    const b = v.base, out = $('ar-body'), after = (v.trades || []).filter((t) => b && t.at >= b.at), sells = after.filter((t) => Number.isFinite(t.pnl)), pnl = sells.reduce((a, t) => a + t.pnl, 0);
    if (!b) { out.replaceChildren(el('p', 'muted', '비율을 바꾸면 그날부터 ‘내가 바꾼 계좌’와 ‘안 바꿨다면’을 나란히 비교해 드려요. 지난 기록은 추정하지 않아요.')); return; }
    const a = b.line.at(-1), d = a.now - a.old, kids = [];
    if (b.line.length < 2) kids.push(el('p', 'da-why', `기록 모으는 중이에요. ${b.day.slice(5).replace('-', '.')}에 바꿨고, 다음 장중부터 하루에 한 점씩 쌓여요.`));
    else {
      kids.push(el('p', 'muted small', `${b.day.slice(5).replace('-', '.')}에 바꾼 뒤 · 거래일 ${b.days}일`), el('div', `al-big ${tone(a.now)}`, pct(a.now)));
      const say = el('p', 'al-say', `안 바꿨다면 ${pct(a.old)} · `); say.append(el('b', Math.abs(d) < 5e-5 ? '' : tone(d), Math.abs(d) < 5e-5 ? '거의 같아요' : `${Math.abs(d * 100).toFixed(2)}%p${b.total > 0 ? `(약 ${won(Math.abs(d) * b.total)})` : ''} ${d > 0 ? '더 벌었어요' : '덜 벌었어요'}`));
      const key = el('div', 'al-key'); for (const [c, t] of [['now', '내가 바꾼 계좌'], ['old', '안 바꿨다면'], ...(after.length ? [['buy', '직접 매수'], ['sell', '직접 매도']] : [])]) { const k = el('span'); k.append(el('i', c), t); key.append(k); }
      kids.push(say, lines(b, after), key);
    }
    const tb = el('table', 'da-vs-table'), hd = el('tr'); for (const h of ['나눠 보기', '비율', '수익', '최대 하락']) hd.append(el('th', '', h)); tb.append(hd);
    for (const k of KEYS) { const tr = el('tr'); tr.append(el('td', '', v.names[k]), el('td', '', `${p100(b.from[k])} → ${p100(b.to[k])}%`), el('td', tone(b.ret[k]), pct(b.ret[k])), el('td', tone(b.drawdown[k]), pct(b.drawdown[k]))); tb.append(tr); }
    kids.push(tb);
    if (sells.length) { const p = el('p', 'muted small', `직접 매매로 판 손익 ${sells.length}건 · `); p.append(el('b', tone(pnl), UI.swon(pnl))); kids.push(p); }
    kids.push(el('p', 'fine', '몫마다 실제로 번 비율에 각 비율을 곱해 비교해요. 장타를 맞추며 사고판 수수료는 빠져 있어요.'));
    if (v.hist.length) { const dt = el('details', 'fx-more'), ul = el('ul', 'al-hist'); dt.append(el('summary', '', '바꾼 기록')); for (const h of v.hist) { const li = el('li'); li.append(el('span', '', `${h.day.slice(5).replace('-', '.')} ${h.at.slice(11, 16)}`), el('span', '', `${text(h.from)} → ${text(h.to)}`)); ul.append(li); } dt.append(ul); kids.push(dt); }
    const wasOpen = out.querySelector('details')?.open; out.replaceChildren(...kids); if (wasOpen) out.querySelector('details').open = true;
  }
  function render() {
    if (!v) return;
    box.hidden = $('ar-card').hidden = false;
    if (!touched) to = { ...(v.pending || v.cur) };
    $('al2-tag').textContent = `지금 ${text(v.cur)}`;
    $('al2-pending').hidden = !v.pending; if (v.pending) $('al2-pending-text').textContent = `top5를 모두 팔면 ${text(v.pending)} 비율로 바뀌어요.`;
    preview(); result();
  }
  let nextAt = 0, loading = false;
  async function load() {
    if (loading || busy) return;
    loading = true; const my = gen;
    try { const r = await UI.call('/api/alloc'); if (my === gen) { v = r; render(); } $('al2-error').hidden = true; }
    catch (e) { if (e.status !== 404) { $('al2-error').hidden = false; } }
    finally { loading = false; nextAt = Date.now() + 15e3; }
  }
  setInterval(() => { if (!document.hidden && UI.now === 'ratio' && document.getElementById('daytrade').offsetParent && Date.now() >= nextAt && !document.querySelector('.ask[open]')) load(); }, 500);
  window.addEventListener('ai:view', () => { if (UI.now === 'ratio') { nextAt = 0; } });
})();
