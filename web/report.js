// 홈의 '매매 리포트' 카드. 폰 엔진이 장 마감 뒤(16:00~) 만든 /api/reports를 보여 준다.
(() => {
  'use strict';
  const box = document.getElementById('rp-card');
  if (!box) return;
  const $ = (id) => document.getElementById(id);
  const pct = (v) => Number.isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(2)}%` : '—';
  const won = (v) => Number.isFinite(v) ? `${Math.round(v).toLocaleString('ko-KR')}원` : '—';
  const NAMES = { 122630: 'KODEX 레버리지', 114800: 'KODEX 인버스', 233740: '코스닥 레버리지', 251340: '코스닥 인버스' };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const tone = (v) => (v > 0 ? 'gain' : v < 0 ? 'loss' : '');
  let reports = [], idx = 0;

  async function load() {
    if (document.hidden) return;
    try {
      const r = await fetch('/api/reports', { cache: 'no-store', headers: { Accept: 'application/json' } });
      if (!r.ok) { box.hidden = true; return; }
      reports = (await r.json()).reports || [];
      idx = Math.min(idx, Math.max(0, reports.length - 1));
      render();
    } catch { /* 다음 차례에 */ }
  }

  function fact(dt, dd, cls) { const d = el('div'); d.append(el('dt', '', dt), el('dd', cls || '', dd)); return d; }

  function render() {
    if (!reports.length) { box.hidden = false; $('rp-day').textContent = ''; $('rp-body').replaceChildren(el('p', 'muted small', '장이 끝나면(16시 무렵) 첫 리포트가 만들어져요.')); return; }
    box.hidden = false;
    const r = reports[idx], a = r.account || {};
    $('rp-day').textContent = r.day.slice(5).replace('-', '.');
    $('rp-prev').disabled = idx >= reports.length - 1;
    $('rp-next').disabled = idx <= 0;
    const body = [];

    const facts = el('dl', 'facts');
    facts.append(fact('계좌 당일', pct(a.today), tone(a.today)), fact('KODEX 200', pct(a.k200), tone(a.k200)),
      fact('미국 S&P500', pct(a.sp), tone(a.sp)), fact('누적', pct(a.total), tone(a.total)),
      fact('평가금액', won(a.equity)), fact('현금', won(a.cash)));
    body.push(facts);

    if (r.notes?.length) { const ul = el('ul', 'rp-notes'); r.notes.forEach((n) => ul.append(el('li', '', n))); body.push(ul); }

    body.push(el('h3', 'rp-sub', `주력 체결 ${r.trades.length}건`));
    if (r.trades.length) r.trades.forEach((t) => body.push(el('p', 'fine', `${t.at} ${t.name} ${t.side === 'buy' ? '매수' : '매도'} ${t.qty}주 · ${won(t.price)}`)));
    else body.push(el('p', 'fine', '오늘은 비중 조정이 없었어요(목표와 2%p 안쪽).'));

    if (r.side) {
      body.push(el('h3', 'rp-sub', `단타 모의 주문 ${pct(r.side.ret)} · 체결 ${r.side.fills.length}건`));
      if (r.side.fills.length) r.side.fills.forEach((f) => body.push(el('p', 'fine', `${f.at} ${NAMES[f.code] || f.code} ${f.side === 'buy' ? '매수' : '매도'} ${f.qty}주 · ${won(f.price)}`)));
      else body.push(el('p', 'fine', '돌파 신호가 없어 거래하지 않았어요.'));
    }

    if (r.top5) {
      const t = r.top5;
      body.push(el('h3', 'rp-sub', `단일종목 top5 모의 주문 ${pct(t.ret)} · 체결 ${t.fills.length}건`));
      if (t.basis) body.push(el('p', 'fine muted', `고른 근거: ${t.basis}`));
      for (const p of t.picks) {
        const e = el('p', 'fine tappable'); e.dataset.code = p.code; e.dataset.name = p.name;
        e.append(`${p.name} · ${p.state}${p.t ? ` (${p.t.slice(0, 2)}:${p.t.slice(2)}${p.exitT ? `→${p.exitT.slice(0, 2)}:${p.exitT.slice(2)}` : ''})` : ''} `, el('strong', tone(p.r), p.r == null ? '' : pct(p.r)));
        body.push(e);
        if (p.alt) body.push(el('p', 'fine muted', `  └ 가상: 09:31에 샀다면 ${pct(p.alt.plain)} · 반등 진입 ${p.alt.rbT ? `${p.alt.rbT.slice(0, 2)}:${p.alt.rbT.slice(2)} ${pct(p.alt.rb)}` : '신호 없음'}`));
      }
      if (!t.picks.length) body.push(el('p', 'fine', t.note || '오늘 고른 종목이 없어요.'));
    }

    if (r.books?.length) {
      body.push(el('h3', 'rp-sub', '가상 단타 장부 오늘 순위'));
      r.books.slice(0, 5).forEach((b, i) => {
        const p = el('p', 'fine');
        p.append(`${i + 1}. ${b.name} `, el('strong', tone(b.ret), pct(b.ret)), ` · ${b.trades}회`);
        body.push(p);
      });
    }

    if (r.brief) {
      const s = r.brief.score;
      body.push(el('h3', 'rp-sub', '모닝 브리프 채점'));
      body.push(el('p', 'fine', `${r.brief.title || ''} — ${s ? (s.calls ? `업종 예측 ${s.hits}/${s.calls} 적중` : '업종 예측 없음') : '채점 대기'}`));
    }
    $('rp-body').replaceChildren(...body);
  }

  $('rp-prev').onclick = () => { if (idx < reports.length - 1) { idx++; render(); } };
  $('rp-next').onclick = () => { if (idx > 0) { idx--; render(); } };
  load();
  setInterval(load, 300e3);
  document.addEventListener('visibilitychange', load);
})();
