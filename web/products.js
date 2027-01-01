'use strict';
// 보유 종목 설명(보유 탭에서 종목을 누르면 펼쳐짐). 정보용 — 수수료·분배금 같은 바뀌는 숫자는 넣지 않는다.
window.PRODUCTS = {
  '069500': { name: 'KODEX 200', what: '삼성자산운용 ETF. 코스피200(국내 대표 대형주 200종목)을 그대로 따라가요. 삼성전자·SK하이닉스 비중이 커요.',
    risk: '코스피200 대형주 흐름을 따라가요. 반도체 경기 영향이 커요.',
    tax: '국내 주식형이라 사고팔아 생긴 차익은 세금이 없어요(분배금은 15.4%).',
    role: '지금은 사지 않아요. 2026.12.28에 장타에서 뺐고, 내 수익률을 견줘 보는 기준으로만 써요.' },
  '360750': { name: 'TIGER 미국S&P500', what: '미래에셋자산운용 ETF. 미국 대표 500개 기업(S&P500)에 원화로 투자해요. 애플·마이크로소프트·엔비디아 비중이 커요.',
    risk: '환헤지를 안 해서 달러가 오르면 이득, 내리면 손해가 더해져요. 미국장이 밤에 움직여 다음 날 아침 가격에 반영돼요.',
    tax: '국내 상장 해외주식형이라 차익에 배당소득세 15.4%(실제 차익과 과표기준가 상승분 중 작은 쪽). 분배금도 과세되고, 외국에서 낸 세금은 공제돼요(일반 계좌 기준).',
    role: '장타 몫의 약 80%를 차지하는 중심 상품.' },
  '411060': { name: 'ACE KRX금현물', what: '한국투자신탁운용 ETF. 한국거래소에서 거래되는 금 현물 가격을 따라가요.',
    risk: '금은 이자가 없고 몇 년씩 내리기도 해요. 달러가 내려도 값이 줄고, 국내 금값이 국제 금값보다 비싸졌다가 꺼질 수 있어요.',
    tax: '차익에 배당소득세 15.4%(실제 차익과 과표기준가 상승분 중 작은 쪽, 일반 계좌 기준).',
    role: '장타 몫의 약 20%. S&P500이 크게 내릴 때 덜 흔들리려고 섞어요.' },
  '143850': { name: 'TIGER 미국S&P500선물(H)', what: '미래에셋자산운용 ETF. S&P500 선물을 따라가고, (H)는 환헤지라 환율 영향을 거의 받지 않아요.',
    risk: '선물을 분기마다(3·6·9·12월) 갈아타서 지수와 조금씩 차이가 나요(손해일 때도 이득일 때도 있어요).',
    tax: '차익에 배당소득세 15.4%(실제 차익과 과표기준가 상승분 중 작은 쪽). 분배금도 과세(일반 계좌 기준).',
    role: '예전 장타(반반 방식)에서 쓰던 종목이에요. 지금 목표 비중은 0%라 비중 조정 때 정리돼요.' },
  '122630': { name: 'KODEX 레버리지', what: '삼성자산운용 ETF. 코스피200의 하루 등락을 2배로 따라가요.',
    risk: '하루 기준 2배라, 오르내림을 반복하면 오래 들고 있으면 손실이 쌓일 수 있어요(음의 복리). 짧게 쓰는 상품이에요.',
    tax: '사고팔아 생긴 차익에 배당소득세 15.4%. 단, 실제 차익과 과표기준가 상승분 중 작은 쪽에만 붙어요(일반 계좌 기준).',
    role: '예전 ETF 단타 실험에서 쓰던 종목이에요. 지금은 사지 않아요.' },
  '114800': { name: 'KODEX 인버스', what: '삼성자산운용 ETF. 코스피200 선물지수의 하루 등락을 반대로(−1배) 따라가요. 시장이 내리면 올라요.',
    risk: '오래 들고 있으면 지수와 반대 방향 수익이 정확히 나오지 않아요. 짧게 쓰는 상품이에요.',
    tax: '사고팔아 생긴 차익에 배당소득세 15.4%. 단, 실제 차익과 과표기준가 상승분 중 작은 쪽에만 붙어요(일반 계좌 기준).',
    role: '예전 ETF 단타 실험에서 쓰던 종목이에요. 지금은 사지 않아요.' },
  '233740': { name: 'KODEX 코스닥150레버리지', what: '삼성자산운용 ETF. 코스닥150의 하루 등락을 2배로 따라가요.',
    risk: '코스닥은 코스피보다 크게 출렁이고, 2배라 더 커요. 오래 들고 있으면 손실이 쌓일 수 있어요.',
    tax: '사고팔아 생긴 차익에 배당소득세 15.4%. 단, 실제 차익과 과표기준가 상승분 중 작은 쪽에만 붙어요(일반 계좌 기준).',
    role: '예전 ETF 단타 실험에서 쓰던 종목이에요. 지금은 사지 않아요.' },
  '251340': { name: 'KODEX 코스닥150선물인버스', what: '삼성자산운용 ETF. 코스닥150 선물의 하루 등락을 반대로(−1배) 따라가요.',
    risk: '오래 들고 있으면 반대 방향 수익이 정확히 나오지 않아요.',
    tax: '사고팔아 생긴 차익에 배당소득세 15.4%. 단, 실제 차익과 과표기준가 상승분 중 작은 쪽에만 붙어요(일반 계좌 기준).',
    role: '예전 ETF 단타 실험에서 쓰던 종목이에요. 지금은 사지 않아요.' },
  '132030': {"name":"KODEX 골드선물(H)","what":"삼성자산운용 ETF. 금 선물 가격을 따라가고, (H)는 환헤지라 환율 영향을 거의 받지 않아요.","risk":"금값은 주식과 다르게 움직이지만 몇 년씩 오르지 않을 때도 있어요.","tax":"사고팔아 생긴 차익에 배당소득세 15.4%. 단, 실제 차익과 과표기준가 상승분 중 작은 쪽에만 붙어요(일반 계좌 기준).","role":"투자법 비교(가상)에서 쓰는 종목."},
  '214980': {"name":"KODEX 단기채권PLUS","what":"삼성자산운용 ETF. 만기가 짧은 국내 채권에 투자해 이자 정도의 수익을 노려요.","risk":"가격 변동은 작지만 수익도 작아요. 금리가 급히 오르면 잠깐 내릴 수 있어요.","tax":"이자 성격의 수익과 매매차익에 배당소득세 15.4%(차익은 실제 차익과 과표기준가 상승분 중 작은 쪽, 일반 계좌 기준).","role":"투자법 비교(가상)에서 쉬는 돈을 두는 곳."},
  '229200': {"name":"KODEX 코스닥150","what":"삼성자산운용 ETF. 코스닥 대표 150종목을 따라가요. 바이오·2차전지 같은 성장주 비중이 커요.","risk":"코스피보다 크게 출렁여요.","tax":"국내 주식형이라 사고팔아 생긴 차익은 세금이 없어요(분배금은 15.4%).","role":"투자법 비교(가상) 참고용."},
  '252670': {"name":"KODEX 200선물인버스2X","what":"삼성자산운용 ETF. 코스피200 선물의 하루 등락을 반대로 2배(−2배) 따라가요.","risk":"하루 기준이라 오래 들고 있으면 손실이 쌓일 수 있어요. 아주 위험한 단기용이에요.","tax":"사고팔아 생긴 차익에 배당소득세 15.4%. 단, 실제 차익과 과표기준가 상승분 중 작은 쪽에만 붙어요(일반 계좌 기준).","role":"참고용. 이 앱은 사지 않아요."},
  '261240': {"name":"KODEX 미국달러선물","what":"삼성자산운용 ETF. 원/달러 환율 선물을 따라가요. 달러가 오르면(원화 약세) 올라요.","risk":"달러 선물을 따라가서 환율 말고도 선물 교체 비용·수익 영향을 받아요. 장기 기대수익은 크지 않아요.","tax":"사고팔아 생긴 차익에 배당소득세 15.4%. 단, 실제 차익과 과표기준가 상승분 중 작은 쪽에만 붙어요(일반 계좌 기준).","role":"투자법 비교(가상)에서 쓰는 종목."},
  '379800': {"name":"KODEX 미국S&P500","what":"삼성자산운용 ETF. 미국 대표 500개 기업(S&P500)에 원화로 투자해요.","risk":"환헤지를 안 해서 환율 영향이 더해져요.","tax":"국내 상장 해외주식형이라 사고팔아 생긴 차익에 배당소득세 15.4%. 단, 실제 차익과 과표기준가 상승분 중 작은 쪽에만 붙어요(일반 계좌 기준).","role":"투자법 비교(가상)에서 쓰는 종목."},
  '379810': {"name":"KODEX 미국나스닥100","what":"삼성자산운용 ETF. 미국 나스닥 대형 100개 기업(기술주 중심)을 따라가요.","risk":"기술주에 몰려 있어 S&P500보다 크게 오르내려요. 환헤지를 안 해요.","tax":"국내 상장 해외주식형이라 사고팔아 생긴 차익에 배당소득세 15.4%. 단, 실제 차익과 과표기준가 상승분 중 작은 쪽에만 붙어요(일반 계좌 기준).","role":"투자법 비교(가상)·장타 후보 비교에서 쓰는 종목."},
  '381170': {"name":"TIGER 미국테크TOP10 INDXX","what":"미래에셋자산운용 ETF. 미국 대형 기술주 10개에 집중 투자해요.","risk":"10개 종목에 몰려 있어 한두 회사 소식에 크게 흔들려요. 환헤지를 안 해요.","tax":"국내 상장 해외주식형이라 사고팔아 생긴 차익에 배당소득세 15.4%. 단, 실제 차익과 과표기준가 상승분 중 작은 쪽에만 붙어요(일반 계좌 기준).","role":"장타 후보 비교(가상)에서 쓰는 종목."},
  '091160': {"name":"KODEX 반도체","what":"삼성자산운용 ETF. 국내 반도체 업종 종목들을 따라가요.","risk":"반도체 경기에 따라 크게 움직여요.","tax":"국내 주식형이라 사고팔아 생긴 차익은 세금이 없어요(분배금은 15.4%).","role":"산업 흐름·투자법 비교(가상) 참고용."},
  '091170': {"name":"KODEX 은행","what":"삼성자산운용 ETF. 국내 은행주들을 따라가요.","risk":"금리·경기 영향을 많이 받아요.","tax":"국내 주식형이라 사고팔아 생긴 차익은 세금이 없어요(분배금은 15.4%).","role":"산업 흐름·투자법 비교(가상) 참고용."},
  '091180': {"name":"KODEX 자동차","what":"삼성자산운용 ETF. 국내 자동차·부품 종목들을 따라가요.","risk":"수출·환율·관세 영향을 많이 받아요.","tax":"국내 주식형이라 사고팔아 생긴 차익은 세금이 없어요(분배금은 15.4%).","role":"산업 흐름·투자법 비교(가상) 참고용."},
};

// 종목이 보이는 곳 어디서든(data-code가 붙은 줄) 누르면 설명 시트를 띄운다
(() => {
  let sheet;
  const ETF = /^(KODEX|TIGER|ACE|RISE|KBSTAR|SOL|HANARO|KOSEF|KIWOOM|ARIRANG|PLUS|TIMEFOLIO|WON|1Q)\b/i;
  function open(code, name) {
    const p = window.PRODUCTS[code];
    if (!sheet) {
      sheet = document.createElement('dialog'); sheet.className = 'pi-sheet';
      sheet.addEventListener('click', (e) => { if (e.target === sheet || e.target.closest('.pi-close')) sheet.close(); });
      document.body.append(sheet);
    }
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const stock = !p && !ETF.test(name || '');
    const rows = p ? [['어떤 상품', p.what], ['주의할 점', p.risk], ['세금', p.tax], ['이 앱에서', p.role]] : ETF.test(name || '') ? [['어떤 상품', '국내 상장 ETF예요. 이 종목의 자세한 설명은 아직 준비 중이에요.']]
      : [...(window.PickWhy?.[code] ? [[`모닝 브리프가 고른 이유 (${window.PickWhy.day})`, window.PickWhy[code]]] : []),
        ['세금', '팔 때 증권거래세가 붙어요. 소액주주는 장내 매매 차익에 양도세가 없어요(배당은 15.4%).'],
        ...(!(window.Sleeves?.[code] || UI.focus?.book?.names?.[code] || window.PickWhy?.[code]) ? [] : [['이 앱에서', window.Sleeves?.[code] === 'direct' ? '내가 직접 산 종목이에요. 자동 매매가 팔지 않아요.' : '단타가 하루 안에 짧게 사고파는 종목이에요.']])];
    sheet.innerHTML = `<div class="pi-card"><div class="pi-head"><div><strong>${esc(p?.name || name || code)}</strong><span>${esc(code)}</span></div><button type="button" class="pi-close" aria-label="닫기">✕</button></div>`
      + (stock ? '<div class="co-box"><p class="co-empty">이 회사 소식을 불러오는 중이에요…</p></div>' : '')
      + rows.map(([k, v]) => `<p class="pi-line"><b>${esc(k)}</b>${esc(v)}</p>`).join('')
      + '<p class="pi-note">참고용 요약이에요. 투자 전에는 공시나 투자설명서를 확인하세요.</p></div>';
    if (!sheet.open) sheet.showModal();
    sheet.scrollTop = 0;
    if (stock) company(code, sheet.querySelector('.co-box'));
  }
  // 회사 소식(/api/company): 호재 → 악재 → 수급 → 그 밖의 소식. 분류는 AI(없으면 제목 낱말), 원문은 눌러서 본다
  async function company(code, box) {
    const { el, pct } = UI;
    let j;
    try { j = await UI.call('/api/company?code=' + encodeURIComponent(code)); } catch (e) { box.replaceChildren(el('p', 'co-empty', e.status === 404 ? '회사 소식은 폰 앱에서 볼 수 있어요.' : '회사 소식을 받지 못했어요. 잠시 뒤 다시 눌러 주세요.')); return; }
    const c = j.info, k = j.pick, out = [], when = (t) => (t || '').slice(5).replace('-', '.');
    const list = (items) => { const ul = el('ul', 'co-list'); for (const i of items) { const li = el('li'), a = el('a', '', i.title); if (/^https:\/\//.test(i.link || '')) { a.href = i.link; a.target = '_blank'; a.rel = 'noopener'; }
      if (i.note || i.body) a.append(el('em', '', i.note || i.body)); a.append(el('small', '', `${i.src} · ${when(i.at)}${i.target ? ` · 목표가 ${UI.num(i.target)}원` : ''}`)); li.append(a); ul.append(li); } return ul; };
    const head = (t, cls, sub) => { const h = el('h3', 'co-h ' + cls, t); if (sub) h.append(el('small', '', sub)); return h; };
    // 브리프가 고른 종목이면 AI가 쓴 한 줄 설명을 붙인다
    const same = (i) => `${i.title}|${i.at}`, mine = new Set([...(k?.good || []), ...(k?.bad || [])].flatMap((i) => [i.link, same(i)]));   // 같은 공시가 다른 주소로 또 오기도 한다
    const all = (c?.items || []).filter((i) => !mine.has(i.link) && !mine.has(same(i))), good = [...(k?.good || []), ...all.filter((i) => i.k > 0)], bad = [...(k?.bad || []), ...all.filter((i) => i.k < 0)], etc = all.filter((i) => !i.k);
    const s = c?.stat || k?.stat;
    if (!c && !k) { box.replaceChildren(el('p', 'co-empty', '이 회사 소식은 아직 모으지 않아요. 시가총액 1조 원이 넘는 회사만 모아요.')); return; }
    const span = c ? `${when(c.since)}부터` : '';
    out.push(head(`호재 ${good.length}건`, 'good', span), good.length ? list(good.slice(0, 6)) : el('p', 'co-empty', c && !c.newsOk ? '뉴스를 받지 못해 확인하지 못했어요.' : '최근에 나온 뚜렷한 호재가 없어요.'));
    if (bad.length) out.push(head(`조심할 소식 ${bad.length}건`, 'bad'), list(bad.slice(0, 5)));
    if (s) {
      const g = el('div', 'co-stat'), eok = (v) => Number.isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${UI.num(Math.abs(v))}억` : '—', st = (t, v, x) => { const d = el('div', 'fx-stat'); d.append(el('span', '', t), el('strong', UI.tone(x), v)); return d; };
      g.append(st('하루 등락', pct(s.d1 / 100), s.d1), st('외국인', eok(s.frg), s.frg), st('기관', eok(s.inst), s.inst), st('5일 등락', pct(s.d5 / 100), s.d5), st('외국인 5일', eok(s.frg5), s.frg5), st('기관 5일', eok(s.inst5), s.inst5));
      out.push(head('누가 사고 있나', 'etc', `${when(s.day)} 마감 기준`), g);
    }
    if (etc.length) { const d = el('details', 'fx-more'); d.append(el('summary', '', `그 밖의 소식 ${etc.length}건`), list(etc.slice(0, 12))); out.push(d); }
    const word = (c?.items || []).some((i) => i.k && i.by === 'word');
    out.push(el('p', 'pi-note', `${word ? '호재·악재는 제목의 낱말로 나눈 것이라 틀릴 수 있어요.' : '호재·악재는 AI가 나눈 것이라 틀릴 수 있어요.'}${c ? ` 소식은 ${new Date(Date.parse(c.at) + 9 * 3600e3).toISOString().slice(5, 16).replace('-', '.').replace('T', ' ')}에 모았어요.` : ''}`));
    if (box.isConnected) box.replaceChildren(...out);
  }
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-code]');
    if (!t || (e.target.closest('button, a, input, select') && !e.target.closest('[data-code] .pi-hint'))) return;
    open(t.dataset.code, t.dataset.name);
  });
  document.addEventListener('keydown', (e) => { const t = e.target.closest?.('[data-code][role=button]'); if (t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(t.dataset.code, t.dataset.name); } });
  window.ProductSheet = { open };
})();
