// 홈의 '단타 모의 주문' 카드. 폰 엔진의 /api/day-exec를 30초마다 읽는다(c-orb 장부를 모의계좌에서 따라 하는 몫).
(() => {
  'use strict';
  const box = document.getElementById('dx-card');
  if (!box) return;
  const $ = (id) => document.getElementById(id);
  const won = (v) => Number.isFinite(v) ? `${Math.round(v).toLocaleString('ko-KR')}원` : '—';
  const pct = (v) => Number.isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(2)}%` : '—';
  const NAMES = { 122630: 'KODEX 레버리지', 114800: 'KODEX 인버스', 233740: '코스닥 레버리지', 251340: '코스닥 인버스' };
  const PHONE = location.host === 'appassets.androidplatform.net';
  async function load() {
    if (document.hidden) return;
    try {
      const r = await fetch('/api/day-exec', { cache: 'no-store', headers: { Accept: 'application/json' } });
      if (!r.ok) { box.hidden = true; return; }
      render(await r.json());
    } catch { /* 다음 차례에 */ }
  }
  async function act(action) {
    const body = JSON.stringify({ action });
    const headers = { Accept: 'application/json', 'Content-Type': 'application/json', 'X-AutoInvest': '1' };
    if (PHONE) headers['x-autoinvest-body'] = encodeURIComponent(body);
    const btn = $('dx-btn'); if (btn.disabled) return;
    btn.disabled = true; btn.textContent = '처리 중…';
    try {
      const r = await fetch('/api/day-exec', { method: 'POST', headers, body: PHONE ? undefined : body, cache: 'no-store' });
      if (!r.ok) throw new Error(r.status);
      $('dx-error').hidden = true; render(await r.json());
    } catch { $('dx-error').hidden = false; load(); }
    finally { btn.disabled = false; }
  }
  function render(v) {
    if (v.off) { box.hidden = true; return; }
    box.hidden = false;
    const st = $('dx-state');
    const stopped = v.halted || v.paused;
    st.textContent = v.halted ? '멈춤' : v.paused ? '일시정지' : v.held.length ? '보유 중' : '대기';
    st.className = 'tag ' + (v.halted ? 'halted' : v.paused ? 'paused' : v.held.length ? 'running' : '');   // 상태 색은 손익 색(빨강·파랑)과 따로
    const h = v.held[0];
    $('dx-note').textContent = v.halted || (v.error ? `최근 오류: ${v.error}` :
      (v.why ? `지금 상태: ${v.why} ` : '') + `단타 전략(c-orb)이 사고팔 때 모의계좌에서 같이 사고팔아요. 계좌의 ${Math.round(v.share * 100)}%를 쓰고, 고점에서 ${Math.round(v.stop * 100)}% 빠지면 멈춰요.`);
    $('dx-value').textContent = v.start ? `${won(v.value)} (${pct(v.ret)})` : '첫 장중 점검 때 시작';
    $('dx-today').textContent = v.today ? pct((v.today.end - (v.today.in || 0)) / v.today.start - 1) : '—';
    $('dx-hold').textContent = h ? `${NAMES[h.code] || h.code} ${h.qty}주` : '없음';
    $('dx-dd').textContent = pct(v.drawdown); $('dx-dd').className = v.drawdown < 0 ? 'loss' : '';
    const f = v.fills[0];
    $('dx-last').textContent = f ? `최근 체결 ${f.day.slice(5)} ${f.at.slice(11, 16)} ${NAMES[f.code] || f.code} ${f.side === 'buy' ? '매수' : '매도'} ${f.qty}주 · ${won(f.price)}` : '아직 체결 없음';
    const btn = $('dx-btn');
    btn.textContent = stopped ? '다시 시작' : '일시정지';
    btn.onclick = () => act(stopped ? 'resume' : 'pause');
  }
  load();
  setInterval(load, 30e3);
  document.addEventListener('visibilitychange', load);
})();
