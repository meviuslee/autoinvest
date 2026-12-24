// 설정 탭의 '알림' 카드: 종류별로 폰 알림을 켜고 끈다. 오류·멈춤 알림은 목록에 없고 늘 울린다.
(() => {
  'use strict';
  const box = document.getElementById('al-card');
  if (!box) return;
  const list = document.getElementById('al-list');
  const PHONE = location.host === 'appassets.androidplatform.net';

  async function call(body) {
    const opt = { cache: 'no-store', headers: { Accept: 'application/json' } };
    if (body) {
      const json = JSON.stringify(body);
      Object.assign(opt, { method: 'POST', body: PHONE ? undefined : json });
      Object.assign(opt.headers, { 'Content-Type': 'application/json', 'X-AutoInvest': '1' });
      if (PHONE) opt.headers['x-autoinvest-body'] = encodeURIComponent(json);
    }
    const r = await fetch('/api/alerts', opt);
    if (!r.ok) throw new Error(r.status);
    return r.json();
  }

  function render(v) {
    box.hidden = false;
    document.getElementById('al-error').hidden = true;
    list.replaceChildren(...v.kinds.map((k) => {
      const row = document.createElement('label'); row.className = 'al-row';
      const name = document.createElement('span'); name.textContent = k.name;
      const sw = document.createElement('input'); sw.type = 'checkbox'; sw.role = 'switch'; sw.checked = k.on;
      sw.addEventListener('change', async () => {
        const all = [...list.querySelectorAll('input')];
        all.forEach((x) => { x.disabled = true; });   // 저장 중엔 다른 스위치도 잠가 응답 순서가 뒤섞이지 않게
        try { render(await call({ id: k.id, on: sw.checked })); }
        catch { sw.checked = !sw.checked; all.forEach((x) => { x.disabled = false; }); document.getElementById('al-error').hidden = false; }
      });
      row.append(name, sw);
      return row;
    }));
  }

  call().then(render).catch(() => { box.hidden = true; });
})();
