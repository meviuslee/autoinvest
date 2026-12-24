// 단타 탭의 일시정지·다시 시작 줄: ETF 단타(/api/day-exec)와 단일종목 top5(/api/focus). 30초마다 상태를 읽는다.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const PHONE = location.host === 'appassets.androidplatform.net';
  function control(id, url, pick, name) {
    const box = $(id + '-ctl'), btn = $(id + '-btn'), note = $(id + '-note'), err = $(id + '-error');
    if (!box) return;
    let busy = false, seq = 0, last = null;
    function render(v) {
      last = v;
      if (!v || v.off) { box.hidden = true; return; }
      box.hidden = false;
      const stopped = Boolean(v.halted || v.paused);
      note.textContent = v.halted ? String(v.halted) : v.paused ? `${name} 일시정지 중이에요. 새로 사지 않아요.` : v.error ? `최근 오류: ${v.error}` : `${name} 자동 매매가 켜져 있어요.`;
      btn.textContent = stopped ? '다시 시작' : '일시정지';
      btn.dataset.action = stopped ? 'resume' : 'pause';
    }
    async function load() {
      if (document.hidden || busy) return;
      const my = ++seq;   // 버튼을 누르기 전에 떠난 조회가 늦게 와서 상태를 되돌리지 않게
      try {
        const r = await fetch(url, { cache: 'no-store', headers: { Accept: 'application/json' } });
        const j = r.ok ? await r.json() : null;
        if (busy || my !== seq) return;
        if (r.status === 404) { box.hidden = true; return; }
        if (j) render(pick(j));
      } catch { /* 다음 차례에 */ }
    }
    btn.addEventListener('click', async () => {
      if (busy) return;
      busy = true; ++seq; btn.disabled = true;
      const action = btn.dataset.action, body = JSON.stringify({ action });
      const headers = { Accept: 'application/json', 'Content-Type': 'application/json', 'X-AutoInvest': '1' };
      if (PHONE) headers['x-autoinvest-body'] = encodeURIComponent(body);
      btn.textContent = '처리 중…';
      try {
        const r = await fetch(url, { method: 'POST', headers, body: PHONE ? undefined : body, cache: 'no-store' });
        if (!r.ok) throw new Error(r.status);
        err.hidden = true;
        if (last) last = { ...last, paused: action === 'pause', halted: action === 'pause' ? last.halted : null };
      } catch { err.hidden = false; }
      finally { busy = false; btn.disabled = false; render(last); load(); }
    });
    load();
    setInterval(load, 30e3);
    document.addEventListener('visibilitychange', load);
  }
  control('dx', '/api/day-exec', (j) => j, 'ETF 단타');
  control('fc', '/api/focus', (j) => j.exec, 'top5');
})();
