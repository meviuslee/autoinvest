// 누르는 맛: 반짝임, 효과음, 진동. 주문 확인·긴급정지처럼 신중해야 하는 버튼에는 넣지 않는다.
(() => {
  'use strict';
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let on = false, ctx = null;
  try { on = localStorage.getItem('fx-sound') === '1'; } catch { /* 저장이 막힌 환경 */ }
  // [주파수, 시작(초), 길이(초)]. 소리 파일 없이 그 자리에서 만든다
  const NOTES = { tap: [[620, 0, .05]], nav: [[440, 0, .05], [660, .05, .07]], coin: [[988, 0, .07], [1319, .07, .22]], hop: [[380, 0, .07], [720, .06, .1]], open: [[523, 0, .1], [659, .1, .1], [784, .2, .1], [1047, .3, .32]], wear: [[784, 0, .07], [988, .07, .12]] };
  function sound(name) {
    if (!on) return;
    try {
      ctx ||= new AudioContext(); if (ctx.state === 'suspended') ctx.resume();
      for (const [f, at, len] of NOTES[name] || NOTES.tap) {
        const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + at;
        o.type = 'triangle'; o.frequency.value = f; g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(.09, t + .008); g.gain.exponentialRampToValueAtTime(.0001, t + len);
        o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + len + .02);
      }
    } catch { /* 소리를 못 내는 기기 */ }
  }
  function mute(v) { on = v; try { localStorage.setItem('fx-sound', v ? '1' : '0'); } catch { /* 저장이 막힌 환경 */ } if (v) sound('coin'); }
  // kind: star(기본) · heart · coin. 열린 창 안에서 누르면 창 위에 그린다(창이 화면 맨 위 층이라서)
  function burst(x, y, { n = 7, kind = 'star', far = 34 } = {}) {
    if (calm.matches) return;
    const box = document.createElement('div'); box.className = 'fx-burst'; box.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < n; i++) {
      const p = document.createElement('i'), a = Math.PI * 2 * i / n + Math.random() * .5, d = far * (.7 + Math.random() * .6);
      p.className = kind; p.style.left = `${x}px`; p.style.top = `${y}px`;
      p.style.setProperty('--x', `${Math.cos(a) * d}px`); p.style.setProperty('--y', `${Math.sin(a) * d}px`); box.append(p);
    }
    (document.querySelector('dialog[open]') || document.body).append(box); setTimeout(() => box.remove(), 700);
  }
  const mid = (node) => { const r = node.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
  document.addEventListener('click', (e) => {
    if (!e.isTrusted) return;   // 코드가 누른 것(탭 이동 등)에는 두 번 울리지 않게
    const b = e.target.closest('button, summary, .tappable, .mix-go, input[type="checkbox"]');
    if (!b || b.disabled || b.closest('.emergency, #confirm, .ask, #login') || b.dataset.fx === 'own') return;
    const nav = b.closest('.bottom-nav'), [x, y] = e.clientX || e.clientY ? [e.clientX, e.clientY] : mid(b);
    burst(x, y, nav ? { n: 6, far: 26 } : {}); sound(nav ? 'nav' : 'tap'); navigator.vibrate?.(8);
    if (nav && !calm.matches) (b.querySelector('.nav-devil') || b.querySelector('svg'))?.animate([{ translate: '0 0' }, { translate: '0 -7px' }, { translate: '0 0' }], { duration: 300, easing: 'ease-out' });
  }, true);
  window.FX = { sound, mute, burst, mid, get on() { return on; } };
})();
