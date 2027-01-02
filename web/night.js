// 단타 탭의 '밤 단타' 카드. 폰이 15시쯤 고르고 다음 거래일 시가로 채점한 가상 기록(/api/night, server/night.js)을 보여 준다.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id), box = $('nt-card');
  if (!box) return;
  const pct = (v, d = 2) => Number.isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(d)}%` : '—';
  const tone = (v) => v > 0 ? 'gain' : v < 0 ? 'loss' : '', won = (n) => n > 0 ? Math.round(n).toLocaleString('ko-KR') : '—', md = (d) => d ? `${+d.slice(5, 7)}월 ${+d.slice(8)}일` : '—';
  const el = (t, text, cls) => { const e = document.createElement(t); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
  const row = (...c) => { const tr = el('tr'); tr.append(...c.map((x) => Array.isArray(x) ? el('td', x[0], x[1]) : el('td', x))); return tr; };
  const TAG = { wait: '심사 중', more: '더 지켜보는 중', pass: '심사 통과', fail: '심사 탈락' };
  function render(v) {
    box.hidden = false;
    $('nt-tag').textContent = `가상 · ${TAG[v.judge]}`;
    $('nt-sum').replaceChildren(...[['심사', `${v.n}/${v.need}번`, ''], ['하룻밤 평균', pct(v.avg), tone(v.avg)], ['후보 평균보다', pct(v.over), tone(v.over)]].map(([k, x, c]) => { const d = el('div', undefined, 'fx-stat'); d.append(el('span', k), el('strong', x, c)); return d; }));
    $('nt-fee').textContent = `수수료와 세금은 하룻밤에 ${(v.cost * 100).toFixed(2)}%예요.${v.avg == null ? '' : ` 빼면 평균 ${pct(v.avg - v.cost)}예요.`}`;
    const o = v.open, body = $('nt-rows');
    $('nt-note').textContent = v.scanning ? `지금 종목을 하나씩 살펴보고 있어요${v.total ? `(${v.at}/${v.total})` : ''}. 5분쯤 걸려요.` : v.error ? v.error : o ? (o.sold ? `${md(o.day)}에 골라 ${md(o.sold)} 시가로 채점했어요.${o.final ? '' : ' 오후에 확정해요.'}` : `${md(o.day)} ${o.at.slice(11, 16)}에 골랐어요. 다음 거래일 시가로 채점해요.`) : '장이 열리는 날 오후 3시 5분부터 골라요.';
    $('nt-table').hidden = !o; body.replaceChildren(...(o?.picks || []).map((p) => { return row(p.name, won(p.buy), p.r == null ? '—' : won(p.buy * (1 + p.r)), [pct(p.r), tone(p.r)]); }));
    $('nt-past').hidden = !v.days.length; $('nt-days').replaceChildren(...v.days.map((d) => row(md(d.day), [pct(d.r), tone(d.r)], pct(d.base), [pct(d.base == null ? null : d.r - d.base), tone(d.r - (d.base ?? d.r))])));
  }
  async function load() {
    if (document.hidden) return;
    try { const r = await fetch('/api/night', { cache: 'no-store', headers: { Accept: 'application/json' } }); if (r.ok) render(await r.json()); else box.hidden = true; } catch { /* 다음 차례에 */ }
  }
  load(); setInterval(load, 60e3); document.addEventListener('visibilitychange', load);
})();
