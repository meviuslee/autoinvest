// 홈의 '매매 리포트' 카드. 폰 엔진이 장 마감 뒤(16:00~) 만든 /api/reports를 보여 준다.
(() => {
  'use strict';
  const box = document.getElementById('rp-card');
  if (!box) return;
  const $ = (id) => document.getElementById(id);
  const pct = (v) => Number.isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(2)}%` : '—';
  const won = (v) => Number.isFinite(v) ? `${Math.round(v).toLocaleString('ko-KR')}원` : '—';
  const NAMES = { 122630: 'KODEX 레버리지', 114800: 'KODEX 인버스', 233740: '코스닥 레버리지', 251340: '코스닥 인버스' };
  const swon = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${won(Math.abs(v))}`;
  const both = (w, r) => (Number.isFinite(w) ? `${swon(w)} (${pct(r)})` : pct(r));   // 예전 리포트에는 금액이 없다
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const tone = (v) => (v > 0 ? 'gain' : v < 0 ? 'loss' : '');
  let reports = [], slot = null, idx = 0, open = false, busy = false, gen = 0;   // gen: 버튼을 누른 횟수(누르기 전에 보낸 조회의 늦은 답은 버린다)

  async function load() {
    if (document.hidden) return;
    const g = gen;
    try {
      const r = await fetch('/api/reports', { cache: 'no-store', headers: { Accept: 'application/json' } });
      if (!r.ok) { box.hidden = true; return; }
      const x = await r.json(); if (!busy && g === gen) take(x);
    } catch { /* 다음 차례에 */ }
  }
  function take(x) {
    reports = x.reports || []; slot = x.slot || null;
    window.dispatchEvent(new CustomEvent('ai:reports', { detail: reports }));
    idx = Math.min(idx, Math.max(0, reports.length - 1));
    render();
  }

  // 장중에 쓰는 단타 리포트: 11:00부터 한 번, 14:00부터 한 번 더(되는지는 엔진이 정한다)
  function maker() {
    if (!slot || idx) return [];
    const b = el('button', slot.can ? 'primary rp-make' : 'secondary rp-make', busy ? '쓰는 중이에요' : slot.text); b.type = 'button'; b.disabled = !slot.can || busy;
    b.onclick = async () => {
      busy = true; gen++; render(); let x = null;
      try { x = await UI.call('/api/reports', {}, 40e3); } catch (e) { UI.toast(e.message); }
      busy = false; gen++; if (x) { take(x); UI.toast('단타 리포트를 썼어요.'); } else load();
    };
    return [b];
  }

  function fact(dt, dd, cls) { const d = el('div'); d.append(el('dt', '', dt), el('dd', cls || '', dd)); return d; }

  // 마왕과 천사의 한 줄 일기. 크게 벌거나 많이 사고판 날이라고 더 좋은 말을 하지 않는다
  function diary(r) {
    if (!window.Devil) return [];
    const v = r.account?.today, n = (r.trades?.length || 0) + (r.top5?.fills?.length || 0) + (r.direct?.fills?.length || 0), i = +r.day.slice(-2) % 2;
    const [a, b, mood] = !Number.isFinite(v) ? ['오늘도 끝! 수고했어.', '내일 또 보자.', 'calm'] : !n ? [['오늘은 낮잠 잘 잤다!', '나도 옆에서 잤어.', 'sleep'], ['사고판 게 없는 날도 좋아.', '쉬는 것도 작전이니까.', 'calm']][i]
      : v > 0 ? [['기분 좋은 퇴근이다!', '들뜨지 말고 얼른 자자.', 'happy'], ['헤헤, 오늘은 내가 이겼어.', '내일은 내 차례야!', 'happy']][i] : v < 0 ? [['오늘은 좀 시무룩해…', '괜찮아. 규칙은 지켰잖아.', 'cry'], ['체력이 조금 깎였어.', '푹 쉬면 돼. 얼른 자자.', 'worry']][i] : ['제자리걸음이네.', '반반이니까 간식도 반반!', 'calm'];
    const box = el('div', 'rp-diary');
    for (const [svg, text] of [[Devil.svg(mood, '마왕'), a], [Devil.angel(mood === 'sleep' ? 'sleep' : 'happy', '천사'), b]]) { const d = el('div'), f = el('span', 'dv-box'); f.innerHTML = svg; d.append(f, el('p', '', text)); box.append(d); }
    return [box];
  }

  function render() {
    if (!reports.length) { box.hidden = false; $('rp-day').textContent = ''; $('rp-body').replaceChildren(...maker(), el('p', 'muted small', slot?.can ? '누르면 지금까지의 단타 결과를 정리해요. 16:00에는 자동으로 마무리해요.' : '장이 끝나면(16시 무렵) 첫 리포트가 만들어져요.')); return; }
    box.hidden = false;
    const r = reports[idx], a = r.account || {};
    $('rp-day').textContent = r.day.slice(5).replace('-', '.');
    $('rp-prev').disabled = idx >= reports.length - 1;
    $('rp-next').disabled = idx <= 0;
    const body = [...maker()];
    if (r.part) body.push(el('p', 'rp-tiny rp-part', `${r.at.slice(11, 16)}에 쓴 중간 리포트예요. 장타 손익은 장이 끝날 때까지 바뀌고, 16:00에 마무리해요.`));

    const stat = (k, v, c) => { const d = el('div', 'fx-stat'); d.append(el('span', '', k), el('strong', c || '', v)); return d; };
    const L = r.long, T = r.top5, D = r.direct && Number.isFinite(r.direct.won) ? r.direct : null, sold = T?.picks?.some((p) => p.r != null);
    if (window.Devil && Number.isFinite(a.today)) {
      const m = el('div', 'rp-mood'), d = el('span', 'dv-box'), say = el('div'), top = el('p', 'rp-big', '이날 ');
      d.innerHTML = Devil.svg(a.today > 0.002 ? 'happy' : a.today < -0.002 ? 'cry' : 'calm', '이날 마왕 기분');
      top.append(el('b', tone(a.today), both(a.todayWon, a.today)));
      let sub = '';
      if (L && T && Number.isFinite(T.won)) sub = L.won > 0 && T.won > 0 ? `번 돈의 ${Math.round(T.won / (L.won + T.won + Math.max(0, D?.won || 0)) * 100)}%가 단타에서 나왔어요`
        : T.won > 0 && L.won < 0 ? '단타는 벌고 장타는 잃었어요' : T.won < 0 && L.won > 0 ? '장타는 벌고 단타는 잃었어요' : T.won < 0 && L.won < 0 ? '장타와 단타 모두 줄었어요' : '';
      say.append(top); if (sub) say.append(el('p', 'rp-tiny', sub)); m.append(d, say); body.push(m);
    }
    if (L || (r.v === 2 && T)) {
      const two = el('div', 'rp-two'), tile = (c, k, w, x) => { const d = el('div', c); d.append(el('span', '', k), el('strong', tone(w ?? x), Number.isFinite(w) ? swon(w) : pct(x)), el('span', '', Number.isFinite(w) ? pct(x) : '')); return d; };
      two.append(tile('long', '장타 · S&P500', L?.won, L?.ret), tile('day', '단타', T?.won, T?.ret)); if (D) two.append(tile('own', '직접 매매·현금', D.won, D.ret));
      body.push(two);
      // 수수료·세금은 위 금액과 %에서 빼지 않고 따로 적는다(2026-12-29 전 리포트는 이미 뺀 값이라 줄이 없다)
      const costs = [['단타', T], ['직접 매매', D]].filter(([, x]) => x?.fee > 0);
      if (costs.length) { const dl = el('dl', 'facts rp-fee'); for (const [k, x] of costs) dl.append(fact(`${k} 수수료·세금(따로)`, won(x.fee)), fact(`${k}에서 빼면`, Number.isFinite(x.won) ? swon(x.won - x.fee) : '—', tone(x.won - x.fee))); body.push(dl); }
    } else {   // 예전 형식의 리포트
      const stats = el('div', 'fx-stats rp-stats');
      stats.append(stat('내 계좌 하루', pct(a.today), tone(a.today)), stat('KODEX 200', pct(a.k200), tone(a.k200)), stat('미국 S&P500', pct(a.sp), tone(a.sp)));
      body.push(stats);
    }
    const title = (t, tag) => { const h = el('div', 'rp-title'); h.append(el('h3', '', t)); if (tag) h.append(el('span', 'tag', tag)); return h; };
    if (r.why?.length) {
      const ul = el('ul', 'rp-why');
      for (const w of r.why) { const li = el('li', '', w.text); if (Number.isFinite(w.won)) li.append(' ', el('b', tone(w.won), swon(w.won)), '.'); ul.append(li); }
      body.push(title('왜 이런 결과가 나왔나', '기록으로 자동 작성'), ul);
    }
    // 익절·손절 돌아보기: 하루치는 설명만
    const looked = (T?.picks || []).filter((p) => p.line);
    if (looked.length) {
      const ul = el('ul', 'rp-rows rp-look');
      for (const p of looked) { const li = el('li', 'tappable'), s = p.study; li.dataset.code = p.code; li.dataset.name = p.name; li.append(el('span', 'rp-l', `${p.name} · ${p.state}`), el('strong', 'rp-r ' + tone(p.r), pct(p.r)), el('span', 'rp-s', `${p.line}${r.part === 1 || !s.nowT ? '' : ` ${s.nowT.slice(0, 2)}:${s.nowT.slice(2)}에는 판 가격보다 ${pct(s.now)}.`}`)); ul.append(li); }
      body.push(title('익절·손절 돌아보기', '1분봉 기준'), ul);
    }
    if (r.part && T?.picks?.some((p) => p.exitT && p.r != null && !p.line)) body.push(el('p', 'rp-tiny', '1분봉을 아직 다 받지 못한 종목은 돌아보기에서 뺐어요. 다음 리포트에 넣을게요.'));
    const cp = r.compare;
    if (cp?.alts) {
      const tb = el('table', 'rp-cmp'), tr = (a, h) => { const x = el('tr'); a.forEach((v, i) => x.append(el(h || !i ? 'th' : 'td', '', v))); return x; }, pc = (v) => `${+(v * 100).toFixed(1)}%`;
      tb.append(tr(['익절 / 손절', '승률', '평균'], true), ...[['지금 규칙', cp.now], ...cp.alts.map((x) => [`+${pc(x.tp)} / −${pc(x.sl)}`, x])].map(([k, x]) => tr([k, `${Math.round(x.win / x.n * 100)}%`, pct(x.avg)])));
      body.push(title('다른 기준이었다면', `${cp.days}거래일 · ${cp.now.n}번`), tb, el('p', 'rp-tiny', `같은 종목을 1분봉으로 다시 돌려 본 값이라 실제 체결과 조금 달라요. 한 번 사고팔 때 수수료·세금이 약 0.23%라 평균이 이보다 커야 남아요.${cp.stops.n ? ` 손절한 ${cp.stops.n}번 중 ${cp.stops.back}번은 11시 전에 산 가격으로 돌아왔어요.` : ''}`));
    } else if (cp && looked.length) body.push(el('p', 'rp-tiny', `다른 익절·손절과의 비교는 ${cp.need}거래일이 쌓이면 보여 드려요(지금 ${cp.days}일째). 하루 결과로 규칙을 바꾸면 운에 끌려다녀요.`));
    const c = r.record;
    if (c?.n) {
      const st = el('div', 'rp-three'); st.append(stat('승률', `${Math.round(c.win / c.n * 100)}%`), stat('평균 이익', pct(c.up), tone(c.up)), stat('평균 손실', pct(c.down), tone(c.down)));
      body.push(title('단타 누적 성적', `${c.days}거래일`), st, el('p', 'rp-tiny', `${c.n}번 중 ${c.win}번 이익 · 한 번에 평균 ${pct(c.avg)} · 수수료·세금 전${c.n < 100 ? ' · 아직 적어서 운이 커요' : ''}`));
    }
    const notes = (r.notes || []).filter((n) => !/^계좌 .* vs |^모닝 브리프 업종 예측/.test(n) && !(r.v === 2 && /^단타( top5)?: /.test(n)));   // 위에서 이미 말한 것은 빼고
    if (notes.length) { const ul = el('ul', 'rp-notes'); notes.forEach((n) => ul.append(el('li', '', n))); body.push(ul); }
    const facts = el('dl', 'facts rp-facts');
    facts.append(fact('누적 수익률', pct(a.total), tone(a.total)), fact('평가금액', won(a.equity)), fact('현금', won(a.cash)));
    if (r.v === 2) facts.append(fact('이날 KODEX 200', pct(a.k200), tone(a.k200)), fact('이날 미국 S&P500 ETF', pct(a.sp), tone(a.sp)));
    const head = body.splice(0); body.push(facts);

    // 한 줄 = 왼쪽 설명 · 오른쪽 숫자, 아래 작은 줄(선택)
    const hm = (t) => (t ? `${t.slice(0, 2)}:${t.slice(2)}` : '');
    const row = (left, right, rc, sub, code, name) => {
      const li = el('li', code ? 'tappable' : ''); if (code) { li.dataset.code = code; li.dataset.name = name || ''; }
      li.append(el('span', 'rp-l', left), el('strong', 'rp-r ' + (rc || ''), right ?? ''));
      if (sub) li.append(el('span', 'rp-s', sub));
      return li;
    };
    const section = (title, right, rc, items, empty, help) => {
      const head = el('div', 'rp-head'); const hr = el('span', 'rp-hr'); if (rc != null && typeof right !== 'string') hr.append(el('b', rc, right[0]), ` · ${right[1]}`); else hr.textContent = right || '';
      head.append(el('h3', 'rp-sub', title), hr);
      body.push(head);
      if (help) body.push(el('p', 'rp-help', help));
      if (items.length) { const ul = el('ul', 'rp-rows'); ul.append(...items); body.push(ul); } else if (empty) body.push(el('p', 'rp-empty', empty));
    };
    const fill = (f, nm) => row(`${f.at} ${nm} ${f.side === 'buy' ? '매수' : '매도'}`, `${f.qty}주 · ${won(f.price)}`);

    section('장타', `체결 ${r.trades.length}건`, '', r.trades.map((t) => fill(t, t.name)), '비중 조정이 없었어요. 주 1회 점검해서 목표와 2%p 넘게 벌어졌을 때만 맞춰요.');
    if (r.side) section('ETF 단타 (2026-12-28에 끝냄)', [pct(r.side.ret), `체결 ${r.side.fills.length}건`], tone(r.side.ret), r.side.fills.map((f) => fill(f, NAMES[f.code] || f.code)), '이날은 거래가 없었어요.');
    if (r.top5) {
      const t = r.top5;
      section('단타', [both(t.won, t.ret), `체결 ${t.fills.length}건`], tone(t.ret), t.picks.map((p) => {
        const when = p.t ? ` · ${hm(p.t)}${p.exitT ? `→${hm(p.exitT)}` : ''}` : '';
        const alt = p.alt ? `가상 · 09:31에 샀다면 ${pct(p.alt.plain)} · 반등 때 샀다면 ${p.alt.rbT ? `${pct(p.alt.rb)} (${hm(p.alt.rbT)})` : '신호 없음'}` : '';
        return row(`${p.name} · ${p.state}${p.missed ? '' : when}`, p.r == null ? '—' : both(p.won, p.r), tone(p.r), p.missed || alt, p.code, p.name);
      }), t.note || '오늘 고른 종목이 없어요.', t.basis ? `고른 방식: ${t.basis}` : '');
    }
    if (r.direct) {
      const d = r.direct;
      section('직접 매매', d.pnl == null ? `체결 ${d.fills.length}건` : [`${d.pnl > 0 ? '+' : d.pnl < 0 ? '−' : ''}${won(Math.abs(d.pnl))}`, `체결 ${d.fills.length}건`], tone(d.pnl),
        [...d.fills.map((f) => fill(f, f.name)), ...d.held.map((h) => row(`${h.name} ${h.qty}주 보유`, pct(h.r), tone(h.r), '', h.code, h.name))], '');
    }
    if (r.brief) {
      const sc = r.brief.score;
      section('모닝 브리프 채점', sc ? (sc.calls ? `업종 예측 ${sc.hits}/${sc.calls} 적중` : '업종 예측 없음') : '채점 대기', '', [], '', r.brief.title || '');
    }
    const more = el('details', 'fx-more'); more.open = open; more.append(el('summary', '', '체결 내역과 자세한 숫자'), ...body);
    more.addEventListener('toggle', () => { open = more.open; });
    $('rp-body').replaceChildren(...head, more, ...diary(r));
  }

  $('rp-prev').onclick = () => { if (idx < reports.length - 1) { idx++; render(); } };
  $('rp-next').onclick = () => { if (idx > 0) { idx--; render(); } };
  load();
  setInterval(load, 60e3);
  document.addEventListener('visibilitychange', load);
})();
