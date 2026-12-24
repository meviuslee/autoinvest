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

  const kst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  const dayName = (d) => !d || d === kst() ? '오늘' : d.slice(5).replace('-', '.');   // 쉬는 날에는 마지막 거래일 날짜로 부른다

  function stock(code, p, names, held, late, from, alt) {
    const li = el('li', 'tappable'); li.dataset.code = code; li.dataset.name = names[code] || '';
    li.tabIndex = 0; li.setAttribute('role', 'button');
    const st = !p ? [late ? (alt?.plain ? '안 삼 · 상승 신호 없음' : '안 삼 · 시세 없음(휴장일 등)') : '09:30까지 상승 신호 기다리는 중', 'muted'] : !p.exit ? [`${hm(p.t)} 매수 · 보유 중`, 'muted'] : [`${hm(p.t)} 매수 → ${hm(p.exitT)} ${p.why}`, tone(p.r)];
    const r = p ? (p.exit ? p.r : (p.last ?? p.entry) / p.entry - 1) : null;
    li.append(el('span', 'fx-name', names[code] || code), el('span', 'fx-r ' + tone(r), p ? pct(r) : (held ? '' : '—')),
      el('span', 'fx-from', from === '브리프' ? '브리프 추천' : from || ''), el('span', 'fx-state ' + st[1], st[0]));
    if (!p && alt?.plain) {   // 못 산 종목: 가상으로 샀다면(주문 없음)
      const vr = (v) => (v ? (v.exit ? v.r : (v.last ?? v.entry) / v.entry - 1) : null), a = vr(alt.plain), b = alt.rb ? vr(alt.rb) : null;
      const line = el('span', 'fx-alt', '가상 · 그냥 샀다면 ');
      line.append(el('b', tone(a), pct(a)), ' · 반등 때 샀다면 ', alt.rb ? el('b', tone(b), pct(b)) : '신호 없음');
      li.append(line);
    }
    return li;
  }

  function waiting() {
    const p = el('div', 'fx-wait dv-empty'), d = el('span', 'dv-box');
    if (window.Devil) d.innerHTML = Devil.svg('sleep', '기다리는 마왕');
    p.append(d, el('span', '', '오늘 5종목은 장이 열린 날 09:10에 골라서 여기에 보여 드려요.'));
    return p;
  }

  function render(v) {
    const b = v.book, x = v.exec;
    if (!b) { box.hidden = true; return; }
    box.hidden = false;
    const why = $('fx-why'), text = b.note || x?.why;
    why.hidden = !text; why.textContent = text || '';
    const on = x && !x.off, days = on ? [...(x.days || [])] : [];
    if (on && x.today && !days.some((d) => d.day === x.today.day)) days.push(x.today);
    const ret = (d) => (d?.start > 0 && Number.isFinite(d.end) ? (d.end - (d.in || 0)) / d.start - 1 : null);
    const rets = days.map(ret).filter(Number.isFinite);
    const cum = rets.reduce((a, r) => a * (1 + r), 1) - 1, today = on ? ret(x.today) : null;
    const stat = (k, v, c) => { const d = el('div', 'fx-stat'); d.append(el('span', '', k), el('strong', c || '', v)); return d; };
    $('fx-sum').replaceChildren(stat('평가금액', x && !x.off && x.start ? won(x.value) : '—'), stat(dayName(on && x.today?.day), pct(today), tone(today)), stat('누적', rets.length ? pct(cum) : '—', tone(cum)));
    if (window.Devil) $('fx-face').innerHTML = Devil.svg(!Number.isFinite(today) ? 'sleep' : today > 0.002 ? 'happy' : today < -0.002 ? 'cry' : 'calm', 'top5 오늘 기분');
    const basis = $('fx-basis');
    basis.textContent = b.sector ? `${dayName(b.day)} 고른 방식 · ${b.sector.replace(/브리프 (\d+)/, '브리프 추천 $1').replace(/장 초반 강세 (\d+)/, '장 초반 강세 $1')}종목`.replace(/(\d+) · /, '$1종목 · ') : '';
    basis.hidden = !b.sector;
    const k = new Date(Date.now() + 9 * 3600e3), late = b.day < k.toISOString().slice(0, 10) || k.getUTCHours() * 60 + k.getUTCMinutes() > 9 * 60 + 30;   // 09:30이 지나면 못 산 종목
    const list = el('ul', 'fx-list');
    for (const code of b.codes || []) list.append(stock(code, b.pos?.[code], b.names || {}, false, late, b.from?.[code], b.alt?.[code]));
    $('fx-today').replaceChildren(b.codes?.length ? list : waiting());
    const past = (b.days || []).slice(-10).reverse();
    const tb = el('table', 'da-vs-table'), head = el('tr');
    for (const h of ['날짜', '고른 방식', '산 종목', '평균']) head.append(el('th', '', h));
    tb.append(head);
    for (const d of past) {
      const rs = d.trades.filter((t) => Number.isFinite(t.r)).map((t) => t.r), avg = rs.length ? rs.reduce((a, r) => a + r, 0) / rs.length : null;
      const tr = el('tr'); tr.append(el('td', '', d.day.slice(5).replace('-', '.')), el('td', 'fx-td-basis', d.sector || '—'), el('td', '', `${d.trades.length}개`), el('td', tone(avg), pct(avg))); tb.append(tr);
    }
    $('fx-past').replaceChildren(past.length ? tb : el('p', 'muted small', '첫 거래일이 끝나면 여기에 쌓여요.'));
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
