(() => {
  'use strict';

  const root = document.getElementById('chart');
  if (!root) return;

  let instruments = [];   // [코드, 이름, 몫]: 지금 들고 있는 종목만(syncHeld)
  const LONG = '360750';   // 장타 종목. 장타를 하나도 안 들고 있을 때의 수익률 비교 기준
  const periods = [
    ['1d', '오늘'], ['5d', '5일'], ['1m', '1개월'],
    ['3m', '3개월'], ['1y', '1년'], ['all', '전체']
  ];
  let bench = [[LONG, 'TIGER 미국S&P500']];   // 수익률 비교에 쓰는 장타 종목
  let seriesNames = ['내 계좌', 'TIGER 미국S&P500'];
  const svgNS = 'http://www.w3.org/2000/svg';
  const number = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });
  const seoulDate = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const seoulTime = new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  const finite = Number.isFinite;
  const list = value => Array.isArray(value) ? value : [];
  const money = value => finite(value) ? `${number.format(value)}원` : '—';
  const sign = value => value > 0 ? '+' : value < 0 ? '−' : '';
  const signedMoney = value => finite(value) ? sign(value) + money(Math.abs(value)) : '—';
  const percent = value => finite(value)
    ? `${sign(value)}${(Math.abs(value) * 100).toFixed(2)}%` : '—';
  const dayKey = time => seoulDate.format(time);
  const dayLabel = date => date.replaceAll('-', '.');
  const clock = time => seoulTime.format(time);
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const round = value => Math.round(value * 100) / 100;
  const cache = new Map();
  const requests = new Map();

  let state = null;
  let active = false;
  let suspended = false;
  let code = null;
  let range = '1d';
  let mode = 'line';
  let equityRange = '1d';
  let timer = 0;
  let frame = 0;
  let session = 0;
  let history = [];

  function node(tag, className, content) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (content !== undefined) element.textContent = content;
    return element;
  }

  function svgNode(tag, attrs, content) {
    const element = document.createElementNS(svgNS, tag);
    for (const [key, value] of Object.entries(attrs)) {
      element.setAttribute(key, String(value));
    }
    if (content !== undefined) element.textContent = content;
    return element;
  }

  function setText(element, value) {
    if (element.textContent !== value) element.textContent = value;
  }

  function message(element, value) {
    setText(element, value || '');
    element.hidden = !value;
  }

  function tone(element, value) {
    element.classList.toggle('gain', finite(value) && value > 0);
    element.classList.toggle('loss', finite(value) && value < 0);
  }

  function group(label, options, onChange, extra = '') {
    const container = node('div', `segments ch-switch ${extra}`);
    container.setAttribute('role', 'group');
    container.setAttribute('aria-label', label);
    const buttons = new Map();
    for (const [value, title, subtitle] of options) {
      const button = node('button');
      button.type = 'button';
      button.setAttribute('aria-pressed', 'false');
      if (subtitle) {
        button.append(node('strong', '', title), node('span', '', subtitle));
      } else {
        button.textContent = title;
      }
      button.addEventListener('click', () => onChange(value));
      buttons.set(value, button);
      container.append(button);
    }
    return {
      element: container,
      buttons,
      select(value) {
        for (const [key, button] of buttons) {
          button.setAttribute('aria-pressed', String(key === value));
        }
      }
    };
  }

  function statusBox() {
    const element = node('p', 'notice warn ch-warning');
    element.setAttribute('role', 'status');
    element.hidden = true;
    return element;
  }

  function makePlot(id, interactive = false) {
    const box = node('div', 'ch-plot');
    const summary = node('p', 'ch-sr');
    summary.id = `ch-${id}-summary`;
    const svg = svgNode('svg', {
      class: interactive ? 'ch-svg ch-interactive' : 'ch-svg',
      role: interactive ? 'slider' : 'img',
      'aria-describedby': summary.id
    });
    const empty = node('p', 'empty ch-empty');
    empty.setAttribute('role', 'status');
    box.append(summary, svg, empty);
    svg.hidden = true;
    svg.setAttribute('hidden', '');
    const plot = { box, svg, summary, empty, model: null };
    if (interactive) {
      svg.setAttribute('tabindex', '0');
      svg.setAttribute('aria-label', '시세 차트, 좌우 방향키로 봉 선택');
      svg.setAttribute('aria-orientation', 'horizontal');
      svg.setAttribute('aria-valuemin', '1');
      svg.setAttribute('aria-valuemax', '1');
      svg.setAttribute('aria-valuenow', '1');
    }
    return plot;
  }

  function clearPlot(plot, content) {
    plot.model = null;
    plot.svg.replaceChildren();
    plot.svg.setAttribute('hidden', '');
    plot.svg.removeAttribute('aria-valuetext');
    setText(plot.summary, '');
    message(plot.empty, content);
  }

  function showPlot(plot, width, height, summary, fragment) {
    plot.svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    plot.svg.setAttribute('width', width);
    plot.svg.setAttribute('height', height);
    plot.svg.replaceChildren(fragment);
    plot.svg.removeAttribute('hidden');
    plot.empty.hidden = true;
    setText(plot.summary, summary);
    if (plot.svg.getAttribute('role') === 'img') {
      plot.svg.setAttribute('aria-label', summary);
    }
  }

  const priceCard = node('article', 'card ch-card');
  const pick = value => {
    if (code === value) return;
    code = value;
    resetCursor();
    update();
  };
  let instrumentsUI = group('보유 종목 선택', instruments, pick, 'ch-instruments');
  instrumentsUI.element.hidden = true;

  const quote = node('div', 'ch-quote');
  const priceHeading = node('h1', 'ch-sr', '종목 시세');
  const priceValue = node('div', 'equity ch-price');
  const changeRow = node('div', 'return-row ch-change');
  const changeValue = node('strong');
  const changeRate = node('strong');
  changeRow.append(node('span', '', '전일 대비'), changeValue, changeRate);
  quote.append(priceHeading, priceValue, changeRow);

  const rangeUI = group('시세 조회 기간', periods, value => {
    if (range === value) return;
    range = value;
    resetCursor();
    update();
  }, 'ch-periods');
  const modeUI = group('차트 유형', [['line', '선'], ['candle', '캔들']], value => {
    if (value === mode || range === '5d') return;
    mode = value;
    renderPrice();
  }, 'ch-modes');
  const toolbar = node('div', 'ch-toolbar');
  const quoteDate = node('span', 'muted ch-date');
  toolbar.append(quoteDate, modeUI.element);
  const priceWarning = statusBox();
  const pricePlot = makePlot('price', true);
  const priceDetail = node('div', 'ch-detail');
  const detailTitle = node('strong', 'ch-detail-title');
  const detailValues = node('div', 'ch-detail-values');
  priceDetail.append(detailTitle, detailValues);
  const priceLegend = node('div', 'ch-legend ch-price-legend');
  const priceDuel = node('div'), assetDuel = node('div');   // 마왕 대 천사
  priceDuel.hidden = assetDuel.hidden = true;
  const duelNote = node('p', 'fine');
  const priceNote = node('p', 'fine');
  const delayNote = node('p', 'fine ch-delay', '시세는 1분쯤 늦을 수 있어요.');
  priceCard.append(
    instrumentsUI.element, quote, rangeUI.element, toolbar, priceWarning,
    pricePlot.box, priceDuel, duelNote, priceDetail, priceLegend, priceNote, delayNote
  );

  const assetCard = node('article', 'card ch-card');
  const assetHead = node('div', 'section-head chart-head');
  const assetUI = group('내 자산 조회 기간', [['1d', '오늘'], ['all', '전체']], value => {
    if (equityRange === value) return;
    equityRange = value;
    update();
  }, 'ch-asset-switch');
  assetHead.append(node('h2', '', '내 자산'), assetUI.element);
  const assetValue = node('div', 'ch-asset-value');
  const assetWarning = statusBox();
  const assetPlot = makePlot('asset');
  const assetNote = node('p', 'fine');
  assetCard.append(assetHead, assetValue, assetWarning, assetPlot.box, assetDuel, assetNote);

  const compareCard = node('article', 'card ch-card');
  const compareHead = node('div', 'section-head');
  compareHead.append(node('h2', '', '수익률 비교'));
  const compareLegend = node('div', 'ch-legend ch-compare-legend');
  const compareWarning = statusBox();
  const comparePlot = makePlot('compare');
  const compareNote = node('p', 'fine');
  compareCard.append(compareHead, compareLegend, compareWarning, comparePlot.box, compareNote);
  root.replaceChildren(priceCard, assetCard, compareCard);

  function visible() {
    return active && !document.hidden && !suspended;
  }

  function chartKey(symbol, period) {
    return `chart?code=${symbol}&range=${period}`;
  }

  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const time = Date.parse(`${value}T00:00:00+09:00`);
    return finite(time) && dayKey(time) === value;
  }

  function parseTime(value) {
    if (typeof value !== 'string') return NaN;
    if (value.length === 10) {
      return validDate(value) ? Date.parse(`${value}T00:00:00+09:00`) : NaN;
    }
    return Date.parse(value);
  }

  function sortedUnique(items) {
    const map = new Map();
    for (const item of items) map.set(item.time, item);
    return Array.from(map.values()).sort((a, b) => a.time - b.time);
  }

  function readHistory(source) {
    const points = [];
    for (const item of list(source)) {
      if (!validDate(item?.date) || !finite(item.equity)) continue;
      points.push({ time: parseTime(item.date), date: item.date, value: item.equity, nav: item.nav });
    }
    return sortedUnique(points);
  }

  function normalize(key, data) {
    if (key === 'equity') {
      if (!Array.isArray(data?.points)) throw new Error('Invalid equity');
      const points = [];
      for (const point of data.points) {
        const time = parseTime(point?.t);
        if (!finite(time) || !finite(point?.equity)) continue;
        points.push({ time, date: dayKey(time), value: point.equity });
      }
      if (data.points.length && !points.length) throw new Error('Invalid points');
      return { points: sortedUnique(points) };
    }

    if (!data || chartKey(data.code, data.range) !== key ||
        !Array.isArray(data.bars) ||
        data.interval !== (['1d', '5d'].includes(data.range) ? 'minute' : 'day')) {
      throw new Error('Invalid chart');
    }
    const bars = [];
    for (const bar of data.bars) {
      const time = parseTime(bar?.t);
      if (!finite(time) || !finite(bar?.c) || bar.c <= 0 ||
          !finite(bar.v) || bar.v < 0) continue;
      const hasOHLC = [bar.o, bar.h, bar.l].every(finite) &&
        bar.l > 0 && bar.l <= Math.min(bar.o, bar.c) && bar.h >= Math.max(bar.o, bar.c);
      if (data.range !== '5d' && !hasOHLC) continue;
      bars.push({
        time, date: dayKey(time), end: time, c: bar.c, v: bar.v,
        o: hasOHLC ? bar.o : null, h: hasOHLC ? bar.h : null,
        l: hasOHLC ? bar.l : null
      });
    }
    if (data.bars.length && !bars.length) throw new Error('Invalid bars');
    const ordered = sortedUnique(bars);
    return {
      bars: ordered,
      minute: data.interval === 'minute',
      date: validDate(data.date) ? data.date : ordered.at(-1)?.date,
      prevClose: finite(data.prevClose) && data.prevClose > 0 ? data.prevClose : null,
      updatedAt: parseTime(data.updatedAt),
      delayed: data.delayed === true
    };
  }

  function requiredKeys() {
    const keys = new Set(code ? [chartKey(code, range)] : []);
    if (equityRange === '1d') keys.add('equity');
    if (history.length >= 2) {
      for (const [symbol] of bench) keys.add(chartKey(symbol, 'all'));
    }
    return keys;
  }

  function interval(key) {
    return state?.marketOpen && (key === 'equity' || key.endsWith('range=1d'))
      ? 20000 : 300000;
  }

  function dueAt(key) {
    const entry = cache.get(key);
    if (!entry) return 0;
    if (entry.error) return entry.at + Math.min(interval(key), 30000);
    return entry.at + interval(key);
  }

  function abortRequest(key) {
    const request = requests.get(key);
    if (!request) return;
    requests.delete(key);
    clearTimeout(request.timeout);
    request.controller.abort();
  }

  function stop() {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    timer = 0;
    frame = 0;
    for (const key of requests.keys()) abortRequest(key);
    endPointer();
  }

  async function load(key) {
    if (!visible() || requests.has(key)) return;
    const controller = new AbortController();
    const request = { controller, session, timeout: 0 };
    requests.set(key, request);
    request.timeout = setTimeout(() => controller.abort(), 15000);
    const current = () => requests.get(key) === request && session === request.session;
    try {
      const response = await fetch(`/api/${key}`, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: controller.signal
      });
      if (!current()) return;
      if (response.status === 401) {
        logout();
        document.dispatchEvent(new CustomEvent('autoinvest:unauthorized'));
        return;
      }
      if (!response.ok) throw new Error('Chart request failed');
      const data = normalize(key, await response.json());
      if (!current() || !visible()) return;
      const previous = cache.get(key)?.data;
      if (data.delayed && !data.bars.length && previous?.bars?.length) {
        cache.set(key, { data: previous, at: Date.now(), error: true });
      } else {
        cache.set(key, { data, at: Date.now(), error: false });
      }
    } catch {
      if (current() && visible()) {
        cache.set(key, { data: cache.get(key)?.data, at: Date.now(), error: true });
      }
    } finally {
      clearTimeout(request.timeout);
      if (current()) {
        requests.delete(key);
        scheduleRender();
        schedule();
      }
    }
  }

  function schedule() {
    clearTimeout(timer);
    if (!visible()) return;
    const keys = requiredKeys();
    for (const key of requests.keys()) {
      if (!keys.has(key)) abortRequest(key);
    }
    const now = Date.now();
    let next = Infinity;
    for (const key of keys) {
      if (requests.has(key)) continue;
      const due = dueAt(key);
      if (due <= now) load(key);
      else next = Math.min(next, due);
    }
    if (finite(next)) {
      timer = setTimeout(schedule, Math.max(50, next - Date.now()));
    }
  }

  function scheduleRender() {
    if (!visible() || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (visible()) render();
    });
  }

  function update() {
    if (!visible()) return;
    schedule();
    scheduleRender();
  }

  function warning(entry, subject) {
    if (entry?.error) {
      return entry.data
        ? `${subject} 갱신에 실패했어요. 마지막 조회 결과를 표시해요.`
        : `${subject}을 불러오지 못했어요. 잠시 후 다시 시도할게요.`;
    }
    if (entry?.data?.delayed) return '시세 갱신이 지연돼 이전 자료를 표시해요.';
    return '';
  }

  function loading(entry) {
    return entry?.error ? '자료를 불러오지 못했어요.' : '불러오고 있어요.';
  }

  function plotWidth(plot) {
    return Math.max(240, Math.floor(plot.box.getBoundingClientRect().width || 294));
  }

  function line(x1, y1, x2, y2, className) {
    return svgNode('line', {
      x1: round(x1), y1: round(y1), x2: round(x2), y2: round(y2), class: className
    });
  }

  function label(x, y, value, anchor = 'start', className = 'ch-axis') {
    return svgNode('text', {
      x: round(x), y: round(y), 'text-anchor': anchor, class: className
    }, value);
  }

  function path(points, x, y) {
    return points.map((point, index) =>
      `${index ? 'L' : 'M'}${round(x(index))} ${round(y(point, index))}`).join('');
  }

  function scale(min, max, top, bottom, minimumPad = 1) {
    const pad = Math.max((max - min) * 0.12, minimumPad);
    const low = min - pad;
    const high = max + pad;
    return {
      low, high,
      y: value => bottom - (value - low) / (high - low) * (bottom - top)
    };
  }

  function addGrid(fragment, bounds, axis, format, count = 4) {
    const { left, right, top, bottom } = bounds;
    for (let i = 0; i <= count; i++) {
      const ratio = i / count;
      const y = top + (bottom - top) * ratio;
      const value = axis.high - (axis.high - axis.low) * ratio;
      fragment.append(
        line(left, y, right, y, 'grid-line'),
        label(bounds.width - 1, y + 3.5, format(value), 'end')
      );
    }
  }

  function addTimeAxis(fragment, points, x, bounds, y, minute, multiDay) {
    const last = points.length - 1;
    const indexes = last === 0 ? [0] : [0, last];
    if (last > 2 && bounds.right - bounds.left >= 205) {
      const mid = Math.floor(last / 2), at = x(mid);
      if (at - bounds.left >= 60 && bounds.right - at >= 60) indexes.splice(1, 0, mid);   // 시간축이라 가운데 점이 끝에 붙으면 글자가 겹친다
    }
    const years = points[0].date.slice(0, 4) !== points[last].date.slice(0, 4);
    for (const index of indexes) {
      const point = points[index];
      let value;
      if (minute && !multiDay) value = clock(index === last ? point.end ?? point.time : point.time);
      else if (minute) value = point.date.slice(5).replace('-', '.');
      else value = dayLabel(point.date).slice(years ? 2 : 5);
      const anchor = last === 0 ? 'middle' : index === 0 ? 'start' : index === last ? 'end' : 'middle';
      const position = last === 0 ? x(0) : index === 0 ? bounds.left : index === last ? bounds.right : x(index);
      fragment.append(label(position, y, value, anchor));
    }
  }

  function legendItem(className, title, value) {
    const item = node('span', 'ch-key');
    const mark = node('i', `ch-mark ${className}`);
    mark.setAttribute('aria-hidden', 'true');
    item.append(mark, node('span', '', title));
    if (value !== undefined) {
      const amount = node('strong', '', percent(value));
      tone(amount, value);
      item.append(amount);
    }
    return item;
  }

  function nearest(points, target, getValue = point => point.time) {
    let lo = 0;
    let hi = points.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (getValue(points[mid]) < target) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && target - getValue(points[lo - 1]) <= getValue(points[lo]) - target) {
      return lo - 1;
    }
    return lo;
  }

  function groupBars(source, size) {
    if (size === 1) return source.map(bar => ({ ...bar }));
    const result = [];
    for (let start = 0; start < source.length; start += size) {
      const first = source[start];
      const bar = { ...first };
      const end = Math.min(source.length, start + size);
      for (let i = start + 1; i < end; i++) {
        const next = source[i];
        bar.h = Math.max(bar.h, next.h);
        bar.l = Math.min(bar.l, next.l);
        bar.v += next.v;
        bar.c = next.c;
        bar.end = next.time;
      }
      result.push(bar);
    }
    return result;
  }

  function attachTrades(source, bars, size, minute) {
    const byDate = new Map();
    source.forEach((bar, index) => {
      let indexes = byDate.get(bar.date);
      if (!indexes) {
        indexes = [];
        byDate.set(bar.date, indexes);
      }
      indexes.push(index);
    });
    const x = UI.focus?.exec;
    for (const trade of [...list(state?.trades), ...list(x?.fills), ...list(x?.direct?.fills)]) {
      if (trade?.code !== code || !['buy', 'sell'].includes(trade.side) ||
          !finite(trade.qty) || trade.qty <= 0) continue;
      const time = parseTime(trade.at);
      if (!finite(time)) continue;
      const indexes = byDate.get(dayKey(time));
      if (!indexes) continue;
      let index = indexes[0];
      if (minute) {
        const minuteTime = Math.floor(time / 60000) * 60000;
        if (minuteTime > source[indexes.at(-1)].time + 60000) continue;
        index = indexes[nearest(indexes, minuteTime, i => source[i].time)];
      }
      const bar = bars[Math.floor(index / size)];
      bar[trade.side] = (bar[trade.side] || 0) + trade.qty;
    }
  }

  function direction(bar, previous) {
    const base = finite(bar.o) ? bar.o : previous;
    return !finite(base) || bar.c === base ? 'ch-flat' : bar.c > base ? 'gain' : 'loss';
  }

  function drawVolumes(fragment, bars, x, step, top, bottom, previous) {
    let max = 0;
    for (const bar of bars) max = Math.max(max, bar.v);
    const paths = { gain: [], loss: [], 'ch-flat': [] };
    bars.forEach((bar, index) => {
      if (bar.v > 0 && max > 0) {
        const height = Math.max(0.7, bar.v / max * (bottom - top));
        paths[direction(bar, index ? bars[index - 1].c : previous)]
          .push(`M${round(x(index))} ${bottom}v-${round(height)}`);
      }
    });
    for (const [color, segments] of Object.entries(paths)) {
      if (segments.length) fragment.append(svgNode('path', {
        d: segments.join(''), class: `ch-volume ${color}`,
        'stroke-width': round(clamp(step * 0.72, 0.45, 12))
      }));
    }
  }

  function drawCandles(fragment, bars, x, y, step) {
    const bodyWidth = clamp(step * 0.68, 1.3, 13);
    bars.forEach((bar, index) => {
      const center = x(index);
      const color = direction(bar);
      const top = Math.min(y(bar.o), y(bar.c));
      const height = Math.max(1.2, Math.abs(y(bar.o) - y(bar.c)));
      fragment.append(
        line(center, y(bar.h), center, y(bar.l), `ch-wick ${color}`),
        svgNode('rect', {
          x: round(center - bodyWidth / 2), y: round(top),
          width: round(bodyWidth), height: round(height), class: `ch-body ${color}`
        })
      );
    });
  }

  function drawTrades(fragment, bars, x, y, candle, bounds) {
    let buy = false;
    let sell = false;
    bars.forEach((bar, index) => {
      const center = x(index);
      for (const side of ['buy', 'sell']) {
        if (!bar[side]) continue;
        const buying = side === 'buy';
        if (buying) buy = true;
        else sell = true;
        const base = y(candle ? (buying ? bar.l : bar.h) : bar.c);
        const tip = clamp(base + (buying ? 4 : -4), bounds.top - 2, bounds.bottom + 2);
        const edge = tip + (buying ? 8 : -8);
        const marker = svgNode('path', {
          d: `M${round(center)} ${round(tip)}L${round(center - 4.5)} ${round(edge)}H${round(center + 4.5)}Z`,
          class: `ch-trade ${buying ? 'gain' : 'loss'}`
        });
        marker.append(svgNode('title', {}, `${buying ? '매수' : '매도'} ${number.format(bar[side])}주`));
        fragment.append(marker);
      }
    });
    if (buy) priceLegend.append(legendItem('ch-buy-mark', '매수'));
    if (sell) priceLegend.append(legendItem('ch-sell-mark', '매도'));
  }

  let cursorTime = null;
  let pointerId = null;
  let pointerFrame = 0;
  let pointerX = 0;

  function endPointer() {
    if (pointerId !== null && pricePlot.svg.hasPointerCapture(pointerId)) {
      pricePlot.svg.releasePointerCapture(pointerId);
    }
    pointerId = null;
    cancelAnimationFrame(pointerFrame);
    pointerFrame = 0;
  }

  function resetCursor() {
    endPointer();
    cursorTime = null;
    pricePlot.model = null;
  }

  function barTime(bar, minute) {
    const start = dayLabel(bar.date);
    if (minute) {
      return `${start} ${clock(bar.time)}${bar.end !== bar.time ? `~${clock(bar.end)}` : ''}`;
    }
    return bar.end !== bar.time ? `${start}~${dayLabel(dayKey(bar.end))}` : start;
  }

  function cursorIndex(model) {
    if (cursorTime === null) return model.bars.length - 1;
    const index = nearest(model.bars, cursorTime);
    if (index > 0 && model.bars[index - 1].end >= cursorTime &&
        model.bars[index].time > cursorTime) return index - 1;
    return index;
  }

  function drawCursor() {
    const model = pricePlot.model;
    if (!model) return;
    const { bars, x, y, crosshair, bounds, volumeBottom, minute } = model;
    const index = cursorIndex(model);
    const bar = bars[index];
    const cx = x(index);
    const cy = y(bar.c);
    crosshair.replaceChildren();
    if (cursorTime !== null) {
      crosshair.append(
        line(cx, bounds.top, cx, volumeBottom, 'ch-cross'),
        line(bounds.left, cy, bounds.right, cy, 'ch-cross'),
        svgNode('circle', { cx: round(cx), cy: round(cy), r: 4, class: 'ch-cursor-dot' })
      );
    }
    const title = barTime(bar, minute);
    const values = [];
    if (finite(bar.o)) {
      values.push(['시가', money(bar.o)], ['고가', money(bar.h)], ['저가', money(bar.l)]);
    }
    values.push(['종가', money(bar.c)], ['거래량', `${number.format(bar.v)}주`]);
    if (bar.buy) values.push(['매수', `${number.format(bar.buy)}주`, 'gain']);
    if (bar.sell) values.push(['매도', `${number.format(bar.sell)}주`, 'loss']);
    const description = `${title}, ${values.map(([key, value]) => `${key} ${value}`).join(', ')}`;
    pricePlot.svg.setAttribute('aria-valuemax', String(bars.length));
    pricePlot.svg.setAttribute('aria-valuenow', String(index + 1));
    pricePlot.svg.setAttribute('aria-valuetext', description);
    setText(detailTitle, title);
    const fragment = document.createDocumentFragment();
    for (const [key, value, color] of values) {
      const item = node('span', 'ch-field');
      item.append(node('span', '', key), node('strong', color || '', value));
      fragment.append(item);
    }
    detailValues.replaceChildren(fragment);
    priceDetail.hidden = false;
  }

  function selectAt(clientX) {
    const model = pricePlot.model;
    if (!model) return;
    const rect = pricePlot.svg.getBoundingClientRect();
    if (!rect.width) return;
    const position = (clientX - rect.left) * model.bounds.width / rect.width;
    const index = clamp(Math.round((position - model.x(0)) / model.step), 0, model.bars.length - 1);
    const time = model.bars[index].time;
    if (cursorTime !== time) {
      cursorTime = time;
      drawCursor();
    }
  }

  pricePlot.svg.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || !pricePlot.model) return;
    pointerId = event.pointerId;
    pricePlot.svg.setPointerCapture(pointerId);
    selectAt(event.clientX);
  });

  pricePlot.svg.addEventListener('pointermove', event => {
    if (event.pointerId !== pointerId) return;
    pointerX = event.clientX;
    if (!pointerFrame) {
      pointerFrame = requestAnimationFrame(() => {
        pointerFrame = 0;
        if (pointerId !== null) selectAt(pointerX);
      });
    }
  });

  pricePlot.svg.addEventListener('pointerup', event => {
    if (event.pointerId !== pointerId) return;
    selectAt(event.clientX);
    endPointer();
  });

  for (const name of ['pointercancel', 'lostpointercapture']) {
    pricePlot.svg.addEventListener(name, event => {
      if (event.pointerId === pointerId) endPointer();
    });
  }

  pricePlot.svg.addEventListener('keydown', event => {
    const model = pricePlot.model;
    if (!model || event.altKey || event.metaKey || event.ctrlKey) return;
    let index = cursorIndex(model);
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowDown':
        index--;
        break;
      case 'ArrowRight':
      case 'ArrowUp':
        index++;
        break;
      case 'Home':
        index = 0;
        break;
      case 'End':
        index = model.bars.length - 1;
        break;
      case 'Escape':
        cursorTime = null;
        drawCursor();
        event.preventDefault();
        return;
      default:
        return;
    }
    event.preventDefault();
    cursorTime = model.bars[clamp(index, 0, model.bars.length - 1)].time;
    drawCursor();
  });

  function renderPrice() {
    if (!visible()) return;
    const entry = cache.get(chartKey(code, range));
    const data = entry?.data;
    const source = data?.bars || [];
    const holding = UI.held(state).find(item => item?.code === code);
    const candle = mode === 'candle' && range !== '5d';
    const instrument = instruments.find(item => item[0] === code);
    for (const element of [quote, rangeUI.element, toolbar, delayNote]) element.hidden = !instrument;
    if (!instrument) {
      message(priceWarning, ''); message(priceNote, '');
      priceLegend.hidden = priceDetail.hidden = priceDuel.hidden = duelNote.hidden = true;
      clearPlot(pricePlot, state ? '지금 들고 있는 종목이 없어요. 사면 여기에 차트가 나와요.' : '불러오고 있어요.');
      return;
    }
    const latest = source.at(-1);
    const current = latest?.c ?? (finite(holding?.price) && holding.price > 0 ? holding.price : null);
    const previous = data?.prevClose;
    const change = finite(current) && finite(previous) ? current - previous : null;
    instrumentsUI.select(code);
    rangeUI.select(range);
    modeUI.select(candle ? 'candle' : 'line');
    modeUI.buttons.get('candle').disabled = range === '5d';
    setText(priceHeading, `${instrument[1]} 현재가`);
    setText(priceValue, money(current));
    setText(changeValue, signedMoney(change));
    setText(changeRate, finite(change) ? `(${percent(change / previous)})` : '');
    for (const element of [priceValue, changeValue, changeRate]) tone(element, change);
    message(priceWarning, warning(entry, '시세 차트'));
    priceLegend.replaceChildren();
    priceLegend.hidden = true;
    priceDetail.hidden = true;
    const today = dayKey(Date.now());
    let dateText = '';
    if (range === '1d' && data?.date) {
      dateText = `${data.date !== today ? '직전 거래일 · ' : ''}${dayLabel(data.date)}`;
    } else if (source.length) {
      dateText = `${dayLabel(source[0].date).slice(2)} ~ ${dayLabel(latest.date).slice(2)}`;
    }
    setText(quoteDate, dateText);
    const notes = [];
    if (range === '5d') notes.push('5일은 선 차트만 지원해요.');
    if (data && !data.minute) notes.push('과거 가격은 분배금을 반영한 수정주가예요.');
    if (finite(data?.updatedAt)) {
      notes.push(`${dayLabel(dayKey(data.updatedAt))} ${clock(data.updatedAt)} 기준`);
    }
    // 5일 차트에는 시가가 없어서 앞 가격과 견준다
    const raw = range === '5d' ? UI.steps(source.map(bar => [bar.time, bar.c])) : source.map(bar => [bar.time, bar.o, bar.h, bar.l, bar.c]);
    UI.duel(priceDuel, raw, true, `${code} ${range}`);
    setText(duelNote, `${range === '5d' ? '오른 구간은 마왕, 내린 구간은 천사예요. 앞 가격보다 움직인 폭을' : '오른 봉은 마왕, 내린 봉은 천사예요. 봉 몸통 크기를'} 더해 견줬고, 수익률이나 오를 확률이 아니에요. 같은 편이 이어지면 부하가 따라와요.`);
    duelNote.hidden = priceDuel.hidden;
    if (!source.length) {
      clearPlot(pricePlot, data ? '아직 표시할 시세가 없어요.' : loading(entry));
      message(priceNote, notes.join(' '));
      return;
    }

    const width = plotWidth(pricePlot);
    const height = 284;
    const bounds = { width, left: 6, right: width - 58, top: 15, bottom: 186 };
    const available = bounds.right - bounds.left;
    const maxCandles = Math.min(120, Math.max(1, Math.floor(available / 3.2)));
    const size = candle ? Math.ceil(source.length / maxCandles) : 1;
    const bars = groupBars(source, size);
    attachTrades(source, bars, size, data.minute);
    if (size > 1) notes.unshift(`최대 ${size}개 봉을 하나로 묶어 표시해요.`);
    const step = available / bars.length;
    const x = index => bounds.left + step * (index + 0.5);
    let min = Infinity;
    let max = -Infinity;
    for (const bar of bars) {
      min = Math.min(min, candle ? bar.l : bar.c);
      max = Math.max(max, candle ? bar.h : bar.c);
    }
    if (range === '1d' && finite(previous)) {
      min = Math.min(min, previous);
      max = Math.max(max, previous);
    }
    const axis = scale(min, max, bounds.top, bounds.bottom, Math.max(2, max * 0.0001));
    const y = axis.y;
    const fragment = document.createDocumentFragment();
    addGrid(fragment, bounds, axis, value => number.format(value));

    if (range === '1d' && finite(previous)) {
      fragment.append(line(bounds.left, y(previous), bounds.right, y(previous), 'ch-reference ch-previous'));
      priceLegend.append(legendItem('ch-prev-mark', `전일 종가 ${money(previous)}`));
    }
    const average = holding?.avgPrice;
    if (holding?.qty > 0 && finite(average) && average > 0 &&
        average >= axis.low && average <= axis.high) {
      fragment.append(line(bounds.left, y(average), bounds.right, y(average), 'ch-reference ch-average'));
      priceLegend.append(legendItem('ch-avg-mark', `내 평균 ${money(average)}`));
    }

    if (candle) {
      drawCandles(fragment, bars, x, y, step);
      if (window.Devil) for (const i of UI.heroes(bars.map(bar => [0, bar.o, bar.h, bar.l, bar.c]))) {
        const bar = bars[i], up = bar.c > bar.o;
        fragment.append(Devil.mark(up, clamp(x(i), 11, bounds.right - 8), clamp(up ? y(bar.h) - 13 : y(bar.l) + 13, 10, bounds.bottom), 22));
      }
    } else {
      const difference = latest.c - (range === '1d' && finite(previous) ? previous : source[0].c);
      const color = difference > 0 ? 'gain' : difference < 0 ? 'loss' : 'ch-flat';
      fragment.append(svgNode('path', {
        d: path(bars, x, bar => y(bar.c)), class: `chart-line ch-price-line ${color}`
      }));
      fragment.append(svgNode('circle', {
        cx: round(x(bars.length - 1)), cy: round(y(latest.c)), r: 3.5,
        class: `chart-dot ${color}`
      }));
      if (difference && window.Devil) fragment.append(Devil.mark(difference > 0, bounds.right - 11, clamp(y(latest.c) + (difference > 0 ? -17 : 17), 11, bounds.bottom), 24));
    }

    drawTrades(fragment, bars, x, y, candle, bounds);
    const volumeTop = 211;
    const volumeBottom = 258;
    fragment.append(
      line(bounds.left, 202, bounds.right, 202, 'ch-divider'),
      label(width - 1, volumeTop + 9, '거래량', 'end'),
      line(bounds.left, volumeBottom, bounds.right, volumeBottom, 'ch-divider')
    );
    drawVolumes(fragment, bars, x, step, volumeTop, volumeBottom, previous);
    addTimeAxis(fragment, bars, x, bounds, 277, data.minute, range === '5d');
    const crosshair = svgNode('g', { 'aria-hidden': 'true' });
    fragment.append(crosshair);
    const summary = `${instrument[1]} ${periods.find(item => item[0] === range)[1]} ` +
      `${candle ? '캔들' : '선'} 차트. ${barTime(source[0], data.minute)} 종가 ${money(source[0].c)}, ` +
      `${barTime(latest, data.minute)} 종가 ${money(latest.c)}. ` +
      '차트를 누르거나 좌우 방향키로 시세와 거래량을 확인할 수 있어요.';
    showPlot(pricePlot, width, height, summary, fragment);
    pricePlot.model = { bars, x, y, step, crosshair, bounds, volumeBottom, minute: data.minute };
    if (cursorTime !== null && (cursorTime < bars[0].time || cursorTime > bars.at(-1).end)) {
      cursorTime = null;
    }
    drawCursor();
    priceLegend.hidden = !priceLegend.childElementCount;
    message(priceNote, notes.join(' '));
  }

  function drawSeries(plot, points, comparison, minute) {
    const width = plotWidth(plot);
    const height = 193;
    const bounds = {
      width, left: 6, right: width - (comparison ? 58 : 79), top: 14, bottom: 164
    };
    const first = points[0];
    const last = points.at(-1);
    const duration = last.time - first.time;
    const x = index => duration > 0
      ? bounds.left + (points[index].time - first.time) / duration * (bounds.right - bounds.left)
      : (bounds.left + bounds.right) / 2;
    let min = comparison ? 0 : Infinity;
    let max = comparison ? 0 : -Infinity;
    for (const point of points) {
      for (const value of point.values) {
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
    }
    const axis = scale(min, max, bounds.top, bounds.bottom, comparison ? 0.0001 : 2);
    const fragment = document.createDocumentFragment();
    const format = comparison
      ? value => `${(value * 100).toFixed(2)}%`
      : value => number.format(value);
    addGrid(fragment, bounds, axis, format, 3);
    if (comparison) {
      fragment.append(line(bounds.left, axis.y(0), bounds.right, axis.y(0), 'ch-reference ch-previous'));
    }
    const seriesCount = first.values.length;
    for (let index = seriesCount - 1; index >= 0; index--) {
      const color = comparison ? `ch-series-${index}` : 'ch-series-0';
      const d = path(points, x, point => axis.y(point.values[index]));
      fragment.append(
        svgNode('path', { d, class: `chart-line ch-series ${color}` }),
        svgNode('circle', {
          cx: round(x(points.length - 1)), cy: round(axis.y(last.values[index])),
          r: 3.6, class: `chart-dot ${color}`
        })
      );
    }
    const move = !comparison && points.length > 1 ? last.values[0] - points.at(-2).values[0] : 0;
    if (move && window.Devil) fragment.append(Devil.mark(move > 0, bounds.right - 11, clamp(axis.y(last.values[0]) + (move > 0 ? -17 : 17), 11, bounds.bottom), 24));
    addTimeAxis(fragment, points, x, bounds, 185, minute, false);
    const date = point => minute ? `${dayLabel(point.date)} ${clock(point.time)}` : dayLabel(point.date);
    const summary = comparison
      ? `${date(first)}을 0%로 맞춘 ${date(last)} 수익률. ` +
        seriesNames.map((title, index) => `${title} ${percent(last.values[index])}`).join(', ')
      : `총 평가금액은 ${date(first)} ${money(first.values[0])}에서 ` +
        `${date(last)} ${money(last.values[0])}입니다. 최저 ${money(min)}, 최고 ${money(max)}.`;
    showPlot(plot, width, height, summary, fragment);
  }

  function renderAsset() {
    assetUI.select(equityRange);
    const today = dayKey(Date.now());
    const intraday = equityRange === '1d';
    const entry = intraday ? cache.get('equity') : null;
    const points = intraday
      ? (entry?.data?.points || []).filter(point => point.date === today)
      : history;
    message(assetWarning, warning(entry, '자산 기록'));
    UI.duel(assetDuel, UI.steps(UI.levels(points)), true, equityRange);
    const latest = points.at(-1);
    setText(assetValue, money(state?.equity ?? latest?.value));
    if (!points.length) {
      const content = intraday && !entry?.data
        ? loading(entry) : intraday ? '오늘 쌓인 기록이 없어요. 지난 기록은 "전체"에서 볼 수 있어요.' : '아직 자산 기록이 없어요.';
      clearPlot(assetPlot, content);
      message(assetNote, '');
      return;
    }
    drawSeries(assetPlot, points.map(point => ({ ...point, values: [point.value] })), false, intraday);
    const first = points[0];
    const delta = latest.value - first.value;
    const period = intraday
      ? `${dayLabel(today)} ${clock(first.time)}~${clock(latest.time)}`
      : `${dayLabel(first.date)} ~ ${dayLabel(latest.date)}`;
    assetNote.replaceChildren(node('span', '', period));
    if (points.length > 1) {
      const amount = node('strong', '', signedMoney(delta));
      tone(amount, delta);
      assetNote.append(document.createTextNode(' · '), amount);
    }
    assetNote.hidden = false;
  }

  function renderComparison() {
    compareLegend.replaceChildren();
    compareLegend.hidden = true;
    message(compareNote, '');
    message(compareWarning, '');
    if (history.length < 2) {
      clearPlot(comparePlot, '비교는 내일부터 표시돼요.');
      return;
    }
    const entries = bench.map(([symbol]) => cache.get(chartKey(symbol, 'all')));
    const failed = entries.some(entry => entry?.error);
    const delayed = entries.some(entry => entry?.data?.delayed);
    if (failed) {
      message(compareWarning, entries.every(entry => entry?.data)
        ? '비교 시세 갱신에 실패했어요. 마지막 조회 결과를 표시해요.'
        : '비교 시세를 불러오지 못했어요. 잠시 후 다시 시도할게요.');
    } else if (delayed) {
      message(compareWarning, '일부 시세가 지연돼 이전 자료를 표시해요.');
    }
    if (entries.some(entry => !entry?.data)) {
      clearPlot(comparePlot, failed ? '비교 자료를 불러오지 못했어요.' : '비교 자료를 불러오고 있어요.');
      return;
    }

    const prices = entries.map(entry => new Map(entry.data.bars.map(bar => [bar.date, bar.c])));
    const common = [], useNav = history.every(point => point.nav > 0);   // 기준가가 있으면 그것으로: 입금·출금은 수익이 아니다
    for (const point of history) {
      const closes = prices.map(map => map.get(point.date));
      if (!closes.every(finite)) continue;
      common.push({ time: point.time, date: point.date, values: [useNav ? point.nav : point.value, ...closes] });
    }
    if (common.length < 2) {
      clearPlot(comparePlot, '같은 거래일의 자료가 이틀 이상 쌓이면 비교할 수 있어요.');
      return;
    }
    const base = common[0];
    if (base.values.some(value => value <= 0)) {
      clearPlot(comparePlot, '시작일 평가금액이 없어 수익률을 계산할 수 없어요.');
      return;
    }
    const points = common.map(point => ({
      ...point,
      values: point.values.map((value, index) => value / base.values[index] - 1)
    }));
    const last = points.at(-1);
    seriesNames.forEach((title, index) => {
      compareLegend.append(legendItem(`ch-series-${index}`, title, last.values[index]));
    });
    compareLegend.hidden = false;
    drawSeries(comparePlot, points, true, false);
    const start = base.date === history[0].date ? '첫 기록일' : '첫 공통 거래일';
    message(compareNote,
      `${start} ${dayLabel(base.date)}을 0%로 놓고 ${dayLabel(last.date)}까지 비교했어요. ETF는 분배금을 반영한 가격이에요.`);
  }

  function render() {
    if (!visible()) return;
    renderPrice();
    renderAsset();
    renderComparison();
  }

  function logout() {
    session++;
    active = false;
    stop();
    state = null;
    history = [];
    cache.clear();
    code = null;
    syncHeld();
    range = '1d';
    mode = 'line';
    equityRange = '1d';
    resetCursor();
    for (const plot of [pricePlot, assetPlot, comparePlot]) clearPlot(plot, '');
    for (const element of [
      priceValue, changeValue, changeRate, quoteDate, priceNote, priceWarning,
      detailTitle, detailValues, priceLegend, assetValue, assetWarning,
      assetNote, compareLegend, compareWarning, compareNote
    ]) {
      element.replaceChildren();
      tone(element, null);
    }
    priceDetail.hidden = true;
    priceLegend.hidden = true;
    compareLegend.hidden = true;
    for (const element of [priceWarning, assetWarning, compareWarning]) element.hidden = true;
    setText(priceHeading, '종목 시세');
    pricePlot.svg.setAttribute('aria-valuenow', '1');
    pricePlot.svg.setAttribute('aria-valuemax', '1');
    for (const plot of [assetPlot, comparePlot]) plot.svg.removeAttribute('aria-label');
    instrumentsUI.select(code);
    rangeUI.select(range);
    modeUI.select(mode);
    modeUI.buttons.get('candle').disabled = false;
    assetUI.select(equityRange);
  }

  document.addEventListener('autoinvest:state', event => {
    const next = event.detail;
    if (!next || typeof next !== 'object') return;
    const wasOpen = state?.marketOpen;
    state = next;
    history = readHistory(next.equityHistory);
    syncHeld();
    if (wasOpen !== undefined && wasOpen !== next.marketOpen) {
      for (const [key, entry] of cache) {
        if (key === 'equity' || key.endsWith('range=1d')) entry.at = 0;
      }
    }
    update();
  });

  // 들고 있는 종목이 바뀌면 위쪽 버튼과 비교 대상을 다시 만든다
  function syncHeld() {
    const rows = (state ? UI.held(state) : []).filter((item, i, all) => all.findIndex(other => other.code === item.code) === i), tag = { top5: '단타 top5', direct: '직접 매매', '': '장타' };
    const next = rows.map(item => [item.code, item.name, tag[item.role]]);
    if (JSON.stringify(next) === JSON.stringify(instruments)) return;
    instruments = next;
    const long = rows.filter(item => !item.role).map(item => [item.code, item.name]);
    bench = long.length ? long : [[LONG, 'TIGER 미국S&P500']];
    seriesNames = ['내 계좌', ...bench.map(item => item[1])];
    const fresh = group('보유 종목 선택', instruments, pick, 'ch-instruments');
    fresh.element.hidden = !instruments.length;
    instrumentsUI.element.replaceWith(fresh.element);
    instrumentsUI = fresh;
    if (!instruments.some(item => item[0] === code)) {
      code = instruments[0]?.[0] || null;
      resetCursor();
    }
  }
  window.addEventListener('ai:focus', () => {
    if (!state) return;
    const before = JSON.stringify(instruments);
    syncHeld();
    if (before !== JSON.stringify(instruments)) update();
  });

  document.addEventListener('autoinvest:tab', event => {
    if (event.detail === null) {
      logout();
      return;
    }
    active = event.detail === 'chart';
    if (active) update();
    else stop();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else update();
  });

  window.addEventListener('pagehide', () => {
    suspended = true;
    stop();
  });

  window.addEventListener('pageshow', () => {
    suspended = false;
    update();
  });

  window.addEventListener('online', () => {
    for (const entry of cache.values()) {
      if (entry.error) entry.at = 0;
    }
    update();
  });

  if (typeof ResizeObserver !== 'undefined') {
    const widths = new WeakMap();
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        const width = Math.floor(entry.contentRect.width);
        if (width > 0 && widths.get(entry.target) !== width) {
          widths.set(entry.target, width);
          scheduleRender();
        }
      }
    });
    for (const plot of [pricePlot, assetPlot, comparePlot]) observer.observe(plot.box);
  } else {
    window.addEventListener('resize', scheduleRender);
  }

  instrumentsUI.select(code);
  rangeUI.select(range);
  modeUI.select(mode);
  assetUI.select(equityRange);
  priceDetail.hidden = true;
  priceLegend.hidden = true;
  compareLegend.hidden = true;
})();
