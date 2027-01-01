// 매매 탭 '단타' 화면: 그날 오를 만한 종목(업종 무관)을 순위대로 장 초반에 사고파는 자동 매매. 종목마다 한투 실시간 1분봉과 산 곳·판 곳을 그린다.
(() => {
  'use strict';
  const box = document.getElementById('fx-card');
  if (!box) return;
  const { el, won, swon, pct, tone, kst, today, mins } = UI, $ = (id) => document.getElementById(id);
  const hm = (t) => t ? `${t.slice(0, 2)}:${t.slice(2)}` : '';
  const dayName = (d) => !d || d === today() ? '오늘' : d.slice(5).replace('-', '.');   // 쉬는 날에는 마지막 거래일 날짜로 부른다

  const R = () => UI.focus?.book?.rules || {}, FR = () => R().from || '09:01', TO = () => R().to || '09:30', EX = () => R().exit || '11:00', min = (t) => +t.slice(0, 2) * 60 + +t.slice(3);
  // 장이 늦게 열리는 날(새해 첫 거래일)은 일주일 전부터 알린다
  const openM = () => UI.focus?.book?.open ?? 540;
  const lateSay = (l) => !l ? '' : `${l.day === today() ? '오늘은' : `${+l.day.slice(5, 7)}월 ${+l.day.slice(8)}일은`} 장이 ${l.open}에 열려요. ${l.day === today() ? '' : '그날만 '}사고파는 시간도 ${+l.open.slice(0, 2) * 60 + +l.open.slice(3) - 540}분씩 늦춰 ${l.from}~${l.to}에 사고 ${l.exit}에 정리해요. `;
  function stateOf(p, late, alt, q) {
    if (!p) return [late ? (alt?.plain ? '안 삼 · 상승 신호 없음' : '안 삼') : mins() < min(FR()) ? `${FR()}부터 확인` : `${TO()}까지 상승 신호 기다리는 중`, 'muted'];
    if (p.missed || p.exit && !q.real) return ['못 삼', 'muted'];
    if (p.exit && q.held) return [`${hm(p.exitT)} ${p.why} · 파는 중`, tone(p.r)];
    if (p.exit) return [`${hm(p.t)} 매수 → ${hm(p.exitT)} ${p.why}`, tone(p.r)];
    return [q.real ? `${hm(p.t)} 매수 · 보유 중` : `${hm(p.t)} 신호 · 체결 기다리는 중`, 'muted'];
  }
  // q: { avg 산 평균가, sold 판 평균가, held 보유 수량, now 지금 시세 }
  // 그날 규칙: 1위와 나머지의 익절이 다를 수 있다. 순위와 떼어 둔 돈의 비율
  const p1 = (x) => +(Math.abs(x) * 100).toFixed(1), tpOf = (b, code) => (b.codes?.[0] === code ? b.rules.tp1 ?? b.rules.tp : b.rules.tp);
  const share = (b, code) => (b.plan?.w?.[code] ? ` · 단타 돈의 ${Math.round(b.plan.w[code] * 100)}%` : '');
  function named(rank, name) { const s = el('span', 'fx-name'); if (rank) s.append(el('b', 'fx-rank', `${rank}`)); s.append(name); return s; }
  function stock(code, v, q, late) {
    const b = v.book, p = b.pos?.[code], alt = b.alt?.[code], from = b.from?.[code], name = b.names?.[code] || code, bars = v.bars?.[code] || [];
    const li = el('li', 'tappable'); li.dataset.code = code; li.dataset.name = name; li.tabIndex = 0; li.setAttribute('role', 'button');
    const st = stateOf(p, late, alt, q), now = q.now?.c ?? p?.last, base = q.avg || p?.entry, end = p?.exit && !q.held ? q.sold || p.exit : now;
    const r = !p || p.missed || !q.real ? null : q.gain ? q.gain.r : base && end ? end / base - 1 : p.r, w = q.gain ? q.gain.won : q.held && base && now ? (now - base) * q.held : null, hr = now / base - 1;   // w 나눠 판 것까지, hr 남은 주식만
    li.append(named((b.codes || []).indexOf(code) + 1, name), el('span', 'fx-r ' + tone(r), r !== null && Number.isFinite(w) ? `${swon(w)} (${pct(r)})` : pct(r)), el('span', 'fx-from', (from === '브리프' ? '브리프 추천' : from || '') + share(b, code)), el('span', 'fx-state ' + st[1], st[0]));
    if (q.now || p) {   // 한투 관심종목 화면과 같은 숫자: 현재가와 어제 종가 대비
      const line = el('span', 'fx-now');
      if (q.now) line.append(`지금 ${won(q.now.c)} · 어제보다 `, el('b', tone(q.now.r), pct(q.now.r)));
      if (p && (q.real || !p.exit)) line.append(`${q.now ? ' · ' : ''}${q.avg ? `산 가격 ${won(q.avg)}` : `신호 가격 ${won(p.entry)}`}`);
      li.append(line);
    }
    if (p?.missed) li.append(el('span', 'fx-alt', p.missed));
    if (bars.length > 1) {
      const shown = p?.exit || late ? bars.filter((x) => x[0] <= EX().replace(':', '').replace(/00$/, '10').replace(/30$/, '40')) : bars.slice(-130), lines = [], marks = [];
      if (p && q.real) {
        lines.push({ y: base, text: '산 가격', cls: 'base' });
        if (!p.exit) lines.push({ y: base * (1 + tpOf(b, code)), text: `+${p1(tpOf(b, code))}% 익절`, cls: 'tp' }, { y: base * (1 + b.rules.sl), text: `−${p1(b.rules.sl)}% 손절`, cls: 'sl' });
        marks.push({ t: p.t, y: base, side: 'buy' }); if (p.exit) marks.push({ t: p.exitT, y: q.sold || p.exit, side: 'sell' });
      }
      const wrap = el('span', 'fx-chart'); wrap.append(UI.candles(shown.length > 1 ? shown : bars, { lines, marks, label: `${name} 1분봉` })); li.append(wrap, UI.duel(el('span'), shown.length > 1 ? shown : bars));
    }
    if (!p && alt?.plain) {   // 못 산 종목: 가상으로 샀다면(주문 없음)
      const vr = (x) => (x ? (x.exit ? x.r : (now ?? x.last ?? x.entry) / x.entry - 1) : null), a = vr(alt.plain), c = alt.rb ? vr(alt.rb) : null;
      const line = el('span', 'fx-alt', '가상 · 그냥 샀다면 ');
      line.append(el('b', tone(a), pct(a)), ' · 반등 때 샀다면 ', alt.rb ? el('b', tone(c), pct(c)) : '신호 없음');
      li.append(line);
    }
    if (q.held && v.open && !p?.exit) {
      const s = el('button', 'fx-sell', '지금 모두 팔기'); s.type = 'button';
      s.onclick = () => UI.ask({ title: `${name}, 지금 팔까요?`, kind: 'sell', action: `${q.held}주 모두 매도`, rows: [['지금 가격', won(now)], ['산 가격', won(base)], ['지금 손익', `${swon((now - base) * q.held)} (${pct(hr)})`, tone(hr)]],
        note: '걸어 둔 익절 주문을 취소하고 바로 팔아요. 오늘은 다시 사지 않아요.', run: async () => { await UI.call('/api/trade', { side: 'sell', code, qty: q.held, price: 0, sleeve: 'top5', nonce: nonce() }, 40e3); UI.toast(`${name} 매도 주문을 냈어요.`); } });
      li.append(s);
    }
    return li;
  }
  const nonce = UI.nonce = () => [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, '0')).join('');

  // 장 전: 오늘 브리프가 고른 후보와 이유. 09:01에 엔진이 정하면 그 목록으로 바뀐다(엔진도 같은 브리프를 먼저 쓴다)
  function plan(b) {
    const m = window.Brief;
    return m?.day !== today() || !m.picks?.length || (b.day === today() && b.codes?.length) || b.rules?.src === 'earn' || mins() > min(TO()) ? null : m;
  }
  // 장 전: 실적을 보는 규칙이면 밤사이 실적을 낸 회사도 알려 준다
  function earned(b) {
    const m = window.Brief, src = b.rules?.src;
    if (mins() >= openM() + 1 || m?.day !== today() || !src || src === 'brief') return '';
    return !Array.isArray(m.earn) ? ' 실적 발표 자료는 아직 못 받았어요.' : m.earn.length ? ` 밤사이 실적을 낸 회사: ${m.earn.map((x) => x.name).join(', ')}.` : ' 밤사이 실적을 낸 큰 회사는 없어요.';
  }
  function planList(m) {
    const ul = el('ul', 'fx-list'), no = new Set((Array.isArray(m.avoid) ? m.avoid : []).map((x) => x?.code));
    for (const [i, c] of m.picks.entries()) {
      const li = el('li', 'tappable'), name = m.pickNames?.[c] || c; li.dataset.code = c; li.dataset.name = name; li.tabIndex = 0; li.setAttribute('role', 'button');
      li.append(named(i + 1, name), el('span', 'fx-state muted', no.has(c) ? '피할 종목이라 안 사요' : i < (UI.focus?.book?.rules?.n || 10) ? `${FR()}부터 확인` : '예비'), el('span', 'fx-reason', m.pickWhy?.[c] || '')); ul.append(li);
    }
    return ul;
  }
  function waiting() {
    const p = el('div', 'fx-wait dv-empty'), d = el('span', 'dv-box');
    if (window.Devil) d.innerHTML = Devil.svg('sleep', '기다리는 마왕');
    p.append(d, el('span', '', '장이 열리는 날 08:50 전에 오늘의 후보와 이유를 보여 드려요. 브리프가 늦으면 09:10에 장 초반 강세 종목으로 골라요.'));
    return p;
  }

  // 한투와 어떻게 이어져 있는지
  function link(v) {
    const L = v.live || {}, n = $('fx-live'), m = mins(), hours = m >= openM() && m <= 930 && kst().getUTCDay() % 6;
    n.className = `live-line ${!hours ? 'idle' : L.state === 'live' ? 'on' : 'rest'}`;
    n.replaceChildren(el('i'), el('span', '', !hours && L.state !== 'off' ? `장이 열리면 ${UI.brk()} 실시간 시세를 받아요` : L.state === 'live' ? `${UI.brk()} 실시간 · ${UI.clock(L.last)}${L.notice ? ' · 체결 알림 켜짐' : ''}` : L.broker?.virtual ? `${UI.brk()} 시세를 10여 초마다 확인 · 체결은 앱 안에서 계산` : L.state === 'off' ? '한투 조회로 받는 중 · 새 앱을 설치하면 실시간으로 바뀌어요' : '한투 조회로 받는 중 · 실시간 다시 연결하고 있어요'));
    const tip = $('fx-hts'), text = L.state === 'off' ? '' : hours && L.state !== 'live' && L.error ? `실시간 연결이 끊겼어요: ${L.error}`
      : !L.hts ? '설정 → 폰 설정에 한투 HTS ID를 넣으면 체결이 바로 반영돼요. 없으면 1분마다 확인해요.'
      : !hours || L.notice || L.state !== 'live' ? '' : L.error ? `체결 알림을 못 받고 있어요: ${L.error}` : '체결 알림을 연결하고 있어요. 1분 넘게 이대로면 설정 → 폰 설정의 HTS ID를 확인해 주세요.';
    tip.hidden = !text; tip.textContent = text;
  }
  // 닿은 가격과 실제 체결 가격 차이
  function slip(x) {
    const list = (x?.slip || []).slice(0, 12), out = $('fx-slip');
    if (!list.length) { out.replaceChildren(el('p', 'muted small', '주문이 체결되면 신호 가격과 실제 체결 가격의 차이를 여기에 적어요.')); return; }
    const tb = el('table', 'da-vs-table'), hd = el('tr'); for (const h of ['종목', '체결 가격', '차이', '걸린 시간']) hd.append(el('th', '', h)); tb.append(hd);
    const names = { ...UI.focus.book?.names, ...Object.fromEntries([...(x.held || []), ...(x.direct?.held || [])].map((h) => [h.code, h.name])) };
    const sec = (ms) => `${(Math.max(0, ms) / 1000).toFixed(1)}초`, two = (a, b) => { const td = el('td', '', a); td.append(el('small', 'fx-sub', b)); return td; };
    for (const s of list) {
      const tr = el('tr'), cost = -s.diff;   // +면 신호보다 유리하게, −면 불리하게 체결
      tr.append(el('td', '', `${names[s.code] || s.code} ${s.side === 'buy' ? '매수' : s.why || '매도'}`), two(UI.num(s.fill), `신호 ${UI.num(s.touch)}`), el('td', tone(cost), pct(cost)), s.kind === 'tp' ? two('바로', '미리 걸어 둠') : two(sec(s.doneAt - s.touchAt), `보내기 ${sec(s.sentAt - s.touchAt)}`)); tb.append(tr);
    }
    out.replaceChildren(tb, el('p', 'muted small', '차이가 −면 신호가 난 가격보다 불리하게 체결된 거예요. 보내기는 신호가 난 뒤 증권사에 주문이 나갈 때까지 걸린 시간이고, 나머지는 체결되길 기다린 시간이에요.'));
  }

  function rules(b) {
    const r = b.rules || {}, li = (h, t) => { const n = el('li'); n.append(el('b', '', h), t); return n; };
    $('fx-rules').replaceChildren(li('08:50 전', r.src === 'earn' ? '어제 장 마감 뒤부터 아침까지 실적을 낸 시가총액 1조 이상 회사를 모아요.' : `모닝 브리프가 간밤 미국장·공시·뉴스·수급을 보고 후보를 순위대로 골라요.${r.src === 'mix' ? ' 실적을 낸 회사가 있으면 앞순위에 둬요.' : ''}`),
      li('빼는 종목', '최근 실적을 내고 크게 내린 종목과 외국인이 가장 많이 판 종목은 사지 않아요.'),
      li(UI.hm(openM() + 1), `위에서부터 ${r.n || 5}종목까지 정하고 1위부터 돈을 나눠 둬요.${r.cap ? ` 한 종목은 단타 돈의 ${Math.round(r.cap * 100)}%까지예요. 돈이 모자라면 낮은 순위는 사지 않아요.` : ''}`),
      li(`${FR()}~${TO()}`, '시가와 평균가 위로 오르면 바로 사요. 안 오르면 그 돈은 현금으로 남겨요.'),
      li('익절', r.tp1 && r.tp1 !== r.tp ? `1위는 +${p1(r.tp1)}%, 나머지는 +${p1(r.tp)}%에 팔아요.` : `산 가격보다 ${p1(r.tp)}% 오르면 팔아요.`), li('손절', `산 가격보다 ${p1(r.sl)}% 내리면 바로 팔아요.`), li(EX(), '남은 종목을 모두 팔아요.'));
  }
  // 오늘 브리프의 피할 종목(계산은 autoinvest-news의 scripts/avoid.js)
  function avoid() {
    const m = window.Brief, L = m?.day === today() && Array.isArray(m.avoid) ? m.avoid.filter((x) => x?.code && x.why) : [], box = $('fx-avoid'); box.hidden = !L.length; if (!L.length) return;
    box.firstElementChild.textContent = `오늘 피할 종목 ${L.length}개`;
    $('fx-avoid-list').replaceChildren(...L.map((x) => { const n = el('li', 'tappable'); n.dataset.code = x.code; n.dataset.name = x.name || x.code; n.tabIndex = 0; n.setAttribute('role', 'button'); n.append(el('b', '', x.name || x.code), x.why); return n; }));
  }
  // 순위별 성적(지금과 같은 매수 시각·익절·손절로 산 것만)과 09:00에 바로 샀다면(가상)
  function ranks(b) {
    const out = $('fx-ranks'), R = b.ranks || [], kids = [];
    if (R.length) {
      const tb = el('table', 'da-vs-table'), hd = el('tr'); for (const h of ['순위', '산 횟수', '이긴 비율', '평균']) hd.append(el('th', '', h)); tb.append(hd);
      for (const x of R) { const tr = el('tr'); tr.append(el('td', '', `${x.rank}위`), el('td', '', `${x.n}번`), el('td', '', `${Math.round(x.win / x.n * 100)}%`), el('td', tone(x.avg), pct(x.avg))); tb.append(tr); }
      kids.push(tb, el('p', 'muted small', '지금과 같은 매수 시각·익절·손절로 산 것만 세요. 수수료·세금 전이에요. 순위마다 20번은 쌓여야 볼 만해요.'));
    } else kids.push(el('p', 'muted small', '지금 규칙으로 사고판 기록이 쌓이면 순위마다 성적을 보여 드려요.'));
    const E = [b, ...(b.days || []).slice().reverse()].map((d) => d.early).filter((e) => Number.isFinite(e?.avg));
    if (E.length) { const m = E.reduce((a, e) => a + e.avg, 0) / E.length, p = el('p', 'muted small', `09:00에 바로 사고 1위 +3%·나머지 +1.5%에 팔았다면(가상) ${E.length}일 평균 `); p.append(el('b', tone(m), pct(m))); kids.push(p); }
    out.replaceChildren(...kids);
  }

  function render(v) {
    const b = v.book, x = v.exec;
    box.hidden = !b; if (!b) return;
    link(v);
    const pl = plan(b), ts = Date.parse(pl?.generatedAt), at = Number.isFinite(ts) ? new Date(ts + 9 * 3600e3).toISOString().slice(11, 16) : '';
    const why = $('fx-why'), halt = x?.halted || x?.paused;
    const text = pl && mins() < openM() + 1 && !halt ? `${at ? `${at}에 나온 ` : ''}모닝 브리프로 고른 후보예요. ${FR()}~${TO()}에 오르는 종목만 사요.${earned(b)}` : (b.note || x?.why || '') + earned(b);   // 09:01부터는 엔진 안내를 먼저
    const lt = v.late && (v.late.day !== today() || mins() < openM() + 1) ? lateSay(v.late) : '', full = lt + (lt && /^오늘은 장이/.test(b.note || '') && !pl ? earned(b) : text);   // 엔진도 같은 말을 하면 한 번만
    why.hidden = !full; why.textContent = full;
    const on = x && !x.off, days = on ? [...(x.days || [])] : [];
    if (on && x.today && !days.some((d) => d.day === x.today.day)) days.push(x.today);
    const now = on ? UI.dayRet(days.find((d) => d.day === x.today?.day)) : null;
    const stat = (k, t, c, w) => { const d = el('div', 'fx-stat'); d.append(el('span', '', k), el('strong', c || '', t)); if (Number.isFinite(w)) d.append(el('small', c || '', swon(w))); return d; };
    $('fx-sum').replaceChildren(stat('평가금액', on && x.start !== null ? won(x.value) : '—'), stat(dayName(on && x.today?.day), pct(now), tone(now), on ? UI.dayWon(x.today) : null), stat('누적', on ? pct(x.ret + (x.feeR || 0)) : '—', on ? tone(x.ret + (x.feeR || 0)) : '', on && Number.isFinite(x.won) ? x.won + (x.fees || 0) : null));
    UI.fees($('fx-fee'), on ? x : null);
    if (window.Devil) { const mood = !Number.isFinite(now) ? 'sleep' : now > 0.002 ? 'happy' : now < -0.002 ? 'cry' : 'calm', f = $('fx-face'); if (f.dataset.mood !== mood) { f.dataset.mood = mood; f.innerHTML = Devil.svg(mood, '단타 오늘 기분'); } }
    const basis = $('fx-basis');
    basis.textContent = pl ? `오늘의 후보 · 브리프 추천 ${pl.picks.length}종목${` · 위에서부터 ${b.rules?.n || 10}종목까지`}`
      : b.sector ? `${dayName(b.day)} 고른 방식 · ${b.sector.split(' · ').map((s) => s.replace(/^브리프 /, '브리프 추천 ') + (/\d$/.test(s) ? '종목' : '')).join(' · ')}` : '';
    basis.hidden = !basis.textContent;
    const late = b.day < today() || mins() > min(TO()), list = el('ul', 'fx-list');   // 사는 시간이 지나면 못 산 종목
    const acct = (code) => {
      const fs = (x?.fills || []).filter((f) => f.day === b.day && f.code === code), mean = (side) => { const g = fs.filter((f) => f.side === side), n = g.reduce((a, f) => a + f.qty, 0); return n ? g.reduce((a, f) => a + f.qty * f.price, 0) / n : null; }, h = x?.held?.find((i) => i.code === code);
      const avg = h?.avgPrice || mean('buy'); return { gain: x?.gains?.[code] || null, avg, real: !!(avg || b.pos?.[code]?.real), sold: mean('sell'), held: h?.qty || 0, now: v.quotes?.items?.[code] };
    };
    const more = (x?.held || []).filter((h) => !(b.codes || []).includes(h.code));   // 전날 못 판 것
    for (const code of [...(b.codes || []), ...more.map((h) => h.code)]) list.append(stock(code, more.some((h) => h.code === code) ? { ...v, book: { ...b, names: { ...b.names, [code]: more.find((h) => h.code === code).name } } } : v, acct(code), late));
    const body = $('fx-today'), focused = body.contains(document.activeElement) ? document.activeElement.closest('[data-code]')?.dataset.code : null;
    body.replaceChildren(...(pl ? [planList(pl), ...(more.length ? [list] : [])] : list.children.length ? [list, el('p', 'muted small', '오른쪽 숫자는 실제로 산 가격 대비 손익이에요(수수료·세금 전). 위의 오늘·누적도 빼기 전이고, 수수료·세금은 따로 적어요. ‘어제보다’는 증권사 앱의 등락률과 같아요. 증권사 앱이 ‘통합’ 시세면 넥스트레이드 가격까지 섞여 한두 호가 다를 수 있어요. 여기서는 KRX 가격을 써요.')] : [waiting()]));
    const skip = Object.entries(pl ? {} : b.skip || {});
    if (skip.length) body.append(el('p', 'muted small', `빼 둔 종목: ${skip.map(([c, t]) => `${b.names?.[c] || c}(${t})`).join(', ')}`));
    rules(b); ranks(b); avoid();
    if (focused) body.querySelector(`[data-code="${focused}"]`)?.focus({ preventScroll: true });
    slip(on ? x : null);
    control(x);
    const past = (b.days || []).slice(-10).reverse(), tb = el('table', 'da-vs-table'), head = el('tr');
    for (const h of ['날짜', '고른 방식', '산 종목', '평균', '손익']) head.append(el('th', '', h));
    tb.append(head);
    for (const d of past) {
      const rs = d.trades.filter((t) => !t.missed && Number.isFinite(t.r)).map((t) => t.r), avg = rs.length ? rs.reduce((a, r) => a + r, 0) / rs.length : null, w = UI.dayWon(days.find((i) => i.day === d.day)), tr = el('tr');
      tr.append(el('td', '', d.day.slice(5).replace('-', '.')), el('td', 'fx-td-basis', d.sector || '—'), el('td', '', `${rs.length}개`), el('td', tone(avg), pct(avg)), el('td', tone(w), Number.isFinite(w) ? swon(w) : '—')); tb.append(tr);
    }
    $('fx-past').replaceChildren(past.length ? tb : el('p', 'muted small', '첫 거래일이 끝나면 여기에 쌓여요.'));
  }

  // 일시정지·다시 시작
  let sending = false;
  function control(x) {
    const c = $('fc-ctl'), b = $('fc-btn');
    c.hidden = !x || !!x.off; if (c.hidden || sending) return;
    const stopped = !!(x.halted || x.paused);
    $('fc-note').textContent = x.halted ? String(x.halted) : x.paused ? '단타 일시정지 중이에요. 새로 사지 않고, 들고 있는 종목은 규칙대로 팔아요.' : x.error ? `최근 오류: ${x.error}` : '단타 자동 매매가 켜져 있어요.';
    b.textContent = stopped ? '다시 시작' : '일시정지'; b.dataset.action = stopped ? 'resume' : 'pause';
  }
  $('fc-btn').addEventListener('click', async () => {
    const b = $('fc-btn'), err = $('fc-error'); if (sending) return;
    sending = true; b.disabled = true; b.textContent = '처리 중…'; err.hidden = true;
    try { await UI.call('/api/focus', { action: b.dataset.action }); } catch (e) { err.textContent = e.status ? e.message : '처리됐는지 확인하지 못했어요. 잠시 뒤 상태를 다시 봐 주세요.'; err.hidden = false; }
    finally { sending = false; b.disabled = false; control(UI.focus?.exec); UI.pull(); }
  });

  window.addEventListener('ai:focus', (e) => { $('fx-error').hidden = true; $('no-phone').hidden = true; if (!document.hidden) render(e.detail); });
  window.addEventListener('ai:focus-error', (e) => {
    if (e.detail.status === 404) { $('no-phone').hidden = false; return; }   // PC 화면에는 이 기능이 없다
    box.hidden = false; $('fx-error').hidden = false; $('fx-error').textContent = '단타 기록을 불러오지 못했어요. 잠시 뒤 다시 시도해요.';
  });
  window.addEventListener('ai:brief', () => { if (UI.focus) render(UI.focus); });
})();
