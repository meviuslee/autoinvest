// 게임처럼 보이는 층: 홈의 마왕 무대(레벨·체력), 오늘의 작전, 화면마다 소품 든 마왕, 전체 메뉴, 단타 전적.
// 숫자는 모두 실제 기록에서만 나온다. 레벨은 거래일 수로만 오른다(수익·매매 횟수로 올리면 무리한 매매를 부추긴다).
(() => {
  'use strict';
  const { el, swon, pct, tone, today, mins } = UI, $ = (id) => document.getElementById(id);
  const go = (tab) => document.querySelector(`#nav [data-tab="${tab}"]`)?.click();
  const face = (box, mood, gear = '', label = '') => { box.innerHTML = Devil.svg(mood, label, gear); return box; };
  let state = null, fills = [], reports = null, mood = { mood: 'sleep', say: '' }, cheer = null, known = null;

  // ---- 꾸미기: 하루에 한 번 상자를 열면 아직 없는 것 하나가 나온다. 매매와는 아무 상관이 없다 ----
  const ITEMS = { santa: ['산타 모자', 'head'], flower: ['꽃 화관', 'head'], cap: ['학사모', 'head'], helmet: ['안전모', 'head'], band: ['번개 머리띠', 'head'], crown: ['황금 왕관', 'head'], glasses: ['박사 안경', 'face'], shades: ['선글라스', 'face'], stache: ['콧수염', 'face'],
    blade: ['용사의 검', 'hand'], wand: ['별 지팡이', 'hand'], scope: ['망원경', 'hand'], scroll: ['비밀 두루마리', 'hand'], bow: ['나비넥타이', 'neck'], scarf: ['초록 목도리', 'neck'], cape: ['보라 망토', 'back'], wings: ['천사 날개', 'back'], chest: ['보물 상자', 'floor'] };
  const bag = (() => { try { const b = JSON.parse(localStorage.getItem('gm-bag')) || {}, ok = (a) => (Array.isArray(a) ? a.filter((k) => Object.hasOwn(ITEMS, k)) : []); return { day: b.day || '', own: ok(b.own), wear: ok(b.wear) }; } catch { return { day: '', own: [], wear: [] }; } })();
  const keep = () => { try { localStorage.setItem('gm-bag', JSON.stringify(bag)); } catch { /* 저장이 막힌 환경 */ } };
  const atTop = () => state?.drawdown === 0 && tradingDays() > 1;   // 계좌가 가장 클 때는 모자를 안 썼으면 왕관을 씌운다
  const gear = () => (atTop() && !bag.wear.some((k) => ITEMS[k][1] === 'head') ? [...bag.wear, 'crown'] : bag.wear);
  function wear(k) { bag.wear = bag.wear.includes(k) ? bag.wear.filter((w) => w !== k) : [...bag.wear.filter((w) => ITEMS[w][1] !== ITEMS[k][1]), k]; keep(); stage(); }
  const fresh = () => bag.day !== today();
  const LUCK = ['오늘은 물을 자주 마시면 좋은 날', '오늘의 행운 색은 민트', '점심은 든든하게 먹기!', '스트레칭 한 번이면 마왕도 기뻐해', '오늘 앱은 세 번만 봐도 충분해', '일찍 자면 내일 더 힘이 나'];
  function drawBox() {
    const b = $('gm-box'), f = fresh(); b.classList.toggle('fresh', f); b.setAttribute('aria-label', f ? '오늘의 보물 상자 열기' : '마왕 옷장 열기');
    if (b.dataset.f !== String(f)) { b.dataset.f = f; b.innerHTML = `${CHEST(!f)}<span>${f ? '오늘의 상자' : '옷장'}</span>`; }
    const s = $('gm-sound'); s.textContent = FX.on ? '🔊' : '🔇'; s.setAttribute('aria-label', FX.on ? '효과음 끄기' : '효과음 켜기');
  }
  const CHEST = (open) => `<svg viewBox="0 0 64 56" aria-hidden="true"><g stroke="#2a0c05" stroke-width="3" stroke-linejoin="round">${open ? '<path d="M8 22 L12 4 H52 L56 22 Z" fill="#8a5424"/><path d="M10 26 q8 -12 16 -4 q6 -10 14 0 q8 -8 14 4 z" fill="#ffd84d"/>' : '<path d="M6 26 Q6 8 22 8 H42 Q58 8 58 26 Z" fill="#b8742c"/>'}<rect x="6" y="25" width="52" height="27" rx="4" fill="#d08a38"/><path d="M16 26 V51M48 26 V51" stroke="#8a5424"/><rect x="26" y="21" width="12" height="14" rx="3" fill="#ffc933"/></g></svg>`;
  function openBox() {
    if (!fresh()) return closet();
    const left = Object.keys(ITEMS).filter((k) => !bag.own.includes(k)), k = left[Math.floor(Math.random() * left.length)];
    bag.day = today(); if (k) bag.own = [...bag.own, k]; keep(); drawBox();
    const show = el('div', 'gm-open'), text = el('p', 'gm-got', k ? `${ITEMS[k][0]}${josa(ITEMS[k][0])} 얻었어!` : LUCK[new Date().getDate() % LUCK.length]), row = el('div', 'gm-links');
    show.append(face(el('span', 'gm-hero'), 'happy', k ? [k] : gear()));
    const put = el('button', '', k ? '바로 입히기' : '옷장 보기'), later = el('button', '', k ? '옷장 보기' : '닫기'); put.type = later.type = 'button';
    put.onclick = () => { if (k && !bag.wear.includes(k)) wear(k); FX.sound('wear'); closet(); }; later.onclick = () => (k ? closet() : sheet.close()); row.append(put, later);
    open('오늘의 보물 상자', show, text, el('p', 'gm-sub', k ? `모은 꾸미기 ${bag.own.length}/${Object.keys(ITEMS).length} · 내일 또 열 수 있어요` : '꾸미기를 다 모아서 오늘의 한마디가 나왔어요'), row);
    FX.sound('open'); requestAnimationFrame(() => { const at = FX.mid(show); FX.burst(...at, { n: 16, kind: 'coin', far: 110 }); FX.burst(...at, { n: 12, far: 80 }); });
  }
  const josa = (w) => ((w.charCodeAt(w.length - 1) - 0xac00) % 28 ? '을' : '를');
  function closet() {
    const top = el('div', 'gm-stage tall'), grid = el('div', 'gm-items'), me = face(el('span', 'gm-hero'), 'happy', gear(), '꾸민 마왕'), n = el('h3', 'gm-h', `꾸미기 ${bag.own.length}/${Object.keys(ITEMS).length}`);
    top.append(me);
    for (const [k, [name]] of Object.entries(ITEMS).sort((a, b) => bag.own.includes(b[0]) - bag.own.includes(a[0]))) {
      const got = bag.own.includes(k), b = el('button', got ? '' : 'lock'); b.type = 'button'; b.disabled = !got;
      if (got) { b.setAttribute('aria-pressed', String(bag.wear.includes(k))); b.append(face(el('span'), 'calm', k)); b.onclick = () => { wear(k); FX.sound('wear'); face(me, 'happy', gear(), '꾸민 마왕'); for (const o of grid.children) if (o.dataset.k) o.setAttribute('aria-pressed', String(bag.wear.includes(o.dataset.k))); }; b.dataset.k = k; } else b.append(el('i', '', '?'));
      b.append(el('small', '', got ? name : '아직 없음')); grid.append(b);
    }
    open('마왕 옷장', top, n, grid, el('p', 'fine', '홈의 보물 상자를 하루에 한 번 열면 새 꾸미기가 하나씩 나와요. 매매 결과와는 상관없어요.'));
  }
  $('gm-box').addEventListener('click', openBox);
  $('gm-sound').addEventListener('click', () => { FX.mute(!FX.on); drawBox(); });

  // ---- 레벨·체력 ----
  const PER = 5, BOSS = '2027-01-22';
  const TITLES = ['알에서 나온 마왕', '견습 마왕', '꼬마 마왕', '골목 마왕', '동네 마왕', '마을 마왕', '성문지기 마왕', '성주 마왕', '대마왕', '투자마왕'];
  const tradingDays = () => new Set((state?.equityHistory || []).map((p) => p.date).filter((d) => new Date(`${d}T00:00:00Z`).getUTCDay() % 6)).size;
  function status() {
    const days = tradingDays(), lv = 1 + Math.floor(days / PER), dd = state?.drawdown, max = state?.maxDrawdown;
    return { days, lv, title: TITLES[Math.min(lv, TITLES.length) - 1], xp: days % PER, hp: Number.isFinite(dd) && max > 0 ? Math.max(0, Math.min(1, 1 + dd / max)) : null };
  }
  const hpText = (hp) => (hp === null ? '—' : `${Math.round(hp * 100)}%`);
  function bar(node, v) { node.style.width = `${Math.round(v * 100)}%`; node.className = v > 0.5 ? '' : v > 0.25 ? 'warn' : 'danger'; }
  function stage() {
    if (!state) return;
    const s = status(), m = cheer || mood, box = $('mascot-face'), g = gear(), key = m.mood + g;
    drawBox();
    if (box.dataset.key !== key) { face(box, m.mood, g); box.dataset.key = key; }
    if ($('mascot-say').textContent !== m.say) $('mascot-say').textContent = m.say;
    $('mascot-say').hidden = !m.say;
    $('gm-lv').textContent = `Lv.${s.lv}`; $('gm-title').textContent = s.title;
    bar($('gm-hp'), s.hp ?? 0); $('gm-hp-t').textContent = hpText(s.hp);
    $('gm-xp').style.width = `${s.xp / PER * 100}%`; $('gm-xp-t').textContent = `${s.xp}/${PER}일`;
    if (level === null) try { level = +localStorage.getItem('gm-lv') || 0; } catch { level = 0; }
    const old = level; level = s.lv;
    if (old !== s.lv) try { localStorage.setItem('gm-lv', s.lv); } catch { /* 저장이 막힌 환경 */ }
    if (old && s.lv > old) say('happy', `레벨 업! 이제 Lv.${s.lv} ${s.title}이야`, true);
  }
  let cheerT, level = null;
  function say(m, text, coins = false) {
    cheer = { mood: m, say: text }; clearTimeout(cheerT); cheerT = setTimeout(() => { cheer = null; stage(); }, coins ? 12e3 : 5e3);
    stage(); if (coins) shower();
  }
  let coinT;
  function shower() {
    FX.sound('coin');
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const list = Array.from({ length: 12 }, (_, i) => { const c = el('i'); c.style.left = `${6 + i * 7.6}%`; c.style.animationDelay = `${(i * 137 % 60) / 100}s`; return c; });
    $('gm-coins').replaceChildren(...list); clearTimeout(coinT); coinT = setTimeout(() => $('gm-coins').replaceChildren(), 2400);
  }
  const LINES = ['간지러워! 그래도 규칙은 지킬 거야.', '욕심은 내가 대신 낼게. 넌 푹 쉬어.', '한 번에 크게보다 꾸준히 오래!', '내 동전은 아직 모의 동전이야.', '손절은 지는 게 아니라 체력을 아끼는 거래.', '사는 것보다 기다리는 게 더 어려워.'];
  let line = 0, combo = 0, comboT;
  $('mascot-face').addEventListener('click', () => {
    const b = $('mascot-face'), [x, y] = FX.mid(b), dizzy = ++combo % 10 === 0; clearTimeout(comboT); comboT = setTimeout(() => { combo = 0; }, 900);
    b.classList.remove('hop', 'spin'); void b.offsetWidth; b.classList.add(dizzy ? 'spin' : 'hop');
    FX.burst(x, y, dizzy ? { n: 14, kind: 'coin', far: 90 } : { n: 8, kind: 'heart', far: 62 }); FX.sound(dizzy ? 'coin' : 'hop'); navigator.vibrate?.(dizzy ? 30 : 10);
    if (dizzy) say('worry', '어질어질… 열 번이나 눌렀어!');
    else if (combo > 2) say('happy', `${combo}번 연속! ${combo > 6 ? '그만그만!' : '으하하!'}`);
    else say(mood.mood === 'cry' || mood.mood === 'worry' ? mood.mood : 'happy', LINES[line++ % LINES.length]);
  });

  // ---- 오늘의 작전 ----
  function quests() {
    const day = today(), m = mins(), x = UI.focus?.exec, b = window.Brief, off = !x || x.off, stopped = x?.halted || x?.paused;
    const mine = (x?.fills || []).filter((f) => f.day === day && f.qty > 0), n = new Set(mine.filter((f) => f.side === 'buy').map((f) => f.code)).size, held = (x?.held || []).length;
    const sold = mine.filter((f) => f.side === 'sell' && Number.isFinite(f.pnl)), won = sold.reduce((a, f) => a + (f.gross ?? f.pnl), 0);
    const ru = UI.focus?.book?.rules || {}, at = (t) => +t.slice(0, 2) * 60 + +t.slice(3), FR = ru.from || '09:01', TO = ru.to || '09:30', EX = ru.exit || '11:00';
    return [
      ['모닝 브리프 받기', 'report', ...(b === undefined ? ['wait', '확인하는 중'] : b?.day === day ? ['done', `후보 ${b.picks?.length || 0}종목`] : m < 535 ? ['wait', '07:30쯤'] : ['skip', '오늘은 안 왔어요'])],
      ['단타 매수', 'daytrade', ...(n ? ['done', `${n}종목 샀어요`] : !UI.focus ? ['wait', '확인하는 중'] : off ? ['skip', '단타를 쓰지 않아요'] : stopped ? ['skip', '단타를 멈춰 뒀어요'] : m < at(FR) ? ['wait', `${FR}~${TO}`] : m <= at(TO) + 2 ? ['now', '오르는 종목 찾는 중'] : ['skip', '오늘은 산 종목이 없어요'])],
      ['단타 정리하기', 'daytrade', ...(held ? ['now', x.halted ? `${held}종목 파는 중` : `${held}종목 보유 중 · ${EX}까지`] : sold.length ? ['done', swon(won), tone(won)] : !UI.focus ? ['wait', '확인하는 중'] : off || stopped || m > at(TO) + 2 ? ['skip', '팔 종목이 없어요'] : ['wait', `${EX}까지`])],
      ['매매 리포트 쓰기', 'report', ...(reports?.[0]?.day === day ? (reports[0].part ? ['now', '중간까지 · 16:00 마무리'] : ['done', '다 썼어요']) : m < at(EX) ? ['wait', `${EX} 뒤`] : m < 960 ? ['now', '지금 쓸 수 있어요'] : ['now', '쓰는 중'])]
    ];
  }
  const MARK = { done: '✓', now: '', wait: '', skip: '–' }, WORD = { done: '완료', now: '진행 중', wait: '예정', skip: '없음' };
  let drawn = '', doneN = null;
  function board() {
    // 휴장일: 주말이거나, 장이 열릴 시간인데 오늘 시세가 안 생긴 날(자산 기록은 장이 열린 날에만 생긴다)
    const closed = state && !state.lastError && !state.marketOpen && mins() >= (UI.focus?.book?.open ?? 540) + 20 && state.equityHistory?.at(-1)?.date !== today();
    const rest = UI.kst().getUTCDay() % 6 === 0 || !!closed, q = rest ? [] : quests(), left = Math.round((Date.parse(BOSS) - Date.parse(today())) / 864e5), key = JSON.stringify([rest, q, left]);
    if (key === drawn) return;   // 바뀐 게 없으면 다시 그리지 않는다(누르는 중에 버튼이 사라지지 않게)
    const before = doneN; doneN = q.filter((r) => r[2] === 'done').length; const stamp = before !== null && doneN > before && !rest;
    drawn = key;
    $('quest-tag').textContent = rest ? '휴장' : `${q.filter((r) => r[2] === 'done').length}/${q.length} 완료`;
    if (rest) { const li = el('li', 'gm-rest'); li.append(face(el('span', 'dv-box'), 'sleep', '', '쉬는 마왕'), el('span', '', '오늘은 장이 쉬어요. 다음 거래일 아침에 새 작전이 열려요.')); $('quest-list').replaceChildren(li); }
    else $('quest-list').replaceChildren(...q.map(([name, tab, st, note, cls]) => {
      const li = el('li'), b = el('button', `gm-quest ${st}`), mark = el('i', '', MARK[st]); mark.setAttribute('aria-label', WORD[st]);
      b.type = 'button'; b.dataset.goto = tab; b.append(mark, el('strong', '', name), el('span', cls || '', note)); li.append(b); return li;
    }));
    if (stamp && $('quest-list').offsetParent) { const last = [...$('quest-list').querySelectorAll('.done')].at(-1); last.classList.add('stamp'); FX.burst(...FX.mid(last.firstChild), { n: 10, far: 44 }); FX.sound('coin'); }
    $('quest-boss').hidden = left < 0;
    $('quest-boss').replaceChildren(el('b', '', '최종 관문'), el('span', '', '모의 성적 점검 (1월 22일)'), el('strong', '', left ? `D-${left}` : 'D-DAY'));
  }

  // ---- 단타 전적(기록 탭) ----
  function record() {
    const by = new Map();   // 하루에 한 종목 = 한 판. 나눠 판 것은 합친다
    for (const f of fills) if (f.sleeve === 'top5' && f.side === 'sell' && Number.isFinite(f.pnl)) { const k = `${f.day} ${f.code}`; by.set(k, (by.get(k) || 0) + f.pnl); }
    const v = [...by.values()], win = v.filter((p) => p > 0).length, lose = v.filter((p) => p < 0).length;
    return { n: v.length, win, lose, sum: v.reduce((a, p) => a + p, 0), rate: win + lose ? win / (win + lose) : NaN };
  }
  function score() {
    const r = record(), box = $('score-card'); box.hidden = !r.n; if (!r.n) return;
    const head = el('div', 'gm-score'), txt = el('div'), stats = el('div', 'gm-stats');
    txt.append(el('span', '', '단타 전적'), el('strong', '', `${r.win}승 ${r.lose}패`));
    head.append(face(el('span', 'dv-box'), r.sum > 0 ? 'happy' : r.sum < 0 ? 'cry' : 'calm', 'sword', '단타 전적'), txt);
    for (const [k, v, c] of [['승률', Number.isFinite(r.rate) ? `${Math.round(r.rate * 100)}%` : '—'], ['확정 손익', swon(r.sum), tone(r.sum)], ['한 판 평균', swon(r.sum / r.n), tone(r.sum)]]) { const d = el('div'); d.append(el('span', '', k), el('strong', c || '', v)); stats.append(d); }
    box.replaceChildren(head, stats, el('p', 'fine', `하루에 한 종목을 한 판으로 세요. ${r.n < 30 ? '아직 판 수가 적어서 실력인지 운인지 알 수 없어요.' : '수수료와 세금을 뺀 손익이에요.'}${fills.length >= 1000 ? ' 최근 체결 1,000건으로 계산했어요.' : ''}`));
  }

  // ---- 시트(상태창, 전체 메뉴) ----
  let sheet;
  function open(label, ...kids) {
    if (!sheet) { sheet = el('dialog', 'pi-sheet gm-sheet'); sheet.addEventListener('click', (e) => { if (e.target === sheet || e.target.closest('.pi-close, [data-goto]')) sheet.close(); }); document.body.append(sheet); }
    const card = el('div', 'pi-card'), head = el('div', 'pi-head'), x = el('button', 'pi-close', '✕'); x.type = 'button'; x.setAttribute('aria-label', '닫기');
    head.append(el('strong', '', label), x); card.append(head, ...kids); sheet.setAttribute('aria-label', label); sheet.replaceChildren(card);
    if (!sheet.open) sheet.showModal();
  }
  function profile() {
    if (!state) return;
    const s = status(), r = record(), traded = fills.length + (state.trades || []).length > 0;
    const top = el('div', 'gm-stage tall'), rows = el('dl', 'facts'), medals = el('ul', 'gm-medals');
    top.append(face(el('span', 'gm-hero'), mood.mood, gear(), s.title), el('p', 'gm-tag', `Lv.${s.lv} ${s.title}`));
    for (const [k, v] of [['함께한 거래일', `${s.days}일`], ['다음 레벨까지', `거래일 ${PER - s.xp}일`], ['체력 (손실 한도까지 여유)', hpText(s.hp)], ['단타 전적', r.n ? `${r.win}승 ${r.lose}패` : '아직 없어요']]) { const d = el('div'); d.append(el('dt', '', k), el('dd', '', v)); rows.append(d); }
    const list = [['👣', '첫 발걸음', '첫 거래 체결', traded], ['🎯', '첫 사냥', '단타 첫 익절', fills.some((f) => f.sleeve === 'top5' && f.kind === 'tp' && f.side === 'sell')], ['⚔️', '열 번 승리', '단타 10승', r.win >= 10], ['📜', '기록가', '매매 리포트 10개', (reports || []).length >= 10],
      ['🛡️', '버티는 자', '거래일 20일', s.days >= 20], ['👑', '최고점', '계좌가 가장 클 때만', atTop()], ['💎', '큰 상자', '장타 종목 보유', UI.held(state).some((h) => !h.role)], ['🏰', '최종 관문', '1월 22일 점검 도착', today() >= BOSS]];
    for (const [icon, name, how, got] of list) { const li = el('li', got ? 'got' : ''); li.append(el('i', '', icon), el('b', '', name), el('small', '', got ? how : `${how} · 잠김`)); medals.append(li); }
    const dress = el('button', 'secondary full', `옷장 열기 (${bag.own.length}/${Object.keys(ITEMS).length})`); dress.type = 'button'; dress.onclick = closet;
    open('마왕 상태창', top, rows, dress, el('h3', 'gm-h', `훈장 ${list.filter((x) => x[3]).length}/${list.length}`), medals, el('p', 'fine', '레벨은 거래일 5일마다 올라요. 수익이나 매매 횟수로는 오르지 않아요.'));
  }
  $('gm-plate').addEventListener('click', profile);

  const PAGES = {
    home: ['홈', '총 평가금액, 오늘의 작전'], report: ['리포트', '매매 리포트, 모닝 브리프', 'glasses', '오늘 있었던 일을 정리했어'], daytrade: ['매매', '단타, 직접 매매, 비율', 'sword', '신호가 뜰 때만 나간다!'],
    holdings: ['보유', '지금 들고 있는 종목', 'chest', '내 보물 상자야'], chart: ['차트', '보유 종목 시세, 내 자산', 'scope', '가진 종목만 지켜보는 중'], lab: ['비교', '투자법별 가상 성적', 'cap', '어떤 방법이 나은지 연구 중'],
    history: ['기록', '단타, 장타 거래 내역', 'scroll', '사고판 건 전부 적어 뒀어'], settings: ['설정', '목표, 알림, 손실 한도', 'helmet', '안전모부터 쓰고 고치자']
  };
  for (const [id, [title, , gear, words]] of Object.entries(PAGES)) {
    if (!gear) continue;
    const panel = $(id), h1 = panel.querySelector('.page-title') || el('h1', 'page-title', title), head = el('header', 'gm-head'), left = el('div');
    left.append(h1, el('p', '', words)); head.append(left, face(el('span', 'gm-peek'), id === 'daytrade' || id === 'holdings' ? 'happy' : 'calm', gear)); head.lastChild.setAttribute('aria-hidden', 'true');
    panel.prepend(head);
  }
  face($('nav-devil'), 'calm');
  $('nav-menu').addEventListener('click', () => {
    const grid = el('div', 'gm-menu');
    for (const [id, [title, sub]] of Object.entries(PAGES)) {
      const src = document.querySelector(`#nav [data-tab="${id}"]`), b = el('button', src.getAttribute('aria-current') ? 'on' : ''), icon = src.querySelector('svg:not(.devil)')?.cloneNode(true) || face(el('span', 'nav-devil'), 'calm'), t = el('span');
      b.type = 'button'; b.dataset.goto = id; t.append(el('strong', '', title), el('small', '', sub)); b.append(icon, t); grid.append(b);
    }
    open('전체 메뉴', grid);
  });
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-goto]'); if (b) go(b.dataset.goto); });

  // 대결을 누르면 한마디. 누가 이기든 둘은 친구다
  const TALK = { up: ['마왕: 으랏차차!', '천사: 잠깐만, 미끄러워!', '마왕: 역시 왕은 나지!', '천사: 왕관은 빌려준 거야'], down: ['천사: 구름이들 출동!', '마왕: 어어, 내 왕관!', '천사: 앗, 내가 이겼네?', '마왕: 조금만 쉬었다 할래'], even: ['마왕: 오늘은 반반하자', '천사: 응! 간식도 반반!'] };
  let talk = 0;
  document.addEventListener('click', (e) => {
    const d = e.target.closest('.duel.big'); if (!d) return;
    const list = TALK[d.dataset.lead], line = list[talk++ % list.length], devil = line.startsWith('마왕'); d.querySelector('.du-say')?.remove();
    const s = el('span', `du-say ${devil ? 'a' : 'b'}`, line.slice(4)); d.append(s); setTimeout(() => s.remove(), 2600);
    FX.burst(...FX.mid(d.querySelector(devil ? '.du-a' : '.du-b')), { n: 7, kind: 'heart', far: 34 }); FX.sound('hop');
  });

  // ---- 자료 받기 ----
  document.addEventListener('autoinvest:tab', (e) => { if (e.detail !== null) return; state = known = reports = cheer = null; fills = []; clearTimeout(cheerT); sheet?.close(); score(); });   // 로그아웃: 앞 계좌의 기록을 남기지 않는다
  document.addEventListener('autoinvest:state', (e) => { state = e.detail; stage(); board(); });
  window.addEventListener('ai:mood', (e) => { mood = e.detail; stage(); });
  window.addEventListener('ai:brief', board);
  window.addEventListener('ai:reports', (e) => { reports = e.detail; board(); });
  window.addEventListener('ai:focus', board);
  window.addEventListener('ai:fills', (e) => {
    fills = e.detail; score();
    const win = fills.filter((f) => f.day === today() && f.side === 'sell' && f.pnl > 0), fresh = known && win.find((f) => !known.has(`${f.day}-${f.id}`));
    known = new Set(win.map((f) => `${f.day}-${f.id}`));
    if (fresh) say('happy', `${fresh.name} ${swon(fresh.pnl)}! 규칙대로 챙겼어`, true);
  });
})();
