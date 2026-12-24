// 홈의 '시장 게이트 (드라이런)' 카드. 폰 엔진의 /api/gate를 1분마다 읽는다. 실제 주문과는 관계없다.
(() => {
  'use strict';
  const box = document.getElementById('gate-card');
  if (!box) return;
  const $ = (id) => document.getElementById(id);
  const pct = (v) => Number.isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(1)}%` : '—';
  const md = (d) => d ? `${+d.slice(4, 6)}/${+d.slice(6)}` : '—';
  async function load() {
    if (document.hidden) return;
    try {
      const r = await fetch('/api/gate', { cache: 'no-store', headers: { Accept: 'application/json' } });
      if (!r.ok) { box.hidden = r.status === 404; return; }
      render(await r.json());
    } catch { /* 다음 차례에 */ }
  }
  function render(v) {
    box.hidden = false;
    const g = v.gate, b = v.book, p = v.progress;
    const state = $('gate-state');
    if (!g) {
      state.textContent = '준비 중'; state.className = 'tag';
      $('gate-note').textContent = `전 종목 일봉을 받는 중이에요 (${p.done.toLocaleString()} / ${p.total.toLocaleString()}). 장 마감 뒤나 장 전에만 받아요. 처음 한 번은 약 30MB라 와이파이를 권해요.`;
      $('gate-facts').hidden = true;
      return;
    }
    state.textContent = g.block ? '위험 · 현금' : g.top || g.weak ? '주의 · 보유' : '양호 · 보유';
    state.className = 'tag ' + (g.block ? 'loss' : g.top || g.weak ? '' : 'gain');
    const reasons = [g.weak && '오르는 종목이 적음', g.top && '고점 신호(분배일이 많음)', g.ftd && '바닥 확인 신호'].filter(Boolean);
    $('gate-note').textContent = `${md(g.day)} 마감 기준. ${reasons.length ? reasons.join(' · ') : '특이 신호 없음'}. '위험'이면 KODEX 200 대신 현금을 든다고 치고 계산해요. 주문은 내지 않아요.`;
    $('gate-facts').hidden = false;
    $('gate-breadth').textContent = g.breadth == null ? '—' : `${g.breadth} (${g.count}종목)`;
    $('gate-dist').textContent = `${g.dist}일 / 25일${g.below50 ? ' · 50일선 아래' : ''}`;
    const c = b?.curve || [], last = c.at(-1);
    if (last) {
      $('gate-book').textContent = pct(last[1] / b.startCash - 1);
      $('gate-hold').textContent = pct(last[2] / b.startCash - 1);
      $('gate-since').textContent = `${md(b.start)}부터 · 전환 ${b.switches}회 · 다음 날 ${b.next === 'cash' ? '현금' : 'KODEX 200'}`;
    }
  }
  load();
  setInterval(load, 60e3);
  document.addEventListener('visibilitychange', load);
})();
