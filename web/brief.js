// 홈의 '모닝 브리프' 카드(/api/sectors 의 brief). 평일 07:30 GitHub에서 Claude가 간밤 미국장 → 오늘 국내장을 정리한 것.
// 숫자(표)는 프로그램이 직접 받은 값, 글은 Claude. 정보용 — 업종 유불리는 몇 주 채점한 뒤에만 매매에 쓸지 정한다.
(() => {
  'use strict';
  const box = document.getElementById('mb-card');
  if (!box) return;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const sign = (v, unit = '%') => Number.isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}${unit}` : '—';
  const tone = (v) => v > 0 ? 'gain' : v < 0 ? 'loss' : '';
  let open = false, score = null;
  async function load() {
    if (document.hidden) return;
    try {
      const r = await fetch('/api/sectors', { cache: 'no-store', headers: { Accept: 'application/json' } });
      if (!r.ok) return;
      const j = await r.json(); score = j.briefScore; render(j.brief);
    } catch { /* 다음 차례에 */ }
  }
  function link(u) { const a = el('a', '', (() => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } })()); a.href = u; a.target = '_blank'; a.rel = 'noopener'; return a; }
  function table(rows) {
    const t = el('table', 'cl-table'), tb = el('tbody');
    for (const [name, a, b] of rows) { const tr = el('tr'); tr.append(el('td', '', name), el('td', '', a), el('td', tone(parseFloat(String(b).replace('−', '-'))), b)); tb.append(tr); }
    t.append(tb); const w = el('div', 'cl-wrap'); w.append(t); return w;
  }
  function render(b) {
    const body = document.getElementById('mb-body'), note = document.getElementById('mb-note');
    if (!b) { box.hidden = false; note.textContent = '평일 아침 7시 30분쯤 와요.'; body.replaceChildren(); return; }
    box.hidden = false;
    const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
    note.textContent = `${b.day}${b.day === today ? '' : ' (지난 브리프)'} · 기사 ${b.articles}건 · 숫자는 직접 받은 값, 글은 AI · 정보용`;
    const sc = score;
    const scoreLine = el('p', 'fine', sc?.days ? `업종 판단 채점: ${sc.days}일 · 적중 ${sc.hits}/${sc.calls} (${Math.round(sc.hitRate * 100)}%)${sc.avgSpread != null ? ` · 유리−불리 하루 평균 ${(sc.avgSpread * 100).toFixed(2)}%p` : ''} — 50%를 꾸준히 넘어야 의미 있어요.` : '업종 판단 채점: 장 마감 뒤 처음 매겨요.');
    const m = b.market || {};
    const head = el('p', 'mb-head', b.headline);
    const sum = el('p', '', b.summary);
    const bias = Object.entries(b.koreaBias || {});
    const chips = el('p', 'mb-chips');
    for (const [n, v] of bias.filter(([, v]) => v).sort((x, y) => y[1] - x[1])) { const s = el('span', 'sx-tag ' + (v > 0 ? 'up' : 'down'), `${n} ${v > 0 ? '유리' : '불리'}`); chips.append(s); }
    const more = el('div'); more.hidden = !open;
    const idx = (m.index || []).map((x) => [x.name, x.close?.toLocaleString('ko-KR'), sign(x.chgPct)]);
    const mac = (m.macro || []).map((x) => [x.name, String(x.level), x.chgBp != null ? sign(x.chgBp, 'bp') : sign(x.chgPct)]);
    const kr = Object.entries(m.korea || {}).map(([k, x]) => [k, x.close?.toLocaleString('ko-KR'), sign(x.chgPct)]);
    const flows = Object.entries(m.korea || {}).map(([k, x]) => el('p', 'fine', `${k} 수급(${x.flowDate}, 억원): ` + Object.entries(x.flowKrw100m || {}).map(([w, v]) => `${w} ${sign(v, '')}`).join(' · ')));
    const etf = (m.etf || []).slice(0, 8).map((x) => [`${x.name} ${x.sym}`, `거래대금 ${x.valueRatio20d ?? '—'}배`, sign(x.chgPct)]);
    const sect = el('ul', 'sx-policy');
    for (const s of b.usSectors || []) { const li = el('li'); li.append(el('b', '', `${s.sym} ${s.view}`), ` — ${s.why}${s.korea?.length ? ' → ' + s.korea.join(', ') : ''}`); sect.append(li); }
    const list = (title, arr) => { const w = el('div'); if (!arr?.length) return w; w.append(el('p', 'muted small', title)); const ul = el('ul', 'sx-policy'); for (const x of arr) ul.append(el('li', '', x)); w.append(ul); return w; };
    const src = el('p', 'fine'); (b.sources || []).forEach((u, i) => { if (i) src.append(' · '); src.append(link(u)); });
    more.append(el('p', 'muted small', '미국장'), el('p', '', b.us), table(idx), el('p', 'muted small', '미국 섹터(등락·거래대금 20일 평균 대비)'), table(etf), sect,
      el('p', 'muted small', '금리·환율·원자재'), el('p', '', b.macro), table(mac), el('p', 'muted small', '국내장'), el('p', '', b.korea), table(kr), ...flows,
      list('오늘 지켜볼 것', b.watch), list('조심할 것', b.risks), src);
    const btn = el('button', 'secondary', open ? '접기' : '자세히');
    btn.type = 'button';
    btn.addEventListener('click', () => { open = !open; more.hidden = !open; btn.textContent = open ? '접기' : '자세히'; });
    body.replaceChildren(head, sum, chips, scoreLine, btn, more);
  }
  load();
  setInterval(load, 300e3);
  document.addEventListener('visibilitychange', load);
})();
