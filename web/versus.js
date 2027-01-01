// 홈의 '장타 · 단타 비교' 카드. 계산은 server/versus.js(실제 기록만).
(() => {
  'use strict';
  const box = document.getElementById('bench-facts');
  if (!box) return;
  const { el, pct, swon, tone } = UI, $ = (id) => document.getElementById(id);
  // 막대 둘: 같은 눈금으로 0에서 오른쪽(+)·왼쪽(−)
  function pair(rows) {
    const lo = Math.max(0, ...rows.map((r) => -r[1])), hi = Math.max(0, ...rows.map((r) => r[1])), span = lo + hi || 1, zero = lo / span * 100;
    return rows.map(([name, v, text, cls]) => {
      const d = el('div', 'vs-row'), track = el('span', 'vs-track'), bar = el('i', cls), w = Math.max(1.5, Math.abs(v) / span * 100);
      bar.style.width = `${Math.min(w, 100)}%`; bar.style.left = `${v >= 0 ? Math.min(zero, 98.5) : Math.max(0, zero - w)}%`; track.append(bar);
      d.append(el('span', '', name), track, el('b', tone(v), text)); return d;
    });
  }
  function block(title, rows, say, good) { const d = el('div', 'vs-q'); d.append(el('h3', '', title), ...pair(rows)); if (say) d.append(el('p', `vs-say${good ? ' good' : ''}`, say)); return d; }
  const p = (x) => `${(Math.abs(x) * 100).toFixed(2)}%p`;
  function render(v) {
    $('bench-since').textContent = v ? `${v.since.slice(5).replace('-', '.')}부터` : '';
    if (!v || !v.days) { box.replaceChildren(); $('bench-verdict').textContent = v ? '기록을 쌓기 시작했어요. 다음 거래일부터 비교가 보여요.' : '장이 열린 날 기록이 쌓이면 비교가 보여요.'; return; }
    const near = (x) => Math.abs(x) < 5e-5, g1 = v.mine - v.sp, out = [];
    out.push(block('1. 단타를 섞은 게 이득일까?', [['내 계좌', v.mine, pct(v.mine), 'day'], ['전부 S&P500이면', v.sp, pct(v.sp), 'long']],
      near(g1) ? '거의 같아요' : `내 계좌가 약 ${UI.won(Math.abs(v.gap))} ${v.gap > 0 ? '더 벌었어요' : '덜 벌었어요'}`, v.gap > 0));
    if (v.top5 != null) {
      const g2 = v.top5 - v.k200;
      out.push(block('2. 종목을 잘 골랐을까?', [['단타', v.top5, pct(v.top5), 'day'], ['KODEX 200', v.k200, pct(v.k200), 'base']], near(g2) ? '국내 시장과 거의 같아요' : `국내 시장보다 ${p(g2)} ${g2 > 0 ? '앞섰어요' : '뒤졌어요'}`, g2 > 0));
      out.push(block('3. 그 돈을 S&P500에 넣었다면?', [['단타 손익', v.won, swon(v.won), 'day'], ['S&P500이면', v.alt, swon(v.alt), 'long']], '', false));
    }
    box.replaceChildren(...out);
    $('bench-verdict').textContent = v.days < 60 ? `아직 ${v.days}거래일이에요. 60일쯤 쌓여야 믿을 만해요.` : `${v.days}거래일 동안의 기록이에요.`;
    $('bench-verdict').className = v.days < 60 ? 'vs-note' : 'muted small';
  }
  window.addEventListener('ai:versus', (e) => render(e.detail));
})();
