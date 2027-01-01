// 홈의 '장타 후보 비교' 카드. 폰이 매일 장 마감 뒤 다시 계산한 결과(/api/core-lab)를 보여 준다. 실제 주문과는 관계없다.
(() => {
  'use strict';
  const box = document.getElementById('cl-card');
  if (!box) return;
  const pct = (v) => Number.isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(1)}%` : '—';
  const md = (d) => d ? `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6)}` : '—';
  const tone = (v) => v > 0 ? 'gain' : v < 0 ? 'loss' : '';
  async function load() {
    if (document.hidden) return;
    try {
      const r = await fetch('/api/core-lab', { cache: 'no-store', headers: { Accept: 'application/json' } });
      if (!r.ok) { box.hidden = true; return; }
      render(await r.json());
    } catch { /* 다음 차례에 */ }
  }
  function cell(text, cls) { const td = document.createElement('td'); td.textContent = text; if (cls) td.className = cls; return td; }
  function render(v) {
    if (!v.books?.length) { box.hidden = false; document.getElementById('cl-note').textContent = v.error ? `준비 중: ${v.error}` : '장 마감 뒤 처음 계산해요.'; document.getElementById('cl-rows').replaceChildren(); return; }
    box.hidden = false;
    document.getElementById('cl-note').textContent = `${md(v.day)} 마감 기준이에요. 과거는 상장일이 달라 시작한 날이 서로 달라요. 실시간은 모두 ${md(v.start)}부터예요. 비용과 판 것의 세금을 뺐어요.`;
    const body = document.getElementById('cl-rows');
    body.replaceChildren(...v.books.map((b) => {
      const tr = document.createElement('tr');
      const name = cell(b.name), tag = document.createElement('small');
      tag.className = `cl-tag${b.use ? ' on' : ''}`; tag.textContent = `${b.use ? '운용 중' : '지켜보는 중'} · ${md(b.back.since)}부터`; name.append(tag);
      tr.append(name, cell(pct(b.fwd.ret), tone(b.fwd.ret)), cell(pct(b.back.cagr), tone(b.back.cagr)), cell(pct(b.back.y1), tone(b.back.y1)), cell(pct(b.back.mdd), 'loss'),
        cell(b.back.sharpe.toFixed(2)));
      return tr;
    }));
  }
  load();
  setInterval(load, 300e3);
  document.addEventListener('visibilitychange', load);
})();
