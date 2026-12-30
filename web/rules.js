// 매매 탭 '비율·규칙'의 단타 규칙 카드: 고르는 방법·사고파는 시간·종목 수·순위별 돈·한도·익절·손절을 정한다(/api/rules). 값은 비율 카드가 받아 온 것(ai:alloc)을 같이 쓴다.
(() => {
  'use strict';
  const box = document.getElementById('dr-card');
  if (!box) return;
  const { el, num } = UI, $ = (id) => document.getElementById(id);
  const F = [['n', '하루 종목 수', (x) => `${x}종목`, 'n'], ['cap', '한 종목 최대', (x) => `${Math.round(x * 100)}%`], ['tp1', '1위 익절', (x) => `+${+(x * 100).toFixed(1)}%`], ['tp', '나머지 익절', (x) => `+${+(x * 100).toFixed(1)}%`], ['sl', '손절', (x) => `−${+(Math.abs(x) * 100).toFixed(1)}%`]];
  const { hm } = UI;
  const W = [['from', '사기 시작'], ['to', '이때까지만 사기'], ['exit', '남은 것 모두 팔기']];
  // 고르는 방법 설명. 실적 숫자는 2026-10-06~12-30 시험값(docs/TOP5-LOG.md)
  const SRC = { brief: '모닝 브리프가 고른 순위대로 봐요.', mix: '어제 장 마감 뒤부터 아침까지 실적을 낸 회사를 먼저 보고, 남는 자리는 브리프 순위로 채워요.', earn: '어제 장 마감 뒤부터 아침까지 실적을 낸 회사만 봐요. 없는 날은 쉬어요. 실적은 1·4·7·10월 말부터 몇 주에 몰려요.' };
  const TRIED = ' 지난 60거래일 시험에서는 71번 중 48%가 이익이었고, 수수료·세금을 빼면 한 번에 평균 −0.37%였어요.';
  let v = null, to = null, dirty = false, busy = false;
  const keys = ['shape', 'src', ...W.map((t) => t[0]), ...F.map((f) => f[0])], pick = (r) => Object.fromEntries(keys.map((k) => [k, r[k]])), same = (a, b) => keys.every((k) => a[k] === b[k]);
  const weights = () => { const w = v.rules.shapes[to.shape].slice(0, to.n), s = w.reduce((a, x) => a + x, 0); return w.map((x) => Math.min(to.cap, x / s)); };
  const need = (tp) => Math.round((Math.abs(to.sl) + v.rules.cost) / (tp + Math.abs(to.sl)) * 100);   // 비용까지 넣은 본전 승률
  const when = (r) => `${hm(r.from ?? 541)}~${hm(r.to ?? 570)} 사고 ${hm(r.exit ?? 660)}에 정리`;
  const say = (r) => [v.rules.sources[r.src ?? 'brief'], when(r), ...F.map(([k, , f]) => f(r[k]))].join(' · ');
  const seg = (id, names, k) => $(id).replaceChildren(...Object.entries(names).map(([x, name]) => { const b = el('button', '', name); b.type = 'button'; b.dataset.v = x; b.onclick = () => { to = { ...to, [k]: x }; draw(); }; return b; }));
  // 시간은 정해진 값 사이를 오간다. 겹치면 나머지 시간을 같이 민다(사기 시작 < 마감, 정리는 30분 넘게 뒤)
  function move(k, dir) {
    const L = v.rules.times, x = L[k][L[k].indexOf(to[k]) + dir], n = { ...to, [k]: x }; if (x == null) return to;
    if (k === 'exit') { if (n.to > x - 30) n.to = L.to.filter((t) => t <= x - 30).at(-1); if (n.from >= n.to) n.from = L.from.filter((t) => t < n.to).at(-1); }
    else { if (n.from >= n.to) { if (k === 'from') n.to = L.to.find((t) => t > n.from); else n.from = L.from.filter((t) => t < n.to).at(-1); } if (n.exit < n.to + 30) n.exit = L.exit.find((t) => t >= n.to + 30); }
    return [n.from, n.to, n.exit].every(Number.isFinite) ? n : to;
  }

  function step(k, dir) {
    const [lo, hi, st] = v.rules.limits[k], sign = k === 'sl' ? -1 : 1, x = Math.round((to[k] + dir * sign * st) / st) * st;
    to = { ...to, [k]: Math.min(hi, Math.max(lo, +x.toFixed(4))) }; draw();
  }
  function build() {
    seg('dr-shape', v.rules.names, 'shape'); seg('dr-src', v.rules.sources, 'src');
    const rows = (list, go) => list.map(([k, name]) => {
      const row = el('div', 'dr-step'), out = el('output'); out.id = `dr-v-${k}`; row.append(el('span', '', name));
      for (const [d, t] of [[-1, '−'], [1, '+']]) { const b = el('button', '', t); b.type = 'button'; b.dataset.k = k; b.dataset.d = d; b.setAttribute('aria-label', `${name} ${d > 0 ? '올리기' : '내리기'}`); b.onclick = () => go(k, d); if (d > 0) row.append(out); row.append(b); }
      return row;
    });
    $('dr-steps').replaceChildren(...rows(F, step)); $('dr-times').replaceChildren(...rows(W, (k, d) => { to = move(k, d); draw(); }));
  }
  function draw() {
    if (!v || !to) return;
    dirty = !same(to, pick(v.rules.cur));
    for (const [id, k] of [['dr-shape', 'shape'], ['dr-src', 'src']]) for (const b of $(id).children) b.setAttribute('aria-pressed', String(b.dataset.v === to[k]));
    $('dr-src-note').textContent = SRC[to.src] + (to.src === 'brief' ? '' : TRIED);
    for (const [k] of W) { $(`dr-v-${k}`).textContent = hm(to[k]); for (const b of $('dr-times').querySelectorAll(`[data-k="${k}"]`)) b.disabled = busy || move(k, +b.dataset.d) === to; }
    for (const [k, , f] of F) {
      $(`dr-v-${k}`).textContent = f(to[k]); const [lo, hi] = v.rules.limits[k];
      for (const b of $('dr-steps').querySelectorAll(`[data-k="${k}"]`)) { const up = +b.dataset.d > 0; b.disabled = busy || (k === 'sl' ? (up ? to.sl <= lo : to.sl >= hi) : up ? to[k] >= hi : to[k] <= lo); }
    }
    const money = v.value?.top5 > 0 ? v.value.top5 : v.total * v.cur.top5, ws = weights(), top = ws[0];
    $('dr-bars').replaceChildren(...ws.map((w, i) => { const li = el('li'), bar = el('i'); bar.style.width = `${w / top * 100}%`; const t = el('span', 'dr-bar'); t.append(bar); li.append(el('b', '', `${i + 1}위`), t, el('span', 'dr-won', money > 0 ? `${num(w * money / 1e4)}만원` : `${(w * 100).toFixed(0)}%`)); return li; }));
    const T = v.total, all = ws.reduce((a, x) => a + x, 0) * Math.abs(to.sl) * (money || 0), a = need(to.tp1), b = need(to.tp);
    $('dr-note').textContent = `10번 중 ${(a / 10).toFixed(1)}번${b !== a ? `(1위), ${(b / 10).toFixed(1)}번(나머지)` : ''} 넘게 이겨야 본전이에요(수수료·세금 포함).${all > 0 && T > 0 ? ` 모두 손절되면 약 ${num(all / 1e4)}만원, 계좌의 ${(all / T * 100).toFixed(1)}%\u2060가 줄어요.` : ''}`;
    $('dr-when').textContent = v.when === 'today' ? '지금 저장하면 오늘 종목을 정할 때부터 써요.' : '지금 저장하면 다음 거래일부터 써요. 오늘 산 종목은 처음 규칙대로 팔아요.';
    const L = v.late; $('dr-late').hidden = !L;
    if (L) $('dr-late').textContent = `${+L.day.slice(5, 7)}월 ${+L.day.slice(8)}일은 장이 ${L.open}에 열려요. 이날만 시간을 저절로 늦춰 ${L.from}~${L.to}에 사고 ${L.exit}에 정리해요. 여기 시간은 바꾸지 않아도 돼요.`;
    $('dr-go').disabled = !dirty || busy; $('dr-go').textContent = dirty ? '이 규칙으로 바꾸기' : '지금 규칙이에요';
    $('dr-def').hidden = same(to, pick(v.rules.def));
    const h = v.rules.hist || [], d = $('dr-hist'); d.hidden = !h.length;
    if (h.length) d.lastElementChild.replaceChildren(...h.map((x) => { const li = el('li'); li.append(el('span', '', x.at.slice(5, 16).replace('-', '.').replace('T', ' ')), el('span', '', `${v.rules.names[x.to.shape]} · ${say(x.to)}`)); return li; }));
  }
  $('dr-def').onclick = () => { to = pick(v.rules.def); draw(); };
  $('dr-go').onclick = () => {
    const s = { ...to }, cur = v.rules.cur, rows = [['고르는 방법', `${v.rules.sources[cur.src]} → ${v.rules.sources[s.src]}`], ...W.map(([k, n]) => [n, `${hm(cur[k])} → ${hm(s[k])}`]), ['돈 나누기', `${v.rules.names[cur.shape]} → ${v.rules.names[s.shape]}`], ...F.map(([k, n, f]) => [n, `${f(cur[k])} → ${f(s[k])}`])].filter((r) => { const [a, b] = r[1].split(' → '); return a !== b; });
    UI.ask({ title: '단타 규칙을 바꿀까요?', action: '이 규칙으로 바꾸기', rows, note: `${$('dr-when').textContent} 규칙을 자주 바꾸면 어떤 규칙이 좋은지 알 수 없어요. 적어도 20거래일은 두고 보세요.`,
      run: async () => { busy = true; draw(); try { const r = await UI.call('/api/rules', s, 30e3); dirty = false; show(r); UI.toast('단타 규칙을 바꿨어요.'); } finally { busy = false; draw(); } } });
  };
  function show(x) { const first = !v; v = x; if (first) build(); if (!dirty || !to) to = pick(v.rules.cur); box.hidden = false; draw(); }
  window.addEventListener('ai:alloc', (e) => { if (e.detail?.rules && !busy) show(e.detail); });
})();
