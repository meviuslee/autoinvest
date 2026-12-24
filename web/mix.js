// 홈 '계좌 구성' 카드: 주력(ETF) · ETF 단타 · 단일종목 top5가 지금 각각 얼마인지. 주력 = 전체 − 단타 − top5.
(() => {
  'use strict';
  const box = document.getElementById('mix-card');
  if (!box) return;
  const $ = (id) => document.getElementById(id);
  const won = (v) => `${Math.round(v).toLocaleString('ko-KR')}원`;
  const pct = (v) => Number.isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(2)}%` : '';
  const tone = (v) => (v > 0 ? 'gain' : v < 0 ? 'loss' : '');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  let equity = null, day = null, top = null, ready = false;
  const part = (v) => (v && !v.off && v.start ? v : null);
  const todayRet = (v) => (v?.today?.start > 0 && Number.isFinite(v.today.end) ? (v.today.end - (v.today.in || 0)) / v.today.start - 1 : null);

  const dayName = (d) => !d || d === new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10) ? '오늘' : d.slice(5).replace('-', '.');
  function render() {
    if (!ready || !(equity > 0) || (!day && !top) || [day, top].some((v) => v && !Number.isFinite(v.value))) { box.hidden = true; return; }
    const rows = [
      ['core', '주력 ETF', '지수 ETF · 오래 보유', 0.4, equity - (day?.value || 0) - (top?.value || 0), null],
      ['day', 'ETF 단타', '레버리지·인버스 · 장중', 0.1, day?.value, todayRet(day), day?.today?.day],
      ['top5', '단일종목 top5', '매일 5종목 · 오전만', 0.5, top?.value, todayRet(top), top?.today?.day]
    ].filter((r) => Number.isFinite(r[4]));
    box.hidden = false;
    $('mix-bar').replaceChildren(...rows.map(([k, , , , v]) => { const i = el('i', 'mix-' + k); i.style.width = `${Math.max(0, v / equity * 100).toFixed(1)}%`; return i; }));
    $('mix-list').replaceChildren(...rows.map(([k, name, sub, goal, v, r, d]) => {
      const li = el('li', 'mix-go'); li.dataset.go = k; li.tabIndex = 0; li.setAttribute('role', 'button');
      const left = el('div', 'mix-name'); left.append(el('i', 'mix-dot mix-' + k), el('strong', '', name), el('small', '', sub));
      if (Number.isFinite(r)) left.lastChild.append(` · ${dayName(d)} `, el('b', tone(r), pct(r)));
      const right = el('div', 'mix-val'); right.append(el('strong', '', won(v)), el('small', '', `${Math.round(v / equity * 100)}% (목표 ${goal * 100}%)`));
      li.append(left, right); return li;
    }));
  }
  const go = (k) => {   // 누르면 그 몫의 화면으로
    document.querySelector(`#nav [data-tab="${k === 'core' ? 'holdings' : 'daytrade'}"]`)?.click();
    if (k !== 'core') document.querySelector(`.dt-view[data-view="${k === 'day' ? 'acct' : 'top5'}"]`)?.click();
  };
  $('mix-list').addEventListener('click', (e) => { const li = e.target.closest('[data-go]'); if (li) go(li.dataset.go); });
  $('mix-list').addEventListener('keydown', (e) => { const li = e.target.closest('[data-go]'); if (li && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); go(li.dataset.go); } });
  async function get(url) { try { const r = await fetch(url, { cache: 'no-store', headers: { Accept: 'application/json' } }); return r.ok ? await r.json() : null; } catch { return null; } }
  async function load() {
    if (document.hidden) return;
    const [d, f] = await Promise.all([get('/api/day-exec'), get('/api/focus')]);
    if (!d || !f) return;   // 한쪽만 받으면 주력이 부풀려 보이므로 이전 값을 그대로 둔다
    ready = true; day = part(d); top = part(f?.exec); render();
    window.Sleeves = Object.fromEntries([...(d?.held || []).map((h) => [h.code, 'day']), ...(f?.exec?.held || []).map((h) => [h.code, 'top5'])]);   // 보유 탭에서 단타·top5 표시
  }
  window.addEventListener('ai:equity', (e) => { equity = e.detail; render(); });
  load();
  setInterval(load, 30e3);
  document.addEventListener('visibilitychange', load);
})();
