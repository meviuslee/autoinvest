// 단타 탭 '단일종목 top5 모의계좌' 카드: 그날 오를 만한 종목 5개(업종 무관)를 장 초반에 사고파는 실험(/api/focus).
(() => {
  'use strict';
  const box = document.getElementById('fx-card');
  if (!box) return;
  const $ = (id) => document.getElementById(id);
  const won = (v) => Number.isFinite(v) ? `${Math.round(v).toLocaleString('ko-KR')}원` : '—';
  const pct = (v) => Number.isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(2)}%` : '—';
  const tone = (v) => (v > 0 ? 'gain' : v < 0 ? 'loss' : '');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const hm = (t) => t ? `${t.slice(0, 2)}:${t.slice(2)}` : '';
  const facts = (rows) => rows.map(([dt, dd, c]) => { const d = el('div'); d.append(el('dt', '', dt), el('dd', c || '', dd)); return d; });

  function stock(code, p, names, held, late, from, alt) {
    const li = el('li', 'tappable'); li.dataset.code = code; li.dataset.name = names[code] || '';
    li.tabIndex = 0; li.setAttribute('role', 'button');
    const st = !p ? [late ? '안 삼 · 오르지 않음' : '대기', 'muted'] : !p.exit ? [`보유 · ${hm(p.t)} 매수`, 'gain'] : [`${p.why} · ${hm(p.exitT)}`, tone(p.r)];
    const left = el('span', 'fx-name', names[code] || code);
    if (from) left.append(el('small', 'muted fx-from', ` ${from}`));
    const mid = el('span', 'fx-state ' + st[1], st[0]);
    const r = p ? (p.exit ? p.r : (p.last ?? p.entry) / p.entry - 1) : null;
    li.append(left, mid, el('span', 'fx-r ' + tone(r), p ? pct(r) : (held ? '' : '—')));
    if (!p && alt?.plain) {   // 못 산 종목: 가상으로 샀다면(주문 없음)
      const vr = (v) => (v ? (v.exit ? v.r : (v.last ?? v.entry) / v.entry - 1) : null);
      li.append(el('small', 'muted fx-alt', `가상: 그냥 샀다면 ${pct(vr(alt.plain))} · 반등 진입 ${alt.rb ? pct(vr(alt.rb)) : '신호 없음'}`));
    }
    return li;
  }

  function render(v) {
    const b = v.book, x = v.exec;
    if (!b) { box.hidden = true; return; }
    box.hidden = false;
    const why = $('fx-why'), text = b.note || x?.why;
    why.hidden = !text; why.textContent = text ? `지금 상태 · ${text}` : '';
    const days = (x && !x.off ? x.days || [] : []).concat(x?.today ? [x.today] : []);
    const rets = days.map((d) => (d.start > 0 ? (d.end - (d.in || 0)) / d.start - 1 : null)).filter(Number.isFinite);
    const cum = rets.reduce((a, r) => a * (1 + r), 1) - 1, today = x?.today ? rets.at(-1) : null;
    $('fx-sum').replaceChildren(...facts([['top5 몫', x && !x.off && x.start ? won(x.value) : '—'], ['누적(기록 전체)', rets.length ? pct(cum) : '—', tone(cum)], ['오늘', pct(today), tone(today)],
      ['오늘 고른 근거', b.sector || '09:10에 정해요']]));
    const k = new Date(Date.now() + 9 * 3600e3), late = b.day < k.toISOString().slice(0, 10) || k.getUTCHours() * 60 + k.getUTCMinutes() > 9 * 60 + 30;   // 09:30이 지나면 못 산 종목
    const list = el('ul', 'da-list fx-list');
    for (const code of b.codes || []) list.append(stock(code, b.pos?.[code], b.names || {}, false, late, b.from?.[code], b.alt?.[code]));
    $('fx-today').replaceChildren(b.codes?.length ? list : el('p', 'muted small', '09:10에 오늘 5종목(브리프 추천 + 장 초반 강세)이 여기 나와요.'));
    const past = (b.days || []).slice(-10).reverse();
    const tb = el('table', 'da-vs-table'), head = el('tr');
    for (const h of ['날짜', '근거', '매수', '평균']) head.append(el('th', '', h));
    tb.append(head);
    for (const d of past) {
      const rs = d.trades.filter((t) => Number.isFinite(t.r)).map((t) => t.r), avg = rs.length ? rs.reduce((a, r) => a + r, 0) / rs.length : null;
      const tr = el('tr'); tr.append(el('td', '', d.day.slice(5).replace('-', '.')), el('td', '', d.sector), el('td', '', `${d.trades.length}개`), el('td', tone(avg), pct(avg))); tb.append(tr);
    }
    $('fx-past').replaceChildren(past.length ? tb : el('p', 'muted small', '아직 지난 기록이 없어요.'));
  }

  async function load() {
    if (document.hidden) return;
    const err = $('fx-error');
    try {
      const r = await fetch('/api/focus', { cache: 'no-store', headers: { Accept: 'application/json' } });
      if (r.status === 404) { box.hidden = true; return; }   // 이 기능이 없는 서버(PC)
      if (!r.ok) throw new Error(r.status);
      render(await r.json()); err.hidden = true;
    } catch {
      box.hidden = false; err.hidden = false;
      err.textContent = 'top5 기록을 불러오지 못했어요. 잠시 뒤 다시 시도해요.';
    }
  }
  load();
  setInterval(load, 30e3);
  document.addEventListener('visibilitychange', load);
})();
