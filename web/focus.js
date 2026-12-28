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

  // acct: 실제 모의계좌 { avg 산 평균가, sold 판 평균가, q 지금 시세 }
  function stock(code, p, names, late, from, alt, acct) {
    const li = el('li', 'tappable'); li.dataset.code = code; li.dataset.name = names[code] || '';
    li.tabIndex = 0; li.setAttribute('role', 'button');
    const st = !p ? [late ? (alt?.plain ? '안 삼 · 상승 신호 없음' : '안 삼 · 시세 없음(휴장일 등)') : '09:30까지 상승 신호 기다리는 중', 'muted'] : !p.exit ? [`${hm(p.t)} 매수 · 보유 중`, 'muted'] : [`${hm(p.t)} 매수 → ${hm(p.exitT)} ${p.why}`, tone(p.r)];
    const { avg, sold, q } = acct, now = q?.c ?? p?.last;
    const r = !p ? null : avg && (p.exit ? sold : now) ? (p.exit ? sold : now) / avg - 1 : p.exit ? p.r : (now ?? p.entry) / p.entry - 1;
    li.append(el('span', 'fx-name', names[code] || code), el('span', 'fx-r ' + tone(r), p ? pct(r) : '—'),
      el('span', 'fx-from', from === '브리프' ? '브리프 추천' : from || ''), el('span', 'fx-state ' + st[1], st[0]));
    if (q || p) {   // 한투 관심종목 화면과 같은 숫자: 현재가와 어제 종가 대비
      const line = el('span', 'fx-now');
      if (q) line.append(`지금 ${won(q.c)} · 어제보다 `, el('b', tone(q.r), pct(q.r)));
      if (p) line.append(`${q ? ' · ' : ''}${avg ? `산 가격 ${won(avg)}` : `신호 가격 ${won(p.entry)}`}`);
      li.append(line);
    }
    if (!p && alt?.plain) {   // 못 산 종목: 가상으로 샀다면(주문 없음)
      const vr = (v) => (v ? (v.exit ? v.r : (now ?? v.last ?? v.entry) / v.entry - 1) : null), a = vr(alt.plain), b = alt.rb ? vr(alt.rb) : null;
      const line = el('span', 'fx-alt', '가상 · 그냥 샀다면 ');
      line.append(el('b', tone(a), pct(a)), ' · 반등 때 샀다면 ', alt.rb ? el('b', tone(b), pct(b)) : '신호 없음');
      li.append(line);
    }
    return li;
  }

  // 장 전: 오늘 브리프가 고른 후보와 이유. 09:10에 엔진이 정하면 그 목록으로 바뀐다(엔진도 같은 브리프를 먼저 쓴다)
  function plan(b) {
    const m = window.Brief, t = new Date(Date.now() + 9 * 3600e3);
    if (m?.day !== kst() || !m.picks?.length || (b.day === kst() && b.codes?.length) || t.getUTCHours() * 60 + t.getUTCMinutes() > 9 * 60 + 30) return null;
    return m;
  }
  function planList(m) {
    const ul = el('ul', 'fx-list');
    for (const c of m.picks) {
      const li = el('li', 'tappable'), name = m.pickNames?.[c] || c; li.dataset.code = c; li.dataset.name = name;
      li.tabIndex = 0; li.setAttribute('role', 'button');
      li.append(el('span', 'fx-name', name), el('span', 'fx-state muted', '09:10부터 확인'), el('span', 'fx-reason', m.pickWhy?.[c] || '')); ul.append(li);
    }
    return ul;
  }

  let last = null;
  function waiting() {
    const p = el('div', 'fx-wait dv-empty'), d = el('span', 'dv-box');
    if (window.Devil) d.innerHTML = Devil.svg('sleep', '기다리는 마왕');
    p.append(d, el('span', '', '장이 열리는 날 08:50 전에 오늘의 후보와 이유를 보여 드려요. 브리프가 늦으면 09:10에 장 초반 강세 종목으로 골라요.'));
    return p;
  }

  function render(v) {
    const b = v.book, x = v.exec; last = v;
    if (!b) { box.hidden = true; return; }
    box.hidden = false;
    const pl = plan(b), ts = Date.parse(pl?.generatedAt), at = Number.isFinite(ts) ? new Date(ts + 9 * 3600e3).toISOString().slice(11, 16) : '';
    const early = new Date(Date.now() + 9 * 3600e3).toISOString().slice(11, 16) < '09:10';   // 09:10부터는 엔진 안내(재시도 등)를 먼저 보여 준다
    const why = $('fx-why'), halt = x?.halted || x?.paused;
    const text = pl && early && !halt ? `${at ? `${at}에 나온 ` : ''}모닝 브리프로 고른 후보예요. 09:10~09:30에 오르는 종목만 사요.` : b.note || x?.why;
    why.hidden = !text; why.textContent = text || '';
    const live = v.quotes?.items || {};
    // 60초마다 읽는 잔고 대신 지금 시세로 평가(보유 종목 시세가 다 있을 때만)
    const value = x?.held?.length && Number.isFinite(x.cash) && x.held.every((h) => live[h.code]) ? x.cash + x.held.reduce((a, h) => a + h.qty * live[h.code].c, 0) : x?.value;
    const acct = (code) => {
      const fs = (x?.fills || []).filter((f) => f.day === b.day && f.code === code), mean = (side) => { const g = fs.filter((f) => f.side === side), n = g.reduce((a, f) => a + f.qty, 0); return n ? g.reduce((a, f) => a + f.qty * f.price, 0) / n : null; };
      return { avg: x?.held?.find((h) => h.code === code)?.avgPrice || mean('buy'), sold: mean('sell'), q: live[code] };
    };
    const on = x && !x.off, days = on ? [...(x.days || [])] : [];
    if (on && x.today && !days.some((d) => d.day === x.today.day)) days.push(x.today);
    if (value !== x?.value && x.today?.day === kst()) { const i = days.findIndex((d) => d.day === x.today.day); if (i >= 0) days[i] = { ...days[i], end: value }; }
    const ret = (d) => (d?.start > 0 && Number.isFinite(d.end) ? (d.end - (d.in || 0)) / d.start - 1 : null);
    const rets = days.map(ret).filter(Number.isFinite);
    const cum = rets.reduce((a, r) => a * (1 + r), 1) - 1, today = on ? ret(days.find((d) => d.day === x.today?.day)) : null;
    const stat = (k, v, c) => { const d = el('div', 'fx-stat'); d.append(el('span', '', k), el('strong', c || '', v)); return d; };
    $('fx-sum').replaceChildren(stat('평가금액', x && !x.off && x.start ? won(value) : '—'), stat(dayName(on && x.today?.day), pct(today), tone(today)), stat('누적', rets.length ? pct(cum) : '—', tone(cum)));
    if (window.Devil) $('fx-face').innerHTML = Devil.svg(!Number.isFinite(today) ? 'sleep' : today > 0.002 ? 'happy' : today < -0.002 ? 'cry' : 'calm', 'top5 오늘 기분');
    const basis = $('fx-basis');
    basis.textContent = b.sector ? `${dayName(b.day)} 고른 방식 · ${b.sector.replace(/브리프 (\d+)/, '브리프 추천 $1').replace(/장 초반 강세 (\d+)/, '장 초반 강세 $1')}종목`.replace(/(\d+) · /, '$1종목 · ') : '';
    if (pl) basis.textContent = `오늘의 후보 · 브리프 추천 ${pl.picks.length}종목${pl.picks.length < 5 ? ` · 남은 ${5 - pl.picks.length}자리는 09:10에 채워요` : ''}`;
    if (v.quotes) basis.textContent += `${basis.textContent ? ' · ' : ''}시세 ${v.quotes.at.slice(11, 19)}`;
    basis.hidden = !basis.textContent;
    const k = new Date(Date.now() + 9 * 3600e3), late = b.day < k.toISOString().slice(0, 10) || k.getUTCHours() * 60 + k.getUTCMinutes() > 9 * 60 + 30;   // 09:30이 지나면 못 산 종목
    const list = el('ul', 'fx-list');
    for (const code of b.codes || []) list.append(stock(code, b.pos?.[code], b.names || {}, late, b.from?.[code], b.alt?.[code], acct(code)));
    $('fx-today').replaceChildren(pl ? planList(pl) : b.codes?.length ? list : waiting());
    if (!pl && b.codes?.length) $('fx-today').append(el('p', 'muted small', '오른쪽 큰 숫자는 산 가격 대비 내 수익률(수수료 전)이에요. 한투 관심종목의 등락률은 ‘어제보다’와 같아요.'));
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

  let busy = false;
  async function load() {
    if (document.hidden || busy) return;   // 겹치면 늦게 온 옛 응답이 새 화면을 덮는다
    busy = true;
    const err = $('fx-error');
    try {
      const r = await fetch('/api/focus', { cache: 'no-store', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15e3) });
      if (r.status === 404) { box.hidden = true; return; }   // 이 기능이 없는 서버(PC)
      if (!r.ok) throw new Error(r.status);
      render(await r.json()); err.hidden = true;
    } catch {
      box.hidden = false; err.hidden = false;
      err.textContent = 'top5 기록을 불러오지 못했어요. 잠시 뒤 다시 시도해요.';
    } finally { busy = false; }
  }
  window.addEventListener('ai:brief', () => { if (last) render(last); });
  load();
  let n = 0;
  setInterval(() => { const t = new Date(Date.now() + 9 * 3600e3), m = t.getUTCHours() * 60 + t.getUTCMinutes(); if (++n % 3 === 0 || (box.offsetParent && m >= 540 && m <= 930)) load(); }, 10e3);   // 장중에 이 화면을 보고 있으면 10초, 아니면 30초마다
  document.addEventListener('visibilitychange', load);
})();
