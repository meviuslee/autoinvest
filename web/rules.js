// 매매 탭 '비율·규칙'의 단타 규칙 카드: 종목 수·순위별 돈·한도·익절·손절을 정한다(/api/rules). 값은 비율 카드가 받아 온 것(ai:alloc)을 같이 쓴다.
(() => {
  'use strict';
  const box = document.getElementById('dr-card');
  if (!box) return;
  const { el, num } = UI, $ = (id) => document.getElementById(id);
  const F = [['n', '하루 종목 수', (x) => `${x}종목`, 'n'], ['cap', '한 종목 최대', (x) => `${Math.round(x * 100)}%`], ['tp1', '1위 익절', (x) => `+${+(x * 100).toFixed(1)}%`], ['tp', '나머지 익절', (x) => `+${+(x * 100).toFixed(1)}%`], ['sl', '손절', (x) => `−${+(Math.abs(x) * 100).toFixed(1)}%`]];
  let v = null, to = null, dirty = false, busy = false;
  const keys = ['shape', ...F.map((f) => f[0])], pick = (r) => Object.fromEntries(keys.map((k) => [k, r[k]])), same = (a, b) => keys.every((k) => a[k] === b[k]);
  const weights = () => { const w = v.rules.shapes[to.shape].slice(0, to.n), s = w.reduce((a, x) => a + x, 0); return w.map((x) => Math.min(to.cap, x / s)); };
  const need = (tp) => Math.round((Math.abs(to.sl) + v.rules.cost) / (tp + Math.abs(to.sl)) * 100);   // 비용까지 넣은 본전 승률
  const say = (r) => F.map(([k, , f]) => f(r[k])).join(' · ');

  function step(k, dir) {
    const [lo, hi, st] = v.rules.limits[k], sign = k === 'sl' ? -1 : 1, x = Math.round((to[k] + dir * sign * st) / st) * st;
    to = { ...to, [k]: Math.min(hi, Math.max(lo, +x.toFixed(4))) }; draw();
  }
  function build() {
    $('dr-shape').replaceChildren(...Object.entries(v.rules.names).map(([id, name]) => { const b = el('button', '', name); b.type = 'button'; b.dataset.shape = id; b.onclick = () => { to = { ...to, shape: id }; draw(); }; return b; }));
    $('dr-steps').replaceChildren(...F.map(([k, name]) => {
      const row = el('div', 'dr-step'), out = el('output'); out.id = `dr-v-${k}`; row.append(el('span', '', name));
      for (const [d, t] of [[-1, '−'], [1, '+']]) { const b = el('button', '', t); b.type = 'button'; b.dataset.k = k; b.dataset.d = d; b.setAttribute('aria-label', `${name} ${d > 0 ? '올리기' : '내리기'}`); b.onclick = () => step(k, d); if (d > 0) row.append(out); row.append(b); }
      return row;
    }));
  }
  function draw() {
    if (!v || !to) return;
    dirty = !same(to, pick(v.rules.cur));
    for (const b of $('dr-shape').children) b.setAttribute('aria-pressed', String(b.dataset.shape === to.shape));
    for (const [k, , f] of F) {
      $(`dr-v-${k}`).textContent = f(to[k]); const [lo, hi] = v.rules.limits[k];
      for (const b of $('dr-steps').querySelectorAll(`[data-k="${k}"]`)) { const up = +b.dataset.d > 0; b.disabled = busy || (k === 'sl' ? (up ? to.sl <= lo : to.sl >= hi) : up ? to[k] >= hi : to[k] <= lo); }
    }
    const money = v.value?.top5 > 0 ? v.value.top5 : v.total * v.cur.top5, ws = weights(), top = ws[0];
    $('dr-bars').replaceChildren(...ws.map((w, i) => { const li = el('li'), bar = el('i'); bar.style.width = `${w / top * 100}%`; const t = el('span', 'dr-bar'); t.append(bar); li.append(el('b', '', `${i + 1}위`), t, el('span', 'dr-won', money > 0 ? `${num(w * money / 1e4)}만원` : `${(w * 100).toFixed(0)}%`)); return li; }));
    const T = v.total, all = ws.reduce((a, x) => a + x, 0) * Math.abs(to.sl) * (money || 0), a = need(to.tp1), b = need(to.tp);
    $('dr-note').textContent = `10번 중 ${(a / 10).toFixed(1)}번${b !== a ? `(1위), ${(b / 10).toFixed(1)}번(나머지)` : ''} 넘게 이겨야 본전이에요(수수료·세금 포함).${all > 0 && T > 0 ? ` 모두 손절되면 약 ${num(all / 1e4)}만원, 계좌의 ${(all / T * 100).toFixed(1)}%\u2060가 줄어요.` : ''}`;
    $('dr-when').textContent = v.when === 'today' ? '지금 저장하면 오늘 09:10에 종목을 정할 때부터 써요.' : '지금 저장하면 다음 거래일 09:10부터 써요. 오늘 산 종목은 처음 규칙대로 팔아요.';
    $('dr-go').disabled = !dirty || busy; $('dr-go').textContent = dirty ? '이 규칙으로 바꾸기' : '지금 규칙이에요';
    $('dr-def').hidden = same(to, pick(v.rules.def));
    const h = v.rules.hist || [], d = $('dr-hist'); d.hidden = !h.length;
    if (h.length) d.lastElementChild.replaceChildren(...h.map((x) => { const li = el('li'); li.append(el('span', '', x.at.slice(5, 16).replace('-', '.').replace('T', ' ')), el('span', '', `${v.rules.names[x.to.shape]} · ${say(x.to)}`)); return li; }));
  }
  $('dr-def').onclick = () => { to = pick(v.rules.def); draw(); };
  $('dr-go').onclick = () => {
    const s = { ...to }, cur = v.rules.cur, rows = [['돈 나누기', `${v.rules.names[cur.shape]} → ${v.rules.names[s.shape]}`], ...F.map(([k, n, f]) => [n, `${f(cur[k])} → ${f(s[k])}`])].filter((r) => { const [a, b] = r[1].split(' → '); return a !== b; });
    UI.ask({ title: '단타 규칙을 바꿀까요?', action: '이 규칙으로 바꾸기', rows, note: `${$('dr-when').textContent} 규칙을 자주 바꾸면 어떤 규칙이 좋은지 알 수 없어요. 적어도 20거래일은 두고 보세요.`,
      run: async () => { busy = true; draw(); try { const r = await UI.call('/api/rules', s, 30e3); dirty = false; show(r); UI.toast('단타 규칙을 바꿨어요.'); } finally { busy = false; draw(); } } });
  };
  function show(x) { const first = !v; v = x; if (first) build(); if (!dirty || !to) to = pick(v.rules.cur); box.hidden = false; draw(); }
  window.addEventListener('ai:alloc', (e) => { if (e.detail?.rules && !busy) show(e.detail); });
})();
