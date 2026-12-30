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
      window.Brief = j.brief || null; window.dispatchEvent(new Event('ai:brief'));   // top5 카드가 장 전 후보를 미리 보여 준다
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
    if (!b) { box.hidden = false; document.getElementById('mb-day').textContent = ''; window.PickWhy = {}; note.textContent = '평일 아침 7시 전후에 와요.'; body.replaceChildren(); return; }
    box.hidden = false;
    const today = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
    document.getElementById('mb-day').textContent = `${b.day.slice(5).replace('-', '.')}${b.day === today ? ' 오늘' : ' 지난 브리프'}`;
    const us = b.market?.usSession, hm = (t) => new Date(Date.parse(t) + 9 * 3600e3).toISOString().slice(11, 16);
    note.textContent = `${us ? `미국장 ${us.date.slice(5).replace('-', '.')} 마감 기준 · ` : ''}기사 ${b.articles}건${b.bodies ? `(본문까지 ${b.bodies}건)` : ''}${b.stockItems ? `과 종목 소식 ${b.stockItems}건` : ''}${b.filings ? `, 미국 공시 ${b.filings}건${b.filingsRead < b.filings ? `(원문은 ${b.filingsRead}건)` : ''}` : ''}을 AI가 정리했어요. 숫자는 시세 자료에서 직접 받았어요.`;
    window.PickWhy = { ...(b.pickWhy || {}), day: b.day.slice(5).replace('-', '.') };   // 종목 설명 시트에서 '고른 이유'로 보여 준다
    const sc = score;
    const scoreLine = el('p', 'fine', sc?.days ? `지금까지 업종 예측 ${sc.calls}번 중 ${sc.hits}번 맞았어요(${Math.round(sc.hitRate * 100)}%, ${sc.days}일). 꾸준히 50%를 넘어야 믿을 만해요.` : '업종 예측 성적은 장이 끝나면 매겨요.');
    const m = b.market || {};
    const head = el('p', 'mb-head', b.headline);
    const sum = el('p', 'mb-sum' + (open ? '' : ' clamp'), b.summary);
    const picks = el('div', 'mb-picks');
    if (b.picks?.length) {
      picks.append(el('h3', '', `${b.day === today ? '오늘의' : '지난'} 후보 ${b.picks.length}종목`), el('p', 'fine', '단타에 쓰여요. 정해 둔 시간(기본 09:01~09:30)에 위에서부터 돈을 많이 두고, 오르는 종목만 사요. 종목을 누르면 호재와 수급을 볼 수 있어요.'));
      const ol = el('ol');
      for (const c of b.picks) { const li = el('li', 'tappable'); li.dataset.code = c; li.dataset.name = b.pickNames?.[c] || ''; li.append(el('strong', '', b.pickNames?.[c] || c), el('span', '', b.pickWhy?.[c] || '')); const g = b.pickInfo?.[c]?.good?.[0]; if (g) li.append(el('small', 'mb-good', `호재 · ${g.title}`)); ol.append(li); }
      picks.append(ol);
    }
    if (b.rev > 1 && b.first) {   // 08:30 재확인
      const gone = b.first.picks.filter((c) => !b.picks.includes(c)).length;
      picks.prepend(el('p', 'mb-recheck', `${hm(b.generatedAt)} 재확인 · ${b.changeNote || (b.changed?.length ? `${b.changed.length}종목을 새로 넣었어요.` : gone ? `${gone}종목을 뺐어요.` : '추천은 새벽 그대로예요.')}${b.preMarket === 0 ? ' 장전 가격은 받지 못했어요.' : b.preMarket ? ` 장전 가격 ${b.preMarket}종목도 봤어요.` : ''}`));
    }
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
    const btn = el('button', 'secondary full', open ? '접기' : '전체 글과 시장 숫자 보기');
    btn.type = 'button';
    btn.addEventListener('click', () => { open = !open; more.hidden = !open; sum.classList.toggle('clamp', !open); btn.textContent = open ? '접기' : '전체 글과 시장 숫자 보기'; });
    body.replaceChildren(head, sum, chips, picks, scoreLine, btn, more);
  }
  load();
  setInterval(load, 300e3);
  document.addEventListener('visibilitychange', load);
})();
