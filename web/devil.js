'use strict';
// 꼬마 마왕 마스코트. mood: happy(상승) / calm(보합) / cry(하락) / sleep(장 마감) / worry(정지·손실 한도 근접)
(() => {
  const INK = '#4a1606';
  const eyes = {
    happy: `<path d="M20 33q4-5 8 0M36 33q4-5 8 0" fill="none" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/>`,
    calm: `<circle cx="24" cy="33" r="3" fill="${INK}"/><circle cx="40" cy="33" r="3" fill="${INK}"/><circle cx="25" cy="32" r="1" fill="#fff"/><circle cx="41" cy="32" r="1" fill="#fff"/>`,
    cry: `<path d="M20 31q4 4 8 0M36 31q4 4 8 0" fill="none" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/>`
      + `<path class="dv-tear" d="M23 36q-2.5 4 0 6q2.5-2 0-6z" fill="#6fc3ff"/><path class="dv-tear dv-tear2" d="M41 36q-2.5 4 0 6q2.5-2 0-6z" fill="#6fc3ff"/>`,
    sleep: `<path d="M20 34h8M36 34h8" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/><text class="dv-z" x="48" y="14" font-size="11" font-weight="800" fill="#8a7bd8">z</text>`,
    worry: `<circle cx="24" cy="34" r="3" fill="${INK}"/><circle cx="40" cy="34" r="3" fill="${INK}"/><path d="M19 27l8 3M45 27l-8 3" stroke="${INK}" stroke-width="2.2" stroke-linecap="round"/>`,
  };
  const mouth = {
    happy: `<path d="M24 42q8 9 16 0z" fill="${INK}"/><path d="M27 42.5l2 3l2-3z" fill="#fff"/>`,
    calm: `<path d="M27 44q5 4 10 0" fill="none" stroke="${INK}" stroke-width="2.4" stroke-linecap="round"/>`,
    cry: `<path d="M26 47q6-6 12 0" fill="none" stroke="${INK}" stroke-width="2.4" stroke-linecap="round"/>`,
    sleep: `<ellipse cx="32" cy="45" rx="2.6" ry="2" fill="${INK}"/>`,
    worry: `<path d="M25 46q3.5-3 7 0t7 0" fill="none" stroke="${INK}" stroke-width="2.2" stroke-linecap="round"/>`,
  };
  function svg(mood = 'calm', label = '') {
    const m = eyes[mood] ? mood : 'calm';
    return `<svg class="devil dv-${m}" viewBox="0 0 64 64" role="img" aria-label="${label || '마왕'}">`
      + `<path d="M15 22C10 14 11 7 16 2c1 8 5 12 9 14zM49 22c5-8 4-15-1-20c-1 8-5 12-9 14z" fill="#d1262d" stroke="${INK}" stroke-width="2" stroke-linejoin="round"/>`
      + `<circle cx="32" cy="36" r="23" fill="#f2443f" stroke="${INK}" stroke-width="2.4"/>`
      + `<ellipse cx="25" cy="25" rx="7" ry="4" fill="#fff" opacity=".28"/>`
      + `<ellipse cx="17" cy="42" rx="4" ry="2.6" fill="#ff9aa8" opacity=".8"/><ellipse cx="47" cy="42" rx="4" ry="2.6" fill="#ff9aa8" opacity=".8"/>`
      + eyes[m] + mouth[m] + '</svg>';
  }
  window.Devil = { svg };
})();
