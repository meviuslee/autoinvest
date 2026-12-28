// 홈 '계좌 구성' 카드: 장타 ETF · top5 · 직접 매매가 지금 각각 얼마인지. 장타 = 전체 − top5 − 직접.
(() => {
  'use strict';
  const box = document.getElementById('mix-card');
  if (!box) return;
  const { el, won, swon, dayWon, pct, tone, today } = UI, $ = (id) => document.getElementById(id);
  let equity = null, ex = null, long = null;   // long: 장타의 하루 손익(server/versus.js longDay)
  const todayRet = (v) => UI.dayRet(v?.today);
  const dayName = (d) => !d || d === today() ? '오늘' : d.slice(5).replace('-', '.');
  function render() {
    const top = ex && !ex.off && ex.start !== null ? ex : null, own = top?.direct;
    if (!(equity > 0) || !top || !Number.isFinite(top.value)) { box.hidden = true; return; }
    const direct = own?.value || 0, share = { top5: top.share, direct: own?.share || 0 };
    const rows = [
      ['core', 'holdings', '장타 · 미국 S&P500', '오래 보유', 1 - share.top5 - share.direct, equity - top.value - direct, long?.ret, long?.day, long?.won],
      ['top5', 'top5', '단타 · top5', '오전만', share.top5, top.value, todayRet(top), top.today?.day, dayWon(top.today)],
      ...(share.direct || direct >= 1 ? [['direct', 'direct', '직접 매매·현금', '내가 고른 종목', share.direct, direct, todayRet(own), own.today?.day, dayWon(own.today)]] : [])
    ];
    box.hidden = false;
    $('mix-tag').textContent = `목표 ${rows.map((r) => Math.round(r[4] * 100)).join(' · ')}`;
    $('mix-bar').replaceChildren(...rows.map(([k, , , , , v]) => { const i = el('i', 'mix-' + k); i.style.width = `${Math.max(0, v / equity * 100).toFixed(1)}%`; return i; }));
    $('mix-list').replaceChildren(...rows.map(([k, to, name, sub, goal, v, r, d, w]) => {
      const li = el('li', 'mix-go'); li.dataset.go = to; li.tabIndex = 0; li.setAttribute('role', 'button');
      const left = el('div', 'mix-name'); left.append(el('i', 'mix-dot mix-' + k), el('strong', '', name), el('small', '', sub));
      if (Number.isFinite(r)) left.lastChild.append(` · ${dayName(d)} `, el('b', tone(r), `${swon(w)} (${pct(r)})`));
      const right = el('div', 'mix-val'); right.append(el('strong', '', won(v)), el('small', '', `${Math.round(v / equity * 100)}% (목표 ${Math.round(goal * 100)}%)`));
      li.append(left, right); return li;
    }));
    $('core-tag').textContent = `계좌의 ${Math.round(rows[0][4] * 100)}% · ETF`;
    window.Sleeves = Object.fromEntries([...(own?.held || []).map((h) => [h.code, 'direct']), ...top.held.map((h) => [h.code, 'top5'])]);   // 종목 설명 시트(products.js)가 어느 몫인지 본다
  }
  const go = (k) => { if (k === 'holdings') document.querySelector('#nav [data-tab="holdings"]')?.click(); else UI.view(k, true); };   // 누르면 그 몫의 화면으로
  $('mix-list').addEventListener('click', (e) => { const li = e.target.closest('[data-go]'); if (li) go(li.dataset.go); });
  $('mix-list').addEventListener('keydown', (e) => { const li = e.target.closest('[data-go]'); if (li && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); go(li.dataset.go); } });
  window.addEventListener('ai:equity', (e) => { equity = e.detail; render(); });
  window.addEventListener('ai:versus', (e) => { long = e.detail?.long || null; render(); });
  window.addEventListener('ai:focus', (e) => { ex = e.detail.exec; render(); });
})();
