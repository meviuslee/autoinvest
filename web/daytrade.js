(() => {
  'use strict';

  const root = document.getElementById('daytrade');
  const account = document.getElementById('da-card');   // 단타 모의계좌 카드(day-account.js)는 다시 그려도 맨 위에 둔다
  const focusCard = document.getElementById('fx-card');   // 산업 top5 카드(focus.js)도 함께
  if (!root) return;

  const NS = 'http://www.w3.org/2000/svg';
  const names = {
    '122630': 'KODEX 레버리지',
    '114800': 'KODEX 인버스',
    '233740': 'KODEX 코스닥150레버리지',
    '251340': 'KODEX 코스닥150선물인버스',
    '252670': 'KODEX 200선물인버스2X',
    '069500': 'KODEX 200',
    '229200': 'KODEX 코스닥150'
  };
  const shorts = {
    '122630': '레버리지',
    '114800': '인버스',
    '233740': '코스닥 레버',
    '251340': '코스닥 인버스',
    '252670': '인버스 2X',
    '069500': '200',
    '229200': '코스닥150'
  };

  const number = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });
  const decimal = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 });
  const finite = Number.isFinite;
  const num = v => finite(v) ? number.format(v) : '—';
  const dec = v => finite(v) ? decimal.format(v) : '—';
  const sign = v => v > 0 ? '+' : v < 0 ? '−' : '';
  const money = v => finite(v) ? `${sign(v)}${num(Math.abs(v))}원` : '—';
  const pct = (v, signed = true) => finite(v)
    ? `${signed ? sign(v) : v < 0 ? '−' : ''}${(Math.abs(v) * 100).toFixed(2)}%`
    : '—';
  const tone = v => v > 0 ? 'gain' : v < 0 ? 'loss' : '';
  const name = code => names[code] || code;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const hm = t => /^\d{4}$/.test(t || '') ? `${t.slice(0, 2)}:${t.slice(2)}` : '—';
  const barTime = b => b.t.slice(11, 16).replace(':', '');
  const shortDay = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d.slice(5).replace('-', '.') : '—';

  function el(tag, cls, ...kids) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    e.append(...kids.filter(k => k !== null && k !== undefined));
    return e;
  }

  function svg(tag, attrs = {}) {
    const e = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attrs)) e.setAttribute(key, String(value));
    return e;
  }

  function button(label, cls, action, pressed) {
    const b = el('button', cls, label);
    b.type = 'button';
    if (pressed !== undefined) b.setAttribute('aria-pressed', String(pressed));
    b.addEventListener('click', action);
    return b;
  }

  function group(label, ...kids) {
    const g = el('div', 'dt-controls', ...kids);
    g.setAttribute('role', 'group');
    g.setAttribute('aria-label', label);
    return g;
  }

  function statusNote(message) {
    const p = el('p', 'notice warning dt-notice', message);
    p.setAttribute('role', 'alert');
    return p;
  }

  function kst(ms = Date.now()) {
    const d = new Date(ms + 9 * 3600000);
    return {
      day: d.toISOString().slice(0, 10),
      weekday: d.getUTCDay(),
      minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
      time: d.toISOString().slice(11, 19)
    };
  }

  function timestamp(value) {
    const ms = Date.parse(value);
    return finite(ms) ? kst(ms).time : '—';
  }

  function tradingWindow() {
    const now = kst();
    return now.weekday >= 1 && now.weekday <= 5 &&
      now.minutes >= 540 && now.minutes < 940;
  }

  function marketState() {
    const now = kst();
    if (now.weekday === 0 || now.weekday === 6) return '휴장';
    if (now.minutes < 540) return '장 시작 전';
    if (data?.day === now.day && data.closed) return '마감';
    if (now.minutes >= 930) return '마감';
    if (data && data.day !== now.day) return '장 상태 확인 중';
    return '장중';
  }

  // 첫 n개 값의 단순평균으로 시작하는 지수이동평균.
  function ema(values, n) {
    const out = Array(values.length).fill(null);
    const alpha = 2 / (n + 1);
    let sum = 0, count = 0, prev = null;
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (!finite(v)) continue;
      if (prev === null) {
        sum += v;
        if (++count < n) continue;
        prev = sum / n;
      } else {
        prev += alpha * (v - prev);
      }
      out[i] = prev;
    }
    return out;
  }

  function vwap(bars) {
    let amount = 0, volume = 0;
    return bars.map(b => {
      volume += b.v;
      amount += (b.h + b.l + b.c) / 3 * b.v;
      return volume > 0 ? amount / volume : null;
    });
  }

  function bollinger(values, n = 20, multiplier = 2) {
    const upper = [], middle = [], lower = [];
    let sum = 0, squares = 0;
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      sum += v;
      squares += v * v;
      if (i >= n) {
        const old = values[i - n];
        sum -= old;
        squares -= old * old;
      }
      if (i < n - 1) {
        upper.push(null);
        middle.push(null);
        lower.push(null);
        continue;
      }
      const mean = sum / n;
      const width = multiplier * Math.sqrt(Math.max(0, squares / n - mean * mean));
      upper.push(mean + width);
      middle.push(mean);
      lower.push(mean - width);
    }
    return { upper, middle, lower };
  }

  function rsi(values, n = 14) {
    const out = Array(values.length).fill(null);
    let up = 0, down = 0;
    for (let i = 1; i < values.length; i++) {
      const diff = values[i] - values[i - 1];
      const gain = Math.max(diff, 0);
      const loss = Math.max(-diff, 0);
      if (i <= n) {
        up += gain;
        down += loss;
        if (i < n) continue;
        up /= n;
        down /= n;
      } else {
        up = (up * (n - 1) + gain) / n;
        down = (down * (n - 1) + loss) / n;
      }
      out[i] = up + down === 0 ? 50 : 100 * up / (up + down);
    }
    return out;
  }

  function indicators(bars) {
    const close = bars.map(b => b.c);
    const fast = ema(close, 12), slow = ema(close, 26);
    const macd = fast.map((v, i) => finite(v) && finite(slow[i]) ? v - slow[i] : null);
    const signal = ema(macd, 9);
    return {
      e9: ema(close, 9),
      e30: ema(close, 30),
      vw: vwap(bars),
      bb: bollinger(close),
      rsi: rsi(close),
      macd,
      signal,
      hist: macd.map((v, i) => finite(v) && finite(signal[i]) ? v - signal[i] : null)
    };
  }

  let data = null, quote = null, ind = null;
  let active = false, timer = 0, bookRequest = null, chartRequest = null;
  let bookError = '', chartError = '';
  let selected = '', code = '', seen = 0;
  let full = false, offset = 0, cursor = null, chosenFill = null;
  let lower = 'rsi', drag = null, frame = 0;
  let paneEvents = false;
  const expanded = new Set();
  const overlays = { e9: true, e30: true, vw: true, bb: false };

  const heading = el('div', 'dt-heading');
  const books = el('div', 'dt-books');
  const chartCard = el('article', 'card dt-chart-card');
  const chartHead = el('div', 'dt-chart-head');
  const controls = el('div', 'dt-toolbar');
  const readout = el('div', 'dt-readout');
  const plot = el('div', 'dt-plot');
  const reason = el('div', 'dt-reason');
  const chartFoot = el('div', 'dt-chart-foot');
  const disclaimer = el('p', 'fine dt-disclaimer',
    '가상 매매 장부예요. 실제 주문은 발생하지 않아요. 과거 시험 성적은 미래 수익을 보장하지 않아요.');

  chartCard.append(chartHead, controls, readout, plot, reason, chartFoot);
  reason.setAttribute('aria-live', 'polite');
  plot.tabIndex = 0;
  plot.setAttribute('role', 'group');
  plot.setAttribute('aria-label', '1분봉 차트. 봉을 누르거나 좌우 방향키로 확인하세요.');

  const current = () => data?.books.find(b => b.id === selected);
  const visible = () => active && document.visibilityState === 'visible' && !root.hidden;

  // 하위 탭: top5 / 단타 계좌 / 전략 실험(가상). 한 화면에 다 쌓으면 7화면 분량이라 나눈다.
  const VIEWS = [['top5', 'top5', '매일 5종목 · 계좌 50%'], ['acct', '단타 계좌', 'ETF 단타 · 계좌 10%'], ['lab', '전략 실험', '가상 장부 · 주문 없음']];
  let view = localStorage.getItem('dt-view') || 'top5';
  if (!VIEWS.some(v => v[0] === view)) view = 'top5';
  const switcher = el('div', 'dt-views');
  switcher.setAttribute('role', 'tablist');
  const intro = el('p', 'dt-view-intro');
  function applyView() {
    for (const b of switcher.children) b.setAttribute('aria-selected', String(b.dataset.view === view));
    focusCard?.classList.toggle('dt-off', view !== 'top5');
    account?.classList.toggle('dt-off', view !== 'acct');
    for (const n of [heading, chartCard, books, disclaimer]) n.classList.toggle('dt-off', view !== 'lab');
    intro.textContent = {
      top5: '그날 오를 만한 종목 5개를 업종 상관없이 골라요. 09:10~09:30에 사고, 11:00까지 모두 팔아요.',
      acct: '가상 장부의 시가 범위 돌파 전략을 한투 모의계좌에서 실제 주문으로 따라 해요. 가상과 실제 체결의 차이도 함께 봐요.',
      lab: '여러 단타 전략을 주문 없이 가상으로 돌려 성적을 비교해요. 좋은 전략만 나중에 모의계좌로 올려요.'
    }[view];
    if (view === 'lab') scheduleDraw?.();
  }
  for (const [id, label, sub] of VIEWS) {
    const b = el('button', 'dt-view', el('span', '', label), el('small', '', sub));
    b.type = 'button'; b.dataset.view = id; b.setAttribute('role', 'tab');
    b.addEventListener('click', () => { view = id; localStorage.setItem('dt-view', id); applyView(); });
    switcher.append(b);
  }
  function mount() {
    if (heading.parentNode !== root) {
      root.replaceChildren(switcher, intro, ...[focusCard, account].filter(Boolean), heading, chartCard, books, disclaimer);
      applyView();
    }
  }

  function resetView() {
    offset = 0;
    cursor = null;
    chosenFill = null;
    drag = null;
  }

  function chooseBook(book) {
    if (!book || book.id === selected) return;
    selected = book.id;
    const held = book.today?.pos?.code;
    const next = book.codes.includes(held) ? held :
      book.codes.includes(code) ? code : book.codes[0] || '';
    resetView();
    setCode(next);
  }

  function setCode(next) {
    const changed = next !== code;
    code = next;
    if (changed) {
      abortChart();
      quote = null;
      ind = null;
      chartError = '';
      resetView();
    }
    renderBooks();
    renderChart();
    if (changed || !quote) loadChart();
  }

  function renderHeading() {
    const state = marketState();
    const badge = el('span', `status ${state === '장중' ? 'running' : 'tag'}`, state);
    const meta = el('div', 'dt-sync', badge,
      el('span', '', !data ? '장부 연결 중' : data.day ? `${data.day} · ${timestamp(data.updatedAt)} 갱신` : '장이 열리면 오늘 기록을 시작해요'),
      button('새로고침', 'dt-refresh', refresh));
    heading.replaceChildren(meta);
    if (bookError) heading.append(statusNote(bookError));
    if (data?.error) heading.append(statusNote(String(data.error)));
    if (data?.day && data.day !== kst().day) {
      heading.append(el('p', 'dt-stale', `${data.day} 장부를 표시하고 있어요.`));
    }
  }

  function historyBody(book) {
    const today = book.today || {};
    const trades = today.trades || [];
    const history = [...(book.history || [])]
      .sort((a, b) => b.day.localeCompare(a.day)).slice(0, 10);
    const body = el('div', 'dt-detail');

    if (book.desc) body.append(el('p', 'dt-desc', book.desc));
    if (book.test) {
      const t = book.test;
      body.append(el('p', 'dt-test-line', `과거 시험 ${t.from || '—'} ~ ${t.to || '—'} · 하루 평균 `, el('b', tone(t.perDay), pct(t.perDay)),
        ` · 승률 ${pct(t.winRate, false)} · 최대낙폭 `, el('b', tone(t.maxDD), pct(t.maxDD))));
    }

    const jump = button('위 차트에서 보기 ↑', 'dt-jump', () => {
      chooseBook(book);
      chartCard.scrollIntoView({ block: 'start', behavior: 'auto' });
    });
    body.append(jump, el('h3', 'dt-subtitle', `오늘 매매 ${trades.length}회`));

    if (today.pos) {
      const p = today.pos;
      const fill = [...(today.fills || [])].reverse()
        .find(f => f.side === 'buy' && f.code === p.code);
      body.append(el('div', 'dt-trade',
        el('div', 'dt-row',
          el('strong', '', name(p.code)),
          el('span', 'paper', '보유 중')),
        el('div', 'dt-meta', `${hm(p.entryT)} 진입 · ${num(p.entry)}원 × ${num(p.qty)}주`),
        fill?.why ? el('p', 'dt-why', fill.why) : null));
    }

    if (!trades.length && !today.pos) {
      body.append(el('p', 'dt-muted', '아직 체결된 매매가 없어요.'));
    }

    for (const t of [...trades].reverse()) {
      body.append(el('div', 'dt-trade',
        el('div', 'dt-row',
          el('strong', '', name(t.code)),
          el('strong', tone(t.pnl), money(t.pnl))),
        el('div', 'dt-execution',
          el('span', 'gain', `매수 ${hm(t.in)} · ${num(t.entry)}원`),
          el('span', 'loss', `매도 ${hm(t.out)} · ${num(t.exit)}원`)),
        el('p', 'dt-why', `${num(t.qty)}주 · ${t.why || '청산'}`)));
    }

    body.append(el('h3', 'dt-subtitle', '최근 일별 결과'));
    if (!history.length) body.append(el('p', 'dt-muted', '저장된 일별 결과가 없어요.'));
    for (const h of history) {
      body.append(el('div', 'dt-history',
        el('span', '', shortDay(h.day)),
        el('span', 'dt-muted', `${h.trades ?? 0}회`),
        el('strong', tone(h.ret), pct(h.ret)),
        el('span', '', `${num(h.end)}원`)));
    }
    return body;
  }

  function bookCard(book) {
    const today = book.today || {};
    const pos = today.pos;
    const trades = today.trades || [];
    const pnl = finite(today.equity) && finite(today.start)
      ? today.equity - today.start : null;
    const ret = finite(pnl) && today.start > 0 ? pnl / today.start : null;
    const cumulative = book.start > 0 && finite(book.cash) ? book.cash / book.start - 1 : null;
    const realized = trades.reduce((sum, t) => sum + (finite(t.pnl) ? t.pnl : 0), 0);
    const unrealized = finite(pnl) ? pnl - realized : null;
    const isSelected = selected === book.id;
    const details = el('details', `card dt-book${isSelected ? ' dt-selected' : ''}`);
    details.open = expanded.has(book.id);

    const idle = !pos && !trades.length;
    const t = book.test;
    const summary = el('summary', `dt-summary dt-compact${idle ? ' dt-idle' : ''}`,
      el('span', 'dt-c1',
        el('strong', 'dt-name', book.name),
        isSelected ? el('span', 'dt-current', '차트') : null,
        el('strong', `dt-c-ret ${tone(ret)}`, idle ? '오늘 거래 없음' : pct(ret)),
        el('span', 'dt-chevron')),
      el('span', 'dt-c2',
        pos ? el('span', 'dt-c-hold', `${name(pos.code)} ${num(pos.qty)}주 보유 · 평가 `, el('b', tone(unrealized), money(unrealized)))
          : el('span', '', idle ? '현금 대기' : `오늘 ${trades.length}회 · ${money(pnl)}`),
        el('span', '', '누적 ', el('b', tone(cumulative), pct(cumulative))),
        t ? el('span', '', '과거 하루 평균 ', el('b', tone(t.perDay), pct(t.perDay))) : null),
      today.halted ? el('span', 'dt-halted', '하루 손실 한도 도달 · 오늘 매매 중지') : null);

    summary.addEventListener('click', event => {
      event.preventDefault();
      if (expanded.has(book.id)) expanded.delete(book.id);
      else expanded.add(book.id);
      if (selected !== book.id) chooseBook(book);
      else renderBooks();
      const target = [...books.querySelectorAll('summary')]
        .find(s => s.dataset.book === book.id);
      target?.focus({ preventScroll: true });
    });
    summary.dataset.book = book.id;
    details.append(summary);
    if (details.open) details.append(historyBody(book));
    return details;
  }

  function renderBooks() {
    if (!data) {
      books.replaceChildren(el('p', 'empty', bookError ? '장부를 불러오지 못했어요.' : '장부를 불러오고 있어요.'));
      return;
    }
    const items = data.books.map(bookCard);
    const live = data.books.filter(b => b.today?.pos || b.today?.trades?.length).length;
    const head = el('div', 'dt-books-head', el('h2', '', '전략별 오늘 성적', window.Help?.button('books')), el('span', 'tag', `${data.books.length}개 중 ${live}개 거래`));
    const help = el('p', 'dt-books-help', '누르면 자세한 기록이 펼쳐지고, 위 차트에 그 전략이 표시돼요.');
    books.replaceChildren(...(items.length ? [head, help, ...items] : [el('p', 'empty', '등록된 전략이 없어요.')]));
  }

  function toggleOverlay(key) {
    overlays[key] = !overlays[key];
    renderControls();
    draw();
  }

  function renderControls() {
    const book = current();
    if (!book) return controls.replaceChildren();

    const tabs = group('차트 종목');
    tabs.classList.add('dt-codes');
    for (const c of book.codes) {
      const b = button(shorts[c] || c, 'dt-chip', () => setCode(c), c === code);
      b.title = `${name(c)} ${c}`;
      b.setAttribute('aria-label', b.title);
      tabs.append(b);
    }

    const overlayButtons = [
      ['e9', 'EMA 9'], ['e30', 'EMA 30'], ['vw', 'VWAP'], ['bb', 'BB 20·2']
    ].map(([key, label]) => button(label, `dt-chip dt-${key}`,
      () => toggleOverlay(key), overlays[key]));

    const range = group('조회 범위',
      ...[[false, '최근 120봉'], [true, '전체']].map(([value, label]) =>
        button(label, 'dt-chip', () => {
          full = value;
          resetView();
          renderControls();
          draw();
        }, full === value)));

    const oscillator = group('보조지표',
      ...[['rsi', 'RSI 14'], ['macd', 'MACD']].map(([value, label]) =>
        button(label, 'dt-chip', () => {
          lower = value;
          renderControls();
          draw();
        }, lower === value)));

    controls.replaceChildren(tabs, group('가격 지표', ...overlayButtons),
      el('div', 'dt-control-row', oscillator, range));
  }

  function renderChart() {
    const book = current();
    chartCard.hidden = !book;
    if (!book) return;

    const select = el('select', 'dt-strategy');
    select.setAttribute('aria-label', '차트 전략 선택');
    for (const b of data.books) {
      const opt = el('option', '', b.name);
      opt.value = b.id;
      opt.selected = b.id === selected;
      select.append(opt);
    }
    select.addEventListener('change', () => chooseBook(data.books.find(b => b.id === select.value)));

    chartHead.replaceChildren(
      el('div', 'section-head dt-chart-title', el('h2', '', '1분봉', window.Help?.button('dtchart')), select),
      el('div', 'dt-row dt-instrument',
        el('strong', '', name(code) || '종목 없음'),
        el('span', 'dt-muted', code)));

    if (quote?.bars.length) {
      const last = quote.bars[quote.bars.length - 1];
      const change = quote.prevClose > 0 ? last.c / quote.prevClose - 1 : null;
      chartHead.append(el('div', 'dt-quote',
        el('strong', tone(change), `${num(last.c)}원`),
        el('span', tone(change), pct(change)),
        quote.delayed ? el('span', 'status warn', '시세 지연') : null));
    }

    if (chartError) chartHead.append(statusNote(chartError));
    if (quote && quote.date !== data.day) {
      chartHead.append(el('p', 'dt-stale', `차트 기준일 ${quote.date} · 장부와 날짜가 달라 체결 표시를 숨겼어요.`));
    }

    renderControls();
    draw();
  }

  function matchingFills() {
    if (!quote || quote.date !== data?.day) return [];
    return (current()?.today?.fills || []).filter(f =>
      f.code === code && (!f.day || f.day === quote.date));
  }

  function position() {
    const p = current()?.today?.pos;
    return quote?.date === data?.day && p?.code === code ? p : null;
  }

  function updateReadout(i) {
    const b = quote?.bars[i];
    if (!b || !ind) return readout.replaceChildren();

    const priceRow = el('div', 'dt-ohlc',
      el('strong', 'dt-time', hm(barTime(b))),
      ...[['시', b.o], ['고', b.h], ['저', b.l], ['종', b.c], ['량', b.v]]
        .map(([key, value]) => el('span', '',
          el('span', 'dt-muted', key),
          el('b', key === '종' ? tone(b.c - b.o) : '', num(value)))));

    const values = el('div', 'dt-ind-values');
    for (const [key, label] of [['e9', 'EMA9'], ['e30', 'EMA30'], ['vw', 'VWAP']]) {
      if (overlays[key]) values.append(el('span', `dt-${key}`, `${label} ${dec(ind[key][i])}`));
    }
    if (overlays.bb) {
      values.append(el('span', 'dt-bb',
        `BB ${dec(ind.bb.upper[i])} / ${dec(ind.bb.middle[i])} / ${dec(ind.bb.lower[i])}`));
    }
    if (lower === 'rsi') {
      values.append(el('span', 'dt-rsi', `RSI ${dec(ind.rsi[i])}`));
    } else {
      values.append(el('span', 'dt-macd', `MACD ${dec(ind.macd[i])}`),
        el('span', 'dt-signal', `Signal ${dec(ind.signal[i])}`),
        el('span', tone(ind.hist[i]), `Hist ${dec(ind.hist[i])}`));
    }
    readout.replaceChildren(priceRow, values);
  }

  function updateReason() {
    reason.replaceChildren();
    const fills = matchingFills().filter(f => f.t === chosenFill);
    for (const f of fills) {
      const buy = f.side === 'buy';
      reason.append(el('div', 'dt-fill-info',
        el('div', 'dt-row',
          el('strong', buy ? 'gain' : 'loss', `${buy ? '▲ 매수' : '▼ 매도'} ${hm(f.t)}`),
          el('span', '', `${num(f.price)}원 × ${num(f.qty)}주`)),
        el('p', 'dt-why', f.why || '사유 기록 없음')));
    }
    reason.hidden = !fills.length;
  }

  function updateFoot() {
    const p = position();
    const legend = el('div', 'dt-legend',
      el('span', 'gain', '▲ 매수'),
      el('span', 'loss', '▼ 매도'));
    if (p) {
      legend.append(el('span', 'dt-entry', `진입 ${num(p.entry)}`),
        el('span', 'dt-stop', `손절 ${dec(Math.floor(p.entry * .985))}`));
    }
    const info = el('div', 'dt-chart-meta',
      el('span', '', quote ? `${quote.date} · ${timestamp(quote.updatedAt)}` : ''),
      el('span', '', lower === 'macd' ? 'MACD 12·26·9' : 'RSI 14'));
    chartFoot.replaceChildren(legend, info,
      el('p', 'dt-hint', '봉을 눌러 값 확인 · 좌우로 이동 · 삼각형을 눌러 체결 이유 확인'),
      el('p', 'dt-hint', '마지막 봉은 진행 중일 수 있어요. 지표는 당일 봉 기준이에요.'));
  }

  let geometry = null;

  function draw() {
    geometry = null;
    if (!active || chartCard.hidden) return;
    seen = plot.clientWidth;
    const bars = quote?.bars || [];
    if (!bars.length || !ind) {
      readout.replaceChildren();
      reason.replaceChildren();
      chartFoot.replaceChildren();
      plot.replaceChildren(el('p', 'empty dt-chart-empty',
        !code ? '조회할 종목이 없어요.' :
        chartError ? '분봉을 불러오지 못했어요.' :
        quote ? '표시할 분봉이 없어요.' : '분봉을 불러오고 있어요.'));
      return;
    }

    const W = Math.max(220, Math.floor(plot.clientWidth || 280));
    // 12/24: 폰에서 너무 길어 보여 높이를 줄였다(344 → 276). 가격 칸이 가로폭의 약 40%.
    const H = 276, L = 6, R = W - 49;
    const top = 14, bottom = 156, volumeTop = 166, volumeBottom = 194;
    const oscTop = 204, oscBottom = 252;
    const count = full ? bars.length : Math.min(120, bars.length);
    offset = clamp(offset, 0, bars.length - count);
    const end = bars.length - offset;
    const start = end - count;
    const step = (R - L) / count;
    const x = i => L + (i - start + .5) * step;
    const width = Math.max(.65, Math.min(4.5, step * .62));
    const p = position();

    let lo = Infinity, hi = -Infinity, maxVolume = 1;
    const priceSeries = [];
    if (overlays.e9) priceSeries.push([ind.e9, 'dt-e9']);
    if (overlays.e30) priceSeries.push([ind.e30, 'dt-e30']);
    if (overlays.vw) priceSeries.push([ind.vw, 'dt-vw']);
    if (overlays.bb) priceSeries.push(
      [ind.bb.upper, 'dt-bb'],
      [ind.bb.middle, 'dt-bb dt-bb-mid'],
      [ind.bb.lower, 'dt-bb']);

    for (let i = start; i < end; i++) {
      const b = bars[i];
      lo = Math.min(lo, b.l);
      hi = Math.max(hi, b.h);
      maxVolume = Math.max(maxVolume, b.v);
      for (const [series] of priceSeries) {
        if (finite(series[i])) {
          lo = Math.min(lo, series[i]);
          hi = Math.max(hi, series[i]);
        }
      }
    }

    if (p) {
      lo = Math.min(lo, p.entry * .985);
      hi = Math.max(hi, p.entry);
    }
    const pad = Math.max((hi - lo) * .09, hi * .0005, 1);
    hi += pad;
    lo -= pad;
    const y = v => top + (hi - v) / (hi - lo) * (bottom - top);
    const snap = v => Math.round(v * 10) / 10;
    const surface = svg('svg', {
      viewBox: `0 0 ${W} ${H}`,
      class: 'dt-svg',
      role: 'img',
      'aria-label': `${name(code)} ${quote.date} 1분봉 ${count}개, 거래량, ${lower.toUpperCase()}`
    });

    function line(x1, y1, x2, y2, cls) {
      surface.append(svg('line', { x1, y1, x2, y2, class: cls }));
    }

    function label(tx, ty, value, anchor = 'end', cls = 'dt-axis') {
      const t = svg('text', { x: tx, y: ty, 'text-anchor': anchor, class: cls });
      t.textContent = value;
      surface.append(t);
    }

    function seriesPath(values, scale, cls) {
      let d = '', move = true;
      for (let i = start; i < end; i++) {
        if (!finite(values[i])) {
          move = true;
          continue;
        }
        d += `${move ? 'M' : 'L'}${snap(x(i))} ${snap(scale(values[i]))}`;
        move = false;
      }
      if (d) surface.append(svg('path', { d, class: `dt-line ${cls}` }));
    }

    for (let j = 0; j <= 4; j++) {
      const v = hi - (hi - lo) * j / 4;
      line(L, y(v), R, y(v), 'dt-grid');
      label(W - 1, y(v) + 3.5, num(v));
    }

    const ticks = Math.min(count, W >= 400 ? 5 : 3);
    for (let j = 0; j < ticks; j++) {
      const i = start + Math.round((count - 1) * j / Math.max(ticks - 1, 1));
      const tx = x(i);
      line(tx, top, tx, oscBottom, 'dt-grid dt-grid-v');
      label(j === 0 ? L : j === ticks - 1 ? R : tx, H - 5, hm(barTime(bars[i])),
        j === 0 ? 'start' : j === ticks - 1 ? 'end' : 'middle');
    }

    line(L, volumeBottom, R, volumeBottom, 'dt-divider');
    line(L, oscBottom, R, oscBottom, 'dt-divider');
    label(W - 1, volumeTop + 8, '거래량');
    label(W - 1, volumeBottom - 2,
      maxVolume >= 10000 ? `${dec(maxVolume / 10000)}만` : num(maxVolume));

    // 칸마다 DOM 노드를 만들지 않고 같은 색의 봉을 하나의 경로로 묶는다.
    const paths = { up: '', down: '', flat: '' };
    const bodies = { up: '', down: '', flat: '' };
    const volumes = { up: '', down: '', flat: '' };
    for (let i = start; i < end; i++) {
      const b = bars[i], cx = snap(x(i));
      const key = b.c > b.o ? 'up' : b.c < b.o ? 'down' : 'flat';
      const y1 = snap(y(Math.max(b.o, b.c)));
      const y2 = snap(y(Math.min(b.o, b.c)));
      paths[key] += `M${cx} ${snap(y(b.h))}V${snap(y(b.l))}`;
      bodies[key] += `M${cx} ${y1}V${Math.max(y1 + .8, y2)}`;
      if (b.v > 0) {
        volumes[key] += `M${cx} ${volumeBottom}V${snap(volumeBottom - b.v / maxVolume * (volumeBottom - volumeTop))}`;
      }
    }
    for (const key of Object.keys(paths)) {
      if (!paths[key]) continue;
      surface.append(
        svg('path', { d: paths[key], class: `dt-wick dt-${key}`, 'stroke-width': Math.min(1, width) }),
        svg('path', { d: bodies[key], class: `dt-body dt-${key}`, 'stroke-width': width }),
        svg('path', { d: volumes[key], class: `dt-volume dt-${key}`, 'stroke-width': width }));
    }

    for (const [series, cls] of priceSeries) seriesPath(series, y, cls);

    if (p) {
      line(L, y(p.entry), R, y(p.entry), 'dt-level dt-entry');
      line(L, y(p.entry * .985), R, y(p.entry * .985), 'dt-level dt-stop');
    }

    if (lower === 'rsi') {
      const yr = v => oscBottom - v / 100 * (oscBottom - oscTop);
      surface.append(svg('rect', {
        x: L, y: yr(70), width: R - L, height: yr(30) - yr(70), class: 'dt-zone'
      }));
      for (const level of [70, 30]) {
        line(L, yr(level), R, yr(level), 'dt-grid');
        label(W - 1, yr(level) + 3, String(level));
      }
      seriesPath(ind.rsi, yr, 'dt-rsi');
    } else {
      let maximum = .01;
      for (let i = start; i < end; i++) {
        for (const arr of [ind.macd, ind.signal, ind.hist]) {
          if (finite(arr[i])) maximum = Math.max(maximum, Math.abs(arr[i]));
        }
      }
      const ym = v => (oscTop + oscBottom) / 2 - v / maximum * (oscBottom - oscTop) * .46;
      line(L, ym(0), R, ym(0), 'dt-divider');
      label(W - 1, ym(0) + 3, '0');
      label(W - 1, oscTop + 8, dec(maximum));
      const hist = ['', ''];
      for (let i = start; i < end; i++) {
        const v = ind.hist[i];
        if (finite(v)) hist[v >= 0 ? 0 : 1] += `M${snap(x(i))} ${ym(0)}V${snap(ym(v))}`;
      }
      hist.forEach((d, i) => {
        if (d) surface.append(svg('path', {
          d, class: `dt-volume ${i ? 'dt-down' : 'dt-up'}`, 'stroke-width': width
        }));
      });
      seriesPath(ind.macd, ym, 'dt-macd');
      seriesPath(ind.signal, ym, 'dt-signal');
    }

    const markers = [];
    const timeMap = new Map();
    for (let i = start; i < end; i++) timeMap.set(barTime(bars[i]), i);
    for (const f of matchingFills()) {
      const i = timeMap.get(f.t);
      if (i === undefined) continue;
      const buy = f.side === 'buy';
      const cx = clamp(x(i), L + 5, R - 5);
      const cy = buy ? y(bars[i].l) + 9 : y(bars[i].h) - 9;
      const direction = buy ? 1 : -1;
      const d = `M${cx} ${cy - direction * 5}L${cx - 5} ${cy + direction * 4}H${cx + 5}Z`;
      const mark = svg('path', {
        d, class: `dt-marker ${buy ? 'dt-up' : 'dt-down'}${chosenFill === f.t ? ' dt-marked' : ''}`
      });
      const title = svg('title');
      title.textContent = `${hm(f.t)} ${buy ? '매수' : '매도'} ${f.why || ''}`;
      mark.append(title);
      surface.append(mark);
      markers.push({ x: cx, y: cy, i, t: f.t });
    }

    const cross = svg('g', { class: 'dt-cross' });
    surface.append(cross);
    geometry = { W, H, L, R, top, bottom, oscBottom, start, end, step, x, y, markers, cross };
    plot.replaceChildren(surface);
    if (cursor !== null && (cursor < start || cursor >= end)) cursor = null;
    showCursor(cursor);
    updateReason();
    updateFoot();
  }

  function showCursor(i) {
    const g = geometry;
    if (!g) return;
    g.cross.replaceChildren();
    if (i === null) {
      updateReadout(g.end - 1);
      return;
    }
    const b = quote.bars[i];
    const cx = g.x(i), cy = g.y(b.c);
    g.cross.append(
      svg('line', { x1: cx, y1: g.top, x2: cx, y2: g.oscBottom, class: 'dt-cross-line' }),
      svg('line', { x1: g.L, y1: cy, x2: g.R, y2: cy, class: 'dt-cross-line' }),
      svg('circle', { cx, cy, r: 3.5, class: 'dt-cross-dot' }));
    const tx = clamp(cx, g.L + 20, g.R - 20);
    g.cross.append(svg('rect', { x: tx - 20, y: g.H - 19, width: 40, height: 17, rx: 4, class: 'dt-cross-bg' }));
    const time = svg('text', { x: tx, y: g.H - 7, 'text-anchor': 'middle', class: 'dt-cross-text' });
    time.textContent = hm(barTime(b));
    g.cross.append(time);
    updateReadout(i);
  }

  function pointerPoint(event) {
    const box = plot.getBoundingClientRect();
    return {
      x: (event.clientX - box.left) * geometry.W / box.width,
      y: (event.clientY - box.top) * geometry.H / box.height
    };
  }

  function inspect(point) {
    const g = geometry;
    if (!g) return;
    let nearest = null, distance = 17;
    for (const marker of g.markers) {
      const d = Math.hypot(marker.x - point.x, marker.y - point.y);
      if (d < distance) {
        distance = d;
        nearest = marker;
      }
    }
    cursor = nearest?.i ?? clamp(g.start + Math.floor((point.x - g.L) / g.step), g.start, g.end - 1);
    const t = barTime(quote.bars[cursor]);
    const next = nearest?.t || (matchingFills().some(f => f.t === t) ? t : null);
    if (chosenFill !== next) {
      chosenFill = next;
      draw();
    } else {
      showCursor(cursor);
      updateReason();
    }
  }

  function scheduleDraw() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (active) draw();
    });
  }

  plot.addEventListener('pointerdown', event => {
    if (!geometry || !event.isPrimary || event.button !== 0) return;
    const point = pointerPoint(event);
    drag = { id: event.pointerId, x: point.x, y: point.y, offset, moved: false };
    plot.setPointerCapture(event.pointerId);
  });

  plot.addEventListener('pointermove', event => {
    if (!geometry || !drag || drag.id !== event.pointerId) return;
    const point = pointerPoint(event);
    const dx = point.x - drag.x;
    if (!drag.moved && Math.abs(dx) < 5) return;
    drag.moved = true;
    if (!full && quote.bars.length > 120) {
      offset = clamp(drag.offset + Math.round(dx / geometry.step), 0, quote.bars.length - 120);
      cursor = null;
      chosenFill = null;
      scheduleDraw();
    } else {
      inspect(point);
    }
  });

  plot.addEventListener('pointerup', event => {
    if (!drag || drag.id !== event.pointerId) return;
    const moved = drag.moved;
    drag = null;
    if (!moved && geometry) inspect(pointerPoint(event));
  });

  for (const eventName of ['pointercancel', 'lostpointercapture']) {
    plot.addEventListener(eventName, () => { drag = null; });
  }

  plot.addEventListener('keydown', event => {
    if (!geometry) return;
    if (event.key === 'Escape') {
      cursor = chosenFill = null;
      draw();
      return;
    }
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const step = event.key === 'ArrowLeft' ? -1 : 1;
    cursor = clamp((cursor ?? geometry.end - 1) + step, 0, quote.bars.length - 1);
    if (cursor < geometry.start) offset++;
    if (cursor >= geometry.end) offset--;
    chosenFill = barTime(quote.bars[cursor]);
    draw();
  });

  function abortChart() {
    const old = chartRequest;
    chartRequest = null;
    old?.abort();
  }

  function stop() {
    clearTimeout(timer);
    timer = 0;
    const old = bookRequest;
    bookRequest = null;
    old?.abort();
    abortChart();
    drag = null;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  }

  function unauthorized() {
    active = false;
    stop();
    document.dispatchEvent(new CustomEvent('autoinvest:unauthorized'));
  }

  async function getJSON(url, controller) {
    const limit = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(url, {
        cache: 'no-store',
        credentials: 'same-origin',
        signal: controller.signal
      });
      if (response.status === 401) {
        if (!controller.signal.aborted) unauthorized();
        throw new Error('unauthorized');
      }
      if (!response.ok) throw new Error(String(response.status));
      return await response.json();
    } finally {
      clearTimeout(limit);
    }
  }

  async function loadChart() {
    if (!visible() || !code) return;
    abortChart();
    const mine = chartRequest = new AbortController();
    const requested = code;
    try {
      const next = await getJSON(`/api/chart?code=${encodeURIComponent(requested)}&range=1d`, mine);
      if (chartRequest !== mine || code !== requested || !visible()) return;
      if (!next || !Array.isArray(next.bars) || next.code !== requested || next.interval !== 'minute') {
        throw new Error('invalid chart');
      }
      const byTime = new Map();
      for (const b of next.bars) {
        if (typeof b.t !== 'string' || b.t.slice(0, 10) !== next.date ||
            !/T\d{2}:\d{2}/.test(b.t) ||
            ![b.o, b.h, b.l, b.c, b.v].every(finite) ||
            b.l <= 0 || b.h < Math.max(b.c, b.o) || b.l > Math.min(b.c, b.o) || b.v < 0) continue;
        byTime.set(barTime(b), b);
      }
      const bars = [...byTime.values()].sort((a, b) => a.t.localeCompare(b.t));
      if (next.bars.length && !bars.length) throw new Error('invalid bars');
      const old = quote;
      if (old && old.date !== next.date) resetView();
      else if (old && offset > 0 && !full) {
        const anchor = old.bars[old.bars.length - 1 - offset]?.t;
        const at = bars.findIndex(b => b.t === anchor);
        if (at >= 0) offset = bars.length - 1 - at;
      }
      if (old && cursor !== null) {
        const at = bars.findIndex(b => b.t === old.bars[cursor]?.t);
        cursor = at >= 0 ? at : null;
      }
      quote = { ...next, bars };
      ind = indicators(bars);
      chartError = '';
      renderChart();
    } catch {
      if (chartRequest !== mine || !visible()) return;
      chartError = quote ? '분봉 갱신 실패 · 마지막 시세를 표시해요.' : '분봉을 불러오지 못했어요.';
      renderChart();
    } finally {
      if (chartRequest === mine) chartRequest = null;
    }
  }

  async function loadBooks() {
    if (!visible() || bookRequest) return;
    const mine = bookRequest = new AbortController();
    try {
      const next = await getJSON('/api/daytrade', mine);
      if (bookRequest !== mine || !visible()) return;
      if (!next || !Array.isArray(next.books) ||
          next.books.some(b => !b.id || !Array.isArray(b.codes))) {
        throw new Error('invalid books');
      }

      if (data && data.day !== next.day) {
        resetView();
        expanded.clear();
      }
      data = next;
      bookError = '';
      let book = current();
      if (!book) {
        book = data.books[0];
        selected = book?.id || '';
      }

      const held = book?.today?.pos?.code;
      const nextCode = book?.codes.includes(code) ? code :
        book?.codes.includes(held) ? held : book?.codes[0] || '';
      const changed = code !== nextCode;
      if (changed) {
        abortChart();
        code = nextCode;
        quote = ind = null;
        chartError = '';
        resetView();
      }

      renderHeading();
      renderBooks();
      renderChart();
      if (code && (changed || (!quote && !chartRequest))) loadChart();
    } catch {
      if (bookRequest !== mine || !visible()) return;
      bookError = data ? '장부 갱신 실패 · 마지막 결과를 표시해요.' : '장부 연결에 실패했어요. 새로고침을 눌러 주세요.';
      renderHeading();
      if (!data) renderBooks();
    } finally {
      if (bookRequest === mine) bookRequest = null;
    }
  }

  // 장외에는 다음 평일 09:00까지 네트워크 요청 없이 대기한다.
  function schedule() {
    clearTimeout(timer);
    timer = 0;
    if (!visible()) return;
    if (tradingWindow()) {
      timer = setTimeout(() => {
        if (!visible()) return;
        if (tradingWindow()) refresh();
        else {
          renderHeading();
          schedule();
        }
      }, 15000);
      return;
    }
    const now = Date.now();
    const local = new Date(now + 9 * 3600000);
    local.setUTCHours(9, 0, 0, 0);
    if (local.getTime() - 9 * 3600000 <= now) local.setUTCDate(local.getUTCDate() + 1);
    while (local.getUTCDay() === 0 || local.getUTCDay() === 6) {
      local.setUTCDate(local.getUTCDate() + 1);
    }
    const wait = local.getTime() - 9 * 3600000 - now;
    timer = setTimeout(() => {
      if (visible() && tradingWindow()) refresh();
      else schedule();
    }, Math.max(1000, wait + 100));
  }

  function refresh() {
    if (!visible()) return;
    renderHeading();
    loadBooks();
    if (code && !chartRequest) loadChart();
    schedule();
  }

  function activate(on) {
    if (!on) {
      active = false;
      stop();
      return;
    }
    if (active && heading.parentNode === root) {
      if (visible() && !timer) refresh();
      return;
    }
    active = true;
    mount();
    renderHeading();
    renderBooks();
    renderChart();
    refresh();
  }

  function clearSession() {
    activate(false);
    data = quote = ind = null;
    selected = code = bookError = chartError = '';
    expanded.clear();
    resetView();
    geometry = null;
    heading.replaceChildren();
    books.replaceChildren();
    chartHead.replaceChildren();
    controls.replaceChildren();
    readout.replaceChildren();
    plot.replaceChildren();
    reason.replaceChildren();
    chartFoot.replaceChildren();
    root.replaceChildren();
  }

  document.addEventListener('autoinvest:panes', event => {
    paneEvents = true;
    if (event.detail === null) {
      clearSession();
      return;
    }
    activate(Boolean(event.detail?.includes?.('daytrade')));
  });

  document.addEventListener('autoinvest:tab', event => {
    if (paneEvents) return;
    const tab = typeof event.detail === 'string' ? event.detail : event.detail?.tab;
    if (typeof tab === 'string') activate(tab === 'daytrade');
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') stop();
    else if (active) refresh();
  });

  document.addEventListener('autoinvest:unauthorized', clearSession);

  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => {
      if (visible() && plot.clientWidth && plot.clientWidth !== seen) scheduleDraw();
    }).observe(plot);
  } else {
    window.addEventListener('resize', () => {
      if (visible()) scheduleDraw();
    });
  }

  // 탭 이벤트보다 hidden 속성이 늦게 바뀌는 경우에도 갱신을 시작한다.
  new MutationObserver(() => {
    if (root.hidden) stop();
    else if (active) refresh();
  }).observe(root, { attributes: true, attributeFilter: ['hidden'] });
})();
