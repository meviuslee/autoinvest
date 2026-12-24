'use strict';
// 화면 테마: system(기기 설정) / light / dark. CSS의 prefers-color-scheme 미디어 규칙을 켜고 끄는 방식이라 CSS를 따로 두지 않는다.
(() => {
  const KEY = 'ai-theme', orig = new WeakMap();
  let mem = null;   // 저장소가 막혀도 이번 화면에선 고른 값을 지킨다
  const get = () => { if (mem) return mem; try { return localStorage.getItem(KEY) || 'system'; } catch { return 'system'; } };
  function apply(mode = get()) {
    for (const sheet of document.styleSheets) {
      let rules; try { rules = sheet.cssRules; } catch { continue; }
      for (const r of rules) {
        if (!r.media) continue;
        if (!orig.has(r)) orig.set(r, r.media.mediaText);
        const text = orig.get(r);
        if (!/prefers-color-scheme:\s*dark/.test(text)) continue;
        r.media.mediaText = mode === 'dark' ? 'all' : mode === 'light' ? 'not all' : text;
      }
    }
    document.documentElement.style.colorScheme = mode === 'system' ? '' : mode;
  }
  function set(mode) { mem = mode; try { localStorage.setItem(KEY, mode); } catch {} apply(mode); }
  window.Theme = { get, set, apply };
  apply();
  document.addEventListener('DOMContentLoaded', () => {
    apply();
    const box = document.getElementById('theme-switch');
    if (!box) return;
    const sync = () => { for (const b of box.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.theme === get())); };
    box.addEventListener('click', (e) => { const b = e.target.closest('button[data-theme]'); if (b) { set(b.dataset.theme); sync(); } });
    sync();
  });
  addEventListener('load', () => apply());
})();
