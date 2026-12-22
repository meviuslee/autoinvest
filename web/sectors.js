// 홈의 '산업 흐름' 카드(/api/sectors). 매일 장 마감 뒤 갱신. 매매에는 쓰지 않는 정보·경고용.
(() => {
  'use strict';
  const box = document.getElementById('sx-card');
  if (!box) return;
  let data = null, tab = 'kr';
  const pct = (v) => Number.isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(1)}%` : '—';
  const tone = (v) => v > 0 ? 'gain' : v < 0 ? 'loss' : '';
  const TAG = { '강세': 'up', '약세': 'down', '급락': 'down', '200일선 아래': '' };
  async function load() {
    if (document.hidden) return;
    try {
      const r = await fetch('/api/sectors', { cache: 'no-store', headers: { Accept: 'application/json' } });
      if (!r.ok) { box.hidden = true; return; }
      data = await r.json(); render();
    } catch { /* 다음 차례에 */ }
  }
  function cell(text, cls) { const td = document.createElement('td'); td.textContent = text; if (cls) td.className = cls; return td; }
  function render() {
    box.hidden = false;
    const g = data?.[tab], note = document.getElementById('sx-note');
    if (!g) { note.textContent = data?.error ? `준비 중: ${data.error}` : '장 마감 뒤 처음 계산해요.'; document.getElementById('sx-rows').replaceChildren(); return; }
    note.textContent = `${(data.updatedAt || '').slice(5, 16).replace('T', ' ')} 갱신 · 시장(${tab === 'kr' ? 'KODEX 200' : 'S&P500'}) 3개월 ${pct(g.bench?.m3)} · 시장 대비 = 3개월 수익률 차이. 산업 갈아타기는 백테스트에서 실패해 매매엔 안 쓰고, 급락하면 알려만 줘요.`;
    document.getElementById('sx-rows').replaceChildren(...g.rows.map((r) => {
      const tr = document.createElement('tr'), tags = document.createElement('td');
      for (const t of r.tags) { const s = document.createElement('span'); s.className = 'sx-tag ' + (TAG[t] || ''); s.textContent = t === '200일선 아래' ? '추세↓' : t; tags.append(s); }
      tr.append(cell(r.name), cell(pct(r.m1), tone(r.m1)), cell(pct(r.m3), tone(r.m3)), cell(pct(r.rel3m), tone(r.rel3m)), tags);
      return tr;
    }));
    for (const b of box.querySelectorAll('[data-sx]')) b.setAttribute('aria-pressed', String(b.dataset.sx === tab));
  }
  box.addEventListener('click', (e) => { const b = e.target.closest('[data-sx]'); if (b) { tab = b.dataset.sx; if (data) render(); } });
  load();
  setInterval(load, 300e3);
  document.addEventListener('visibilitychange', load);
})();
