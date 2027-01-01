'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const PHONE = location.host === 'appassets.androidplatform.net';
  const number = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });
  const dateParts = new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  const dateTime = { format: d => { const p = Object.fromEntries(dateParts.formatToParts(d).map(x => [x.type, x.value])); return `${p.month}.${p.day} ${p.hour}:${p.minute}`; } };
  const clock = new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit',
    second: '2-digit', hourCycle: 'h23'
  });
  const finite = Number.isFinite;
  const list = value => Array.isArray(value) ? value : [];
  const money = value => finite(value) ? `${number.format(value)}원` : '—';
  const sign = value => value > 0 ? '+' : value < 0 ? '−' : '';
  const signedMoney = value => finite(value) ? sign(value) + money(Math.abs(value)) : '—';
  const percent = (value, signed = false, digits = 2) => {
    if (!finite(value)) return '—';
    return `${signed ? sign(value) : value < 0 ? '−' : ''}${(Math.abs(value) * 100).toFixed(digits)}%`;
  };
  const compactPercent = value => finite(value)
    ? `${Number((value * 100).toFixed(6))}%` : '—';
  const stamp = (value, formatter = dateTime) => {
    if (!value) return '—';
    const date = new Date(value);
    return finite(date.getTime()) ? formatter.format(date) : '—';
  };
  const day = value => {
    if (!value) return '—';
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    return match ? `${match[1]}.${match[2]}.${match[3]}` : '—';
  };
  const text = (id, value) => { $(id).textContent = value ?? '—'; };
  const show = (id, visible) => { $(id).hidden = !visible; };
  function node(tag, className, content) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (content !== undefined) element.textContent = content;
    return element;
  }
  function tone(element, value) {
    element.classList.toggle('gain', finite(value) && value > 0);
    element.classList.toggle('loss', finite(value) && value < 0);
    return element;
  }
  function metric(id, value, formatted) {
    text(id, formatted);
    tone($(id), value);
  }
  function message(id, value) {
    if ($(id).textContent !== (value || '')) text(id, value || '');   // 같은 문구를 10초마다 다시 쓰면 화면 읽기 프로그램이 반복해서 읽는다
    show(id, Boolean(value));
  }
  function empty(content) {
    if (!window.Devil) return node('p', 'empty', content);
    const box = node('div', 'empty dv-empty'), face = node('span', 'dv-box');
    face.innerHTML = Devil.svg('sleep', '쉬는 마왕');
    box.append(face, node('span', '', content));
    return box;
  }
  function fact(label, value, colorValue) {
    const row = node('div');
    const detail = node('dd', '', value);
    if (finite(colorValue)) tone(detail, colorValue);
    row.append(node('dt', '', label), detail);
    return row;
  }
  function pair(left, right, className = 'item-line') {
    const row = node('div', className);
    row.append(left, right);
    return row;
  }

  const emit = (name, detail) => document.dispatchEvent(new CustomEvent(`autoinvest:${name}`, { detail }));

  let state = null;
  let screen = 'loading';
  let tab = 'home';
  // 펼친 폴드·태블릿처럼 넓은 화면에서는 두 화면(왼쪽 left, 오른쪽 tab)을 함께 보여준다
  const wide = matchMedia('(min-width: 680px)');
  const TABS = ['home', 'report', 'chart', 'lab', 'daytrade', 'holdings', 'history', 'settings'];
  const saved = (() => {
    try { return JSON.parse(localStorage.getItem('autoinvest-panes')) || {}; } catch { return {}; }
  })();
  let left = TABS.includes(saved.left) ? saved.left : 'home';
  let dual = saved.dual !== false;
  const twoPane = () => wide.matches && dual;
  const visible = name => tab === name || (twoPane() && left === name);
  let period = 'all';
  let historyType = 'all';
  let historyLimit = 30;
  let settingsDirty = false;
  let dialogAction = null;
  let pendingLimit = null;
  let busy = false;
  let stateRequest = null;
  let backtestRequest = null;
  let backtestLoaded = false;
  let backtestData = null;
  let goalDirty = false;
  let goalPeriod = 'week';
  const G = window.AutoGoal;
  const goalText = g => g ? `${G.NAME[g.period]} ${+(g.rate * 100).toFixed(2)}%` : '';
  let session = 0;
  let lastSuccess = 0;
  let connectionError = '';
  let toastTimer;
  let pollTimer;
  let retryUntil = 0;
  let retryTimer;
  let uncertain = false;

  class ApiError extends Error {
    constructor(status, detail, retryAfter = 0) {
      super(detail);
      this.status = status;
      this.retryAfter = retryAfter;
    }
  }
  async function api(path, body, signal) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal) signal.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(abort, 12000);
    try {
      const options = {
        method: body === undefined ? 'GET' : 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: controller.signal
      };
      if (body !== undefined) {
        options.headers['Content-Type'] = 'application/json';
        options.headers['X-AutoInvest'] = '1';
        if (PHONE) options.headers['x-autoinvest-body'] = encodeURIComponent(JSON.stringify(body));
        else options.body = JSON.stringify(body);
      }
      const response = await fetch(`/api/${path}`, options);
      let data;
      try {
        data = await response.json();
      } catch {
        if (response.ok) throw new ApiError(502, '서버 응답을 읽을 수 없어요.');
      }
      if (!response.ok) {
        const header = response.headers.get('Retry-After');
        const seconds = header && /^\d+$/.test(header)
          ? Number(header) : Math.ceil((Date.parse(header) - Date.now()) / 1000);
        throw new ApiError(response.status,
          typeof data?.error === 'string' ? data.error : '요청을 처리하지 못했어요.',
          finite(seconds) ? Math.max(0, seconds) : 0);
      }
      if (!data || typeof data !== 'object') throw new ApiError(502, '서버 응답을 확인해 주세요.');
      return data;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(0, PHONE ? '엔진이 준비 중이에요. 잠시 뒤 다시 시도해 주세요.' : '서버에 연결할 수 없어요. PC가 켜져 있는지, 인터넷이 연결되어 있는지 확인해 주세요.');
    } finally {
      clearTimeout(timeout);
      if (signal) signal.removeEventListener('abort', abort);
    }
  }
  function errorText(error) {
    if (error.status === 403) return 'PIN이 올바르지 않아요. 다시 입력해 주세요.';
    if (error.status === 429) return error.retryAfter
      ? `시도 횟수가 너무 많아요. ${error.retryAfter}초 후 다시 시도해 주세요.`
      : error.message;
    return error.message || '요청을 처리하지 못했어요.';
  }
  function throttle(error) {
    if (error.status !== 429 || !error.retryAfter) return;
    retryUntil = Date.now() + error.retryAfter * 1000;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryUntil = 0;
      updateButtons();
    }, Math.min(error.retryAfter * 1000 + 100, 2147483647));
    updateButtons();
  }
  function toast(content) {
    clearTimeout(toastTimer);
    message('toast', content);
    toastTimer = setTimeout(() => show('toast', false), 3500);
  }
  function setScreen(next) {
    screen = next;
    for (const name of ['loading', 'login', 'app']) show(name, name === next);
    show('nav', next === 'app');
    show('emergency', next === 'app');
    updateConnection();
  }
  function updateConnection() {
    let warning = connectionError;
    if (!navigator.onLine) warning = '오프라인이에요. 인터넷 연결을 확인해 주세요.';
    if (!warning && screen === 'app' && state) {
      const updatedAt = Date.parse(state.updatedAt);
      if (Date.now() - lastSuccess > 30000) {
        warning = '갱신이 지연되고 있어요. 마지막 조회 결과입니다.';
      } else if (!finite(updatedAt) || Date.now() - updatedAt > 120000) {
        warning = `오래된 데이터예요. 마지막 갱신 ${stamp(state.updatedAt)}`;
      }
    }
    if (uncertain && screen === 'app') {
      warning = '요청 처리 여부를 확인하지 못했어요. 다시 연결해 상태를 확인해 주세요.';
    }
    text('connection-message', warning);
    show('connection', Boolean(warning));
    show('retry', screen !== 'login');
  }
  function updateButtons() {
    const limited = Date.now() < retryUntil;
    $('login-form').querySelector('button').disabled = busy || limited;
    $('confirm-action').disabled = busy || (limited && ['resume', 'settings'].includes(dialogAction));
    $('liquidate').disabled = busy;
    $('cancel').disabled = busy;
    $('dialog-pin').disabled = busy;
    $('login-pin').disabled = busy;
    $('toggle-run').disabled = busy || uncertain;
    $('settings-form').querySelector('button').disabled = busy || uncertain;
    $('logout').disabled = busy;
    $('emergency').disabled = busy;
    $('refresh').disabled = busy || Boolean(stateRequest);
    $('retry').disabled = busy || Boolean(stateRequest);
    $('backtest-reload').disabled = Boolean(backtestRequest) || busy;
    $('refresh').classList.toggle('spinning', Boolean(stateRequest));
  }
  function cancelReads() {
    stateRequest?.abort();
    backtestRequest?.abort();
    stateRequest = null;
    backtestRequest = null;
  }
  function closeDialog() {
    if ($('confirm').open) $('confirm').close();
    $('dialog-pin').value = '';
    message('dialog-error', '');
    dialogAction = null;
    pendingLimit = null;
  }
  function loginScreen(reason = '') {
    session++;
    cancelReads();
    closeDialog();
    state = null;
    dayFills = []; fillsSeen = null;
    lastSuccess = 0;
    uncertain = false;
    connectionError = '';
    settingsDirty = false;
    backtestLoaded = false;
    historyLimit = 30;
    $('login-pin').value = '';
    closePinForm();
    $('limit-input').value = '';
    for (const id of ['holding-list', 'order-list', 'history-list', 'backtest-result', 'equity-chart']) {
      $(id).replaceChildren();
    }
    document.body.classList.remove('wide', 'two');
    emit('panes', null);
    emit('tab', null);
    show('toast', false);
    message('login-error', reason);
    setScreen('login');
    updateButtons();
    window.scrollTo(0, 0);
  }
  function acceptState(data) {
    if (!['running', 'paused', 'halted'].includes(data.status) || !finite(data.equity)) {
      throw new ApiError(502, '운용 데이터를 읽을 수 없어요.');
    }
    state = data;
    lastSuccess = Date.now();
    connectionError = '';
    uncertain = false;
    if ('login' in data) { show('logout', data.login); show('pin-open', data.login); }
    const entering = screen !== 'app';
    if (entering) {
      tab = TABS.find((t) => { try { return t === sessionStorage.getItem('tab'); } catch { return false; } }) || 'home';   // 새 버전으로 화면을 다시 열어도 보던 탭 그대로(앱을 껐다 켜면 홈)
      period = 'all';
      historyType = 'all';
      setScreen('app');
      layout();
    }
    render();
    emit('state', state);
    updateConnection();
    updateButtons();
  }
  async function refresh() {
    if (busy || stateRequest || screen === 'login' || document.hidden) return;
    const controller = new AbortController();
    stateRequest = controller;
    const current = session;
    updateButtons();
    try {
      const data = await api('state', undefined, controller.signal);
      if (current !== session || controller.signal.aborted) return;
      acceptState(data);
    } catch (error) {
      if (current !== session || controller.signal.aborted) return;
      if (error.status === 401) {
        loginScreen(screen === 'app' ? '로그인 시간이 만료됐어요. 다시 로그인해 주세요.' : '');
      } else {
        connectionError = errorText(error);
        updateConnection();
      }
    } finally {
      if (stateRequest === controller) stateRequest = null;
      updateButtons();
    }
  }
  function startPolling() {
    clearInterval(pollTimer);
    if (document.hidden) return;
    pollTimer = setInterval(() => {
      updateConnection();
      refresh();
    }, 10000);
  }
  function render() {
    if (!state) return;
    const s = state;
    text('market', s.marketOpen ? '장 운영 중' : '장 마감');
    $('market').classList.toggle('open', Boolean(s.marketOpen));
    const lag = s.marketOpen && s.lastCheckAt ? (Date.now() - Date.parse(s.lastCheckAt)) / 60e3 : 0;
    text('updated', `${stamp(s.updatedAt, clock)} 기준${lag >= 5 ? ` · 엔진 점검 ${Math.floor(lag)}분 멈춤` : ''}`);
    $('updated').classList.toggle('stale', lag >= 5);
    const alerts = [];
    if (s.status === 'halted') alerts.push(`운용 정지 · ${s.statusReason || '정지 사유를 확인해 주세요.'}`);
    // 서버가 한두 번 늦은 것은 오류가 아니다: 3분 넘게 이어질 때만 빨갛게
    const slow = /연결할 수 없습니다|EGW002(01|15)/.test(s.lastError || '') && lag < 3;
    if (s.lastError) alerts.push(slow ? '증권사 서버 응답이 잠깐 늦어요. 1분마다 다시 확인해요.' : `최근 오류 · ${s.lastError}`);
    message('global-alert', alerts.join('\n'));
    $('global-alert').classList.toggle('soft', slow && alerts.length === 1);
    if (visible('home')) renderHome();
    if (visible('holdings')) renderHoldings();
    if (visible('history')) renderHistory();
    if (visible('settings')) renderSettings();
  }
  // 마왕 펀드: 지금 들고 있는 장타 안에서 S&P500과 금이 얼마씩인지
  function renderFund(s) {
    const box = $('fund-bar'), own = (s.holdings || []).filter((h) => h.value > 0), sum = own.reduce((a, h) => a + h.value, 0);
    box.hidden = !sum; if (!sum) return;
    const say = own.sort((a, b) => b.value - a.value).map((h) => [h, h.code === '411060' ? '금' : h.code === '360750' ? 'S&P500' : h.name, Math.round(h.value / sum * 100)]);
    box.replaceChildren(...say.map(([h, name, p]) => { const i = node('span', h.code === '411060' ? 'gold' : '', p >= 12 ? `${name} ${p}%` : ''); i.style.width = `${h.value / sum * 100}%`; return i; }));
    box.setAttribute('aria-label', say.map(([, name, p]) => `${name} ${p}%`).join(', '));
  }
  function renderHome() {
    const s = state;
    const labels = { running: '운용 중', paused: '일시정지', halted: '운용 정지' };
    text('status', labels[s.status]);
    $('status').className = `status ${s.status}`;
    text('equity', money(s.equity));
    window.dispatchEvent(new CustomEvent('ai:equity', { detail: s.equity }));   // 홈 '계좌 구성' 카드(mix.js)
    const profit = s.equity - (s.invested ?? s.initialCash);   // 입금한 돈은 수익이 아니다
    metric('total-profit', profit, signedMoney(profit));
    metric('total-return', s.totalReturn, `(${percent(s.totalReturn, true)})`);
    text('invested', money(s.equity - s.cash));
    // 오늘 손익: 자산 기록의 직전 거래일 대비. nav가 있으면 입금 효과를 뺀 비율을 쓴다
    const hist = list(s.equityHistory), last = hist.at(-1), prev = hist.at(-2);
    const todayKey = String(s.updatedAt || '').slice(0, 10);
    const dr = last && prev ? (last.nav && prev.nav ? last.nav / prev.nav - 1 : last.equity / prev.equity - 1) : NaN;
    const isToday = last && last.date === todayKey;
    text('today-label', !last || isToday ? '오늘 손익' : `${Number(last.date.slice(5, 7))}.${Number(last.date.slice(8))} 손익`);
    const dAmt = finite(dr) ? Math.round(prev.equity * dr) : NaN;   // 직전 거래일 평가금액 기준: 오늘 입금분은 손익에 섞지 않는다
    metric('today-profit', dAmt, signedMoney(dAmt));
    metric('today-return', dr, finite(dr) ? `(${percent(dr, true)})` : '');
    if (window.Devil) {
      const near = finite(s.drawdown) && s.maxDrawdown > 0 && -s.drawdown / s.maxDrawdown >= 0.5;
      const [mood, say] = s.status === 'halted' ? ['worry', '운용이 멈췄어… 위 안내를 확인해 줘.']
        : near ? ['worry', '손실 한도에 가까워졌어. 마왕이 긴장 중…']
        : !isToday || !finite(dr) ? ['sleep', '오늘 장 기록이 쌓이면 일어날게 zZ']
        : dr > 0.003 ? ['happy', s.marketOpen ? '올랐다! 마왕 기분 최고 😈' : '오늘 올라서 마감! 마왕은 만족하고 쉬는 중']
        : dr < -0.003 ? ['cry', s.marketOpen ? '흑흑… 내리는 중. 원칙대로 버티는 중이야' : '오늘은 내려서 마감… 마왕이 울다 잠들었어']
        : [s.marketOpen ? 'calm' : 'sleep', s.marketOpen ? '잔잔한 하루. 마왕이 지켜보는 중' : '장 마감. 마왕은 쉬는 중 zZ'];
      window.dispatchEvent(new CustomEvent('ai:mood', { detail: { mood, say } }));   // game.js가 무대에 그린다
    }
    text('cash', money(s.cash));
    text('target', s.goal && s.goal.period !== 'week' ? `목표 ${goalText(s.goal)} (주 ${compactPercent(s.weekTarget)})` : `목표 ${compactPercent(s.weekTarget)}`);
    const hp = s.goal && backtestData ? G.plan(s.goal, backtestData, s.maxDrawdown) : null;
    text('goal-home', hp ? `${GOAL_SAY[hp.level]}. 이유는 설정에서 볼 수 있어요.` : '');
    if (!backtestLoaded && !backtestRequest && !busy) setTimeout(loadBacktest, 0);   // 홈에서도 공격성 한 줄을 보이게
    const validWeek = finite(s.weekReturn);
    metric('week-return', s.weekReturn, validWeek ? percent(s.weekReturn, true) : '집계 중');
    $('week-return').classList.toggle('waiting', !validWeek);
    const validTarget = finite(s.weekTarget) && s.weekTarget > 0;
    const ratio = validWeek && validTarget ? s.weekReturn / s.weekTarget : 0;
    $('week-progress').value = Math.max(0, Math.min(100, ratio * 100));
    $('week-progress').parentElement.hidden = !validWeek || !validTarget;
    let description = '이번 주 기록이 쌓이면 계산돼요.';
    if (validWeek && validTarget) {
      description = ratio >= 1
        ? '이번 주 목표 수익률에 도달했어요.'
        : `목표까지 ${((s.weekTarget - s.weekReturn) * 100).toFixed(2)}%p 남았어요.`;
    } else if (validWeek) description = '이번 주 들어 지금까지의 수익률이에요.';
    text('week-description', description);
    window.dispatchEvent(new CustomEvent('ai:versus', { detail: s.versus || null }));   // versus.js가 그린다
    message('status-reason', s.status !== 'halted' ? s.statusReason : '');
    text('last-check', stamp(s.lastCheckAt));
    text('rebalance', s.nextRebalance ? day(s.nextRebalance) : '미정');
    renderFund(s);
    metric('drawdown', s.drawdown, percent(s.drawdown, true));
    text('limit-home', compactPercent(s.maxDrawdown));
    const used = finite(s.drawdown) && s.maxDrawdown > 0 ? Math.min(1, Math.abs(s.drawdown) / s.maxDrawdown) : 0;
    $('dd-fill').style.width = `${(used * 100).toFixed(1)}%`;
    $('dd-fill').className = used >= 0.75 ? 'danger' : used >= 0.5 ? 'warn' : '';
    const room = (s.maxDrawdown + s.drawdown) * 100;
    text('dd-room', finite(room) && s.maxDrawdown > 0 ? (room >= 0 ? `손실 한도까지 ${room.toFixed(2)}%p 남았어요.` : `손실 한도를 ${(-room).toFixed(2)}%p 넘었어요.`) : '');
    $('start-card').hidden = !s.fresh;
    if (s.fresh) text('start-note', `${s.broker || '계좌'}에 연결됐어요. 아직은 아무것도 사지 않아요.${s.brokerInfo?.virtual ? ' 가격은 KB증권에서 받고, 사고파는 건 앱 안에서 계산해요. KB 계좌로는 주문이 나가지 않아요.' : ''}`);
    text('toggle-run', s.status === 'running' ? '운용 일시정지' : s.fresh ? '자동 운용 시작' : '자동 운용 재개');
    text('control-help', s.status === 'running'
      ? '일시정지하면 보유 종목은 유지하고 새 주문을 멈춰요.'
      : '운용을 재개하려면 PIN 확인이 필요해요.');
    renderEquityChart();
  }
  function renderEquityChart() {
    let points = list(state.equityHistory).filter(p => finite(p.equity) && finite(Date.parse(p.date)));
    points = points.slice().sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    if (period !== 'all' && points.length) {
      const end = Date.parse(points[points.length - 1].date);
      points = points.filter(p => Date.parse(p.date) >= end - Number(period) * 86400000);
    }
    for (const button of $('periods').querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.period === period));
    }
    chart($('equity-chart'), points, false);
    UI.duel($('equity-duel'), UI.steps(UI.levels(points)), true, period);
  }

  const svgNS = 'http://www.w3.org/2000/svg';
  function svgNode(tag, attrs, content) {
    const element = document.createElementNS(svgNS, tag);
    for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, String(value));
    if (content !== undefined) element.textContent = content;
    return element;
  }
  function chart(container, source, normalized) {
    const points = list(source).filter(p => finite(p.equity) && finite(Date.parse(p.date)));
    container.replaceChildren();
    if (!points.length) {
      container.append(empty('아직 표시할 자산 기록이 없어요.'));
      return;
    }
    const first = points[0];
    const last = points[points.length - 1];
    const format = value => normalized ? `${value.toFixed(3)}배` : money(value);
    if (points.length === 1) {
      const single = node('div', 'single-point');
      single.append(node('strong', '', format(first.equity)), node('span', '', day(first.date)));
      container.append(single);
      return;
    }
    let min = Infinity;
    let max = -Infinity;
    for (const point of points) {
      min = Math.min(min, point.equity);
      max = Math.max(max, point.equity);
    }
    const pad = (max - min) * 0.12 || Math.max(Math.abs(max) * 0.01, 0.01);
    const low = min - pad;
    const high = max + pad;
    const x0 = 6, x1 = 314, y0 = 10, y1 = 139;
    const start = Date.parse(first.date);
    const duration = Date.parse(last.date) - start;
    const coordinates = points.map((p, i) => {
      const ratio = duration > 0 ? (Date.parse(p.date) - start) / duration : i / (points.length - 1);
      const x = x0 + (x1 - x0) * ratio;
      const y = y1 - (p.equity - low) / (high - low) * (y1 - y0);
      return [Number(x.toFixed(2)), Number(y.toFixed(2))];
    });
    const svg = svgNode('svg', {
      viewBox: '0 0 320 150', role: 'img',
      'aria-label': `${day(first.date)} ${format(first.equity)}에서 ${day(last.date)} ${format(last.equity)}까지의 자산 추이`
    });
    const gradientId = normalized ? 'backtest-fill' : 'equity-fill';
    const defs = svgNode('defs', {});
    const gradient = svgNode('linearGradient', { id: gradientId, x1: 0, y1: 0, x2: 0, y2: 1 });
    gradient.append(
      svgNode('stop', { offset: '0%', 'stop-color': 'currentColor', 'stop-opacity': 0.23 }),
      svgNode('stop', { offset: '100%', 'stop-color': 'currentColor', 'stop-opacity': 0.01 })
    );
    defs.append(gradient);
    svg.append(defs);
    for (const y of [10, 53, 96, 139]) {
      svg.append(svgNode('line', { x1: x0, x2: x1, y1: y, y2: y, class: 'grid-line' }));
    }
    const path = coordinates.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');
    const [endX, endY] = coordinates[coordinates.length - 1];
    svg.append(
      svgNode('path', { d: `${path} L${endX} ${y1} L${x0} ${y1} Z`, fill: `url(#${gradientId})` }),
      svgNode('path', { d: path, class: 'chart-line' }),
      svgNode('circle', { cx: endX, cy: endY, r: 4, class: 'chart-dot' })
    );
    const move = points.at(-1).equity - points.at(-2).equity;   // 마지막 날이 올랐으면 마왕, 내렸으면 천사
    if (move) svg.append(Devil.mark(move > 0, endX - 10, Math.min(130, Math.max(11, endY + (move > 0 ? -16 : 16))), 22));
    const range = pair(node('span', '', `최저 ${format(min)}`), node('span', '', `최고 ${format(max)}`), 'chart-labels');
    const dates = pair(node('span', '', day(first.date)), node('span', '', day(last.date)), 'chart-labels');
    container.append(range, svg, dates);
  }
  function itemName(item) {
    const wrap = node('div', 'item-name');
    wrap.append(node('strong', '', item.name || item.code || '종목 정보 없음'), node('span', 'code', item.code || ''));
    return wrap;
  }
  function sideBadge(side) {
    return node('span', `side ${side === 'buy' ? 'buy' : 'sell'}`, side === 'buy' ? '매수' : '매도');
  }
  function tappable(el, item) {   // products.js가 data-code를 보고 설명 시트를 띄운다
    if (!item || !item.code) return;
    el.dataset.code = item.code; el.dataset.name = item.name || '';
    el.classList.add('tappable'); el.setAttribute('role', 'button'); el.tabIndex = 0;
  }
  function renderHoldings() {
    const holdings = UI.held(state);
    const orders = list(state.pendingOrders);
    text('holding-count', `${holdings.length}종목`);
    text('order-count', `${orders.length}건`);
    show('order-card', orders.length > 0);
    const holdingNodes = holdings.map(item => {
      const article = node('article', 'list-item');
      const value = node('div', 'item-value');
      value.append(node('strong', '', money(item.value)),
        tone(node('span', '', `${signedMoney(item.pnl)} (${percent(item.pnlRate, true)})`), item.pnlRate));
      const nm = itemName(item), role = item.role;
      nm.querySelector('.code').textContent = `${item.code} · ${number.format(item.qty)}주`;
      if (role) nm.querySelector('strong').append(node('span', `role role-${role}`, role === 'top5' ? '단타' : '직접'));
      article.append(pair(nm, value));
      const details = node('dl', 'hold-grid');
      details.append(
        fact('평균 매입가', money(item.avgPrice)), fact('현재가', money(item.price)),
        fact('지금 비중', percent(item.weight, false, 1)), fact('목표 비중', role ? '없음' : !(item.targetWeight > 0) ? '정리 예정' : percent(item.targetWeight, false, 1))
      );
      article.append(details);
      tappable(article, item);
      if (finite(item.weight) && !role) {
        const bar = node('div', 'wt-bar'), fill = node('i'), mark = node('b');
        fill.style.width = `${Math.min(100, item.weight * 100).toFixed(1)}%`;
        bar.append(fill);
        if (finite(item.targetWeight)) { mark.style.left = `${Math.min(100, item.targetWeight * 100).toFixed(1)}%`; bar.append(mark); }
        bar.setAttribute('aria-hidden', 'true');
        const gap = finite(item.targetWeight) ? (item.weight - item.targetWeight) * 100 : NaN;
        article.append(bar, pair(node('span', 'wt-note', !finite(gap) ? '' : Math.abs(gap) < 0.05 ? '목표 비중과 같아요' : `목표보다 ${Math.abs(gap).toFixed(1)}%p ${gap > 0 ? '높아요' : '낮아요'}`), node('span', 'pi-hint', '상품 설명 ›'), 'item-line hold-foot'));
      } else article.append(pair(node('span', 'wt-note', role === 'direct' ? '내가 직접 산 종목이에요. 자동 매매가 팔지 않아요' : role ? '하루 안에 사고파는 종목이라 목표 비중이 없어요' : '비중을 아직 계산하지 못했어요'), node('span', 'pi-hint', '상품 설명 ›'), 'item-line hold-foot'));
      return article;
    });
    $('holding-list').replaceChildren(...(holdingNodes.length ? holdingNodes : [empty('보유 중인 종목이 없어요.')]));
    const orderNodes = orders.map(item => {
      const article = node('article', 'list-item');
      const value = node('div', 'item-value');
      value.append(sideBadge(item.side), node('strong', '', `${number.format(item.qty)}주`));
      article.append(pair(itemName(item), value));
      tappable(article, item);
      if (item.reason) article.append(node('p', 'item-note', item.reason));
      return article;
    });
    $('order-list').replaceChildren(...(orderNodes.length ? orderNodes : [empty('대기 중인 주문이 없어요.')]));
  }
  // 기록 = 장타(서버 state.trades) + 단타·직접 매매(/api/fills). 같은 주문은 한 번만
  let dayFills = [], fillsSeen = null, fillsBusy = false;
  async function loadFills() {
    if (fillsBusy || screen !== 'app' || document.hidden) return;
    fillsBusy = true;
    const current = session, key = fillsKey();   // 받는 사이 새 체결이 생기면 다음 갱신 때 또 받는다
    try {
      const data = await api('fills');
      if (current !== session) return;
      dayFills = list(data.fills); fillsSeen = key;
      window.dispatchEvent(new CustomEvent('ai:fills', { detail: dayFills }));   // game.js가 전적을 센다
      if (state && visible('history')) renderHistory();
    } catch { /* 다음 차례에 */ } finally { fillsBusy = false; }
  }
  // 새 체결이 생겼는지. 나눠 체결되면 앞에 있던 줄의 수량과 손익도 바뀌므로 최근 것을 모두 본다
  const fillsKey = () => { const x = UI.focus?.exec; return [...list(x?.fills), ...list(x?.direct?.fills)].map(f => `${f.day}-${f.id}-${f.qty}-${f.pnl}`).join(); };
  const FILL_KIND = { tp: '익절', buy: '상승 신호에 매수', manual: '내가 낸 주문' }, FILL_WHY = { 손절: '손절', 시간: '정해 둔 시간에 정리', 멈춤: '멈춰서 매도', '남은 주식 정리': '남은 주식 정리', '전량 매도': '전량 매도', 긴급정지: '긴급정지로 매도' };
  function historyRows() {
    const seen = new Set();
    const short = dayFills.filter(f => f.qty > 0).map(f => { seen.add(`${f.day}-${f.id}`); return { ...f, sleeve: f.sleeve || 'top5', reason: FILL_KIND[f.kind] || FILL_WHY[f.why] || f.why || '' }; });
    const long = list(state.trades).filter(t => !seen.has(t.id)).map(t => ({ ...t, sleeve: 'long', reason: String(t.reason || '').replace('주간 리밸런싱', '주간 비중 조정') }));
    return [...short, ...long].filter(r => historyType === 'all' || r.sleeve === historyType).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  }
  const sum = (rows, value) => rows.reduce((total, row) => total + value(row), 0);
  const ROLE = { long: ['장타', 'long'], top5: ['단타', 'top5'], direct: ['직접', 'direct'] };
  function tradeRow(item) {
    const article = node('article', 'list-item'), value = node('div', 'item-value'), nm = itemName(item);
    nm.querySelector('.code').textContent = `${stamp(item.at, clock)}${item.reason ? ` · ${item.reason}` : ''}`;
    const size = `${number.format(item.qty)}주 × ${money(item.price)}`;
    if (item.side === 'sell' && finite(item.pnl)) {
      const paid = item.cost || item.qty * item.price - item.pnl;   // cost: 수수료를 넣은 산 값(예전 기록에는 없다)
      value.append(tone(node('strong', '', `${signedMoney(item.pnl)} (${percent(paid > 0 ? item.pnl / paid : NaN, true)})`), item.pnl), node('span', '', size));
    } else value.append(node('strong', '', money(item.qty * item.price)), node('span', '', size));
    const title = nm.querySelector('strong');
    title.prepend(sideBadge(item.side));
    if (historyType === 'all') title.append(node('span', `role role-${ROLE[item.sleeve][1]}`, ROLE[item.sleeve][0]));
    article.append(pair(nm, value));
    tappable(article, item);
    return article;
  }
  function renderHistory() {
    for (const button of $('history-switch').querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.history === historyType));
    }
    const nodes = [];
    let entries, shown = 0;
    if (historyType === 'events') {
      entries = list(state.events);
      for (const item of entries.slice(0, historyLimit)) {
        const article = node('article', 'list-item');
        const level = ['info', 'warn', 'error'].includes(item.level) ? item.level : 'info';
        const label = { info: '안내', warn: '주의', error: '오류' }[level];
        article.append(pair(node('span', `event-badge ${level}`, label), node('time', '', stamp(item.at)), 'item-meta'));
        article.append(node('p', 'event-message', item.message));
        nodes.push(article);
      }
    } else {
      entries = historyRows();
      const key = item => String(item.at).slice(0, 10), days = new Map();
      for (const item of entries) { if (!days.has(key(item))) days.set(key(item), []); days.get(key(item)).push(item); }
      for (const [date, rows] of days) {   // 날짜마다 그날 산·판 횟수와 실제 손익
        if (shown >= historyLimit) break;
        const sold = rows.filter(r => r.side === 'sell' && finite(r.pnl)), won = sum(sold, r => r.pnl);
        const head = node('div', 'hs-day'), left = node('strong', '', day(date));
        left.append(node('small', '', `매수 ${rows.filter(r => r.side === 'buy').length} · 매도 ${rows.filter(r => r.side === 'sell').length}`));
        head.append(left);
        if (sold.length) head.append(tone(node('b', '', signedMoney(won)), won));
        nodes.push(head, ...rows.slice(0, historyLimit - shown).map(tradeRow));
        shown += rows.length;
      }
    }
    const none = { events: '아직 알림이나 오류 기록이 없어요.', top5: '아직 단타로 사고판 기록이 없어요. 평일에 쌓여요.', direct: '아직 직접 사고판 기록이 없어요.' };
    $('history-list').replaceChildren(...(nodes.length ? nodes : [empty(none[historyType] || '아직 체결된 거래가 없어요.')]));
    show('more-history', entries.length > historyLimit);
    text('history-note', historyType === 'events' ? '' : '매도 옆 금액은 수수료와 세금을 뺀 손익이에요. 장타는 손익을 따로 재지 않고 보유 탭에서 보여 줘요.');
  }
  function renderGoalPlan() {
    const box = $('goal-plan'), rate = $('goal-input').valueAsNumber / 100;
    for (const b of $('goal-period').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.period === goalPeriod));
    if (!backtestData) { box.replaceChildren(node('p', 'muted small', '백테스트를 불러오면 필요한 공격성을 계산해요.')); return; }
    if (!(finite(rate) && rate >= 0.001 && rate <= 1)) { box.replaceChildren(node('p', 'form-error', '목표는 0.1~100% 사이로 입력해 주세요.')); return; }
    const p = G.plan({ rate, period: goalPeriod }, backtestData, state.maxDrawdown);
    if (!p) { box.replaceChildren(); return; }
    const pct = (v, d = 1) => percent(v, false, d);
    const head = node('div', `goal-level lv${p.level}`, GOAL_SAY[p.level]);
    const lines = [node('p', 'muted small', `${goalText(p)}${p.period === 'year' ? '' : ` = 연 ${pct(p.annualTarget, 0)}`}${p.period === 'week' ? '' : ` · 주 ${pct(p.weekly, 2)}`}. 지금 장타 전략(백테스트)은 연 ${pct(p.base.annual)}, 최대 낙폭 ${pct(-p.base.mdd)}예요.`)];
    const facts = node('dl', 'facts');
    if (p.feasible) {
      facts.append(
        fact('모델상 필요 레버리지', `지금의 ${p.need.lev.toFixed(2)}배`),
        fact('추정 최대 낙폭(과거 낙폭 확대)', percent(p.need.mdd, true, 0), p.need.mdd),
        fact('연 변동성', pct(p.need.vol, 0)),
        fact('최악의 한 주', percent(p.need.worstWeek, true, 0), p.need.worstWeek),
        fact(`지금 전략의 목표 달성 ${p.name} 비율(추정)`, pct(p.base.hit, 0))
      );
      if (p.perPoint) lines.push(node('p', 'muted small', `여기서 목표를 ${p.name} 1%p 더 올리면 레버리지 +${p.perPoint.lev.toFixed(2)}배, 추정 최대 낙폭이 ${(p.perPoint.mdd * 100).toFixed(1)}%p 더 깊어져요.`));
      else lines.push(node('p', 'muted small', `목표를 ${p.name} 1%p 더 올리면 어떤 레버리지로도 기대 성장률이 닿지 않아요.`));
    } else {
      facts.append(fact(`지금 전략의 목표 달성 ${p.name} 비율(추정)`, pct(p.base.hit, 0)));
      lines.push(node('p', 'muted small', `과거 성적으로 추정하면 레버리지를 써도 연 ${pct(p.ceiling.annual, 0)} 정도(지금의 ${p.ceiling.lev.toFixed(1)}배)가 한계예요. 위험을 더 키우면 오히려 수익이 줄어요.`));
    }
    if (p.past) lines.push(node('p', 'muted small', `과거 ${p.past.n}번 중 이 목표를 넘긴 ${p.name}은 ${pct(p.past.rate, 0)}였어요.`));
    if (p.enough) lines.push(node('p', 'muted small', '과거 평균대로면 지금 전략 그대로 닿는 목표예요(매 기간 보장은 아니에요).'));
    if (p.feasible && p.need.wipeout) lines.push(node('p', 'form-error', '이 위험이면 과거 최악의 한 주에 계좌가 0이 될 수 있어요.'));
    else if (p.overLimit) lines.push(node('p', 'form-error', `추정 낙폭이 손실 한도(${compactPercent(state.maxDrawdown)})를 넘어요. 목표에 닿기 전에 자동 운용이 멈출 수 있어요.`));
    lines.push(node('p', 'fine', '장타 전략에 레버리지를 쓴다고 가정한 추정이에요. 앱이 목표에 맞춰 위험을 키우지는 않아요.'));
    const more = node('details', 'fx-more goal-more'); more.open = goalMore;
    more.addEventListener('toggle', () => { if (more.isConnected) goalMore = more.open; });
    const warn = lines.filter((l) => l.classList.contains('form-error'));   // 위험 경고는 접지 않는다
    more.append(node('summary', '', '왜 그런지 자세히'), facts, ...lines.slice(1).filter((l) => !warn.includes(l)));
    box.replaceChildren(head, lines[0], ...warn, more);
  }
  const GOAL_SAY = ['지금 전략으로 닿을 만한 목표예요', '지금보다 조금 공격적인 목표예요', '지금보다 많이 공격적인 목표예요', '무리한 목표예요', '지금 전략으로는 닿기 어려운 목표예요'];
  let goalMore = false;
  function renderSettings() {
    text('current-goal', state.goal ? `현재 ${goalText(state.goal)}` : '');
    if (!goalDirty && state.goal && document.activeElement !== $('goal-input')) {
      goalPeriod = state.goal.period;
      $('goal-input').value = String(+(state.goal.rate * 100).toFixed(4));
    }
    renderGoalPlan();
    text('current-limit', `현재 ${compactPercent(state.maxDrawdown)}`);
    text('initial-cash', money(state.initialCash));
    text('deposits', state.deposits ? `${money(state.deposits)} (${(state.flows || []).length}회)` : '없음');
    text('broker', state.broker || '앱 내부 가상 계좌');
    if (!settingsDirty && document.activeElement !== $('limit-input')) {
      $('limit-input').value = String(Number((state.maxDrawdown * 100).toFixed(6)));
    }
    if (!backtestLoaded && !backtestRequest && !busy) loadBacktest();
  }
  async function loadBacktest() {
    if (backtestRequest || busy || screen !== 'app' || document.hidden) return;
    const controller = new AbortController();
    backtestRequest = controller;
    const current = session;
    updateButtons();
    $('backtest-result').replaceChildren(empty('백테스트 결과를 불러오고 있어요.'));
    try {
      const data = await api('backtest', undefined, controller.signal);
      if (current !== session || controller.signal.aborted) return;
      renderBacktest(data);
      backtestData = data;
      backtestLoaded = true;
      if (state) { renderGoalPlan(); render(); }
    } catch (error) {
      if (current !== session || controller.signal.aborted) return;
      if (error.status === 401) {
        loginScreen('로그인 시간이 만료됐어요. 다시 로그인해 주세요.');
        return;
      }
      backtestLoaded = true;
      $('backtest-result').replaceChildren(empty(error.status === 404
        ? '아직 생성된 백테스트 결과가 없어요.' : errorText(error)));
      if (!error.status) {
        connectionError = errorText(error);
        updateConnection();
      }
    } finally {
      if (backtestRequest === controller) backtestRequest = null;
      updateButtons();
    }
  }
  function renderBacktest(data) {
    const container = $('backtest-result');
    const chartBox = node('div', 'chart backtest-chart');
    chart(chartBox, data.curve, true);
    const facts = node('dl', 'facts');
    facts.append(
      fact('연평균 수익률(복리)', percent(data.cagr, true), data.cagr),
      fact('최대 낙폭', percent(data.maxDrawdown, true), data.maxDrawdown),
      fact('변동성', percent(data.volatility)),
      fact('한 주 평균 수익률', percent(data.avgWeeklyReturn, true), data.avgWeeklyReturn),
      fact('이익이 난 주', percent(data.weeksPositive, false, 1)),
      fact('1% 넘게 오른 주', percent(data.weeksAtTarget, false, 1)),
      fact('가장 나빴던 한 주', percent(data.worstWeek, true), data.worstWeek)
    );
    container.replaceChildren(
      node('p', 'muted small', `${day(data.from)} ~ ${day(data.to)} · 과거 시세로 계산한 결과예요(실제 계좌 아님).`),
      chartBox, facts
    );
    const years = list(data.years);
    if (years.length) {
      const details = node('details', 'years');
      details.append(node('summary', '', '연도별 수익률'));
      const annual = node('dl', 'facts compact');
      for (const year of years) annual.append(fact(`${year.year}년`, percent(year.return, true), year.return));
      details.append(annual);
      container.append(details);
    }
    const notes = list(data.notes);
    if (notes.length) {
      const box = node('details', 'years'), ul = node('ul', 'notes');
      for (const note of notes) ul.append(node('li', '', note));
      box.append(node('summary', '', '계산 조건과 한계'), ul);
      container.append(box);
    }
    container.append(node('p', 'fine', `과거 결과라 앞으로의 수익을 보장하지 않아요. ${stamp(data.generatedAt)} 계산`));
  }
  function selectTab(next, scroll = true) {
    if (twoPane() && next === left) left = tab;
    tab = next;
    try { sessionStorage.setItem('tab', next); } catch { /* 저장이 막힌 환경 */ }
    layout();
    if (scroll) {
      window.scrollTo(0, 0);
      $(tab).scrollTop = 0;
    }
  }
  function layout() {
    const two = twoPane();
    // 화면을 막 펼쳤을 때 양쪽이 같으면 오른쪽에 다른 화면을 띄운다
    if (two && left === tab) tab = left === 'chart' ? 'home' : 'chart';
    document.body.classList.toggle('wide', wide.matches && screen === 'app');
    document.body.classList.toggle('two', two && screen === 'app');
    for (const panel of document.querySelectorAll('.panel')) {
      panel.hidden = !visible(panel.id);
      panel.classList.toggle('pane-left', two && panel.id === left);
    }
    for (const button of $('nav').querySelectorAll('button[data-tab]')) {
      if (button.dataset.tab === tab) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
      button.classList.toggle('on-left', two && button.dataset.tab === left);
    }
    $('nav-menu').classList.toggle('on', ['chart', 'lab', 'history', 'settings'].includes(tab));   // 전체 메뉴 안의 화면을 보는 중
    show('swap-panes', two);
    text('pane-mode-label', dual ? '한 화면' : '두 화면');
    render();
    emit('panes', screen !== 'app' ? null : TABS.filter(visible));
    emit('tab', screen !== 'app' ? null : visible('chart') ? 'chart' : tab);
  }
  function savePanes() {
    try { localStorage.setItem('autoinvest-panes', JSON.stringify({ left, dual })); } catch { /* 저장이 막힌 환경 */ }
  }
  function openDialog(action, limit = null) {
    if (busy || !state) return;
    const options = {
      emergency: ['긴급정지', '정지만 선택하면 보유 종목을 유지해요. 전량 매도를 선택하면 즉시 운용을 정지하고 다음 체결 기회에 모든 보유 종목을 매도해요.', '정지만'],
      pause: ['운용을 일시정지할까요?', '보유 종목은 유지하고 새로운 주문을 멈춰요.', '일시정지'],
      resume: ['운용을 재개할까요?', '자동 주문을 다시 시작해요. 정지 사유와 손실 한도를 확인한 후 PIN을 입력해 주세요.', '운용 재개'],
      settings: ['손실 한도 변경', `최대 허용 하락률을 ${compactPercent(limit)}로 변경해요. PIN을 입력해 주세요.`, '변경하기'],
      logout: ['로그아웃할까요?', '이 기기에서 로그아웃해도 PC의 자동 운용 상태는 유지돼요.', '로그아웃']
    };
    const [title, description, label] = options[action];
    dialogAction = action;
    pendingLimit = limit;
    const needsPin = action === 'resume' || action === 'settings';
    text('dialog-title', title);
    text('dialog-description', description);
    text('confirm-action', label);
    show('dialog-symbol', action === 'emergency');
    show('liquidate', action === 'emergency');
    show('dialog-pin-wrap', needsPin);
    $('dialog-pin').required = needsPin;
    $('dialog-pin').value = '';
    $('confirm-action').className = action === 'emergency' ? 'secondary full' : 'primary full';
    message('dialog-error', '');
    updateButtons();
    $('confirm').showModal();
    if (needsPin) $('dialog-pin').focus();
    else $('cancel').focus();
  }
  async function submitAction(liquidate = false) {
    if (busy || !dialogAction || !state) return;
    const action = dialogAction;
    const pin = $('dialog-pin').value;
    if (['resume', 'settings'].includes(action) && !/^\d{6}$/.test(pin)) {
      message('dialog-error', '6자리 숫자를 입력해 주세요.');
      return;
    }
    if (action === 'resume' && state.status === 'running' ||
        action === 'pause' && state.status !== 'running') {
      closeDialog();
      toast('운용 상태가 변경됐어요. 다시 확인해 주세요.');
      return;
    }
    const body = action === 'settings' ? { maxDrawdown: pendingLimit, pin }
      : action === 'logout' ? {}
      : action === 'resume' ? { action, pin }
      : action === 'emergency' ? { action, liquidate } : { action };
    const path = action === 'settings' || action === 'logout' ? action : 'control';
    busy = true;
    cancelReads();
    message('dialog-error', '');
    updateButtons();
    try {
      const data = await api(path, body);
      if (action === 'logout') {
        loginScreen();
        return;
      }
      if (action === 'settings') settingsDirty = false;
      acceptState(data);
      closeDialog();
      const feedback = {
        settings: '손실 한도를 변경했어요.',
        pause: '자동 운용을 일시정지했어요.',
        resume: '자동 운용을 재개했어요.',
        emergency: liquidate ? '긴급정지 및 전량 매도 요청을 접수했어요.' : '운용을 긴급정지했어요.'
      };
      toast(feedback[action]);
    } catch (error) {
      if (error.status === 401) {
        loginScreen('다시 로그인해 주세요.');
      } else if (!error.status || error.status >= 500) {
        closeDialog();
        uncertain = true;
        connectionError = errorText(error);
        updateConnection();
      } else {
        throttle(error);
        message('dialog-error', errorText(error));
        $('dialog-pin').value = '';
      }
    } finally {
      busy = false;
      updateButtons();
      if ($('confirm').open && !$('dialog-pin-wrap').hidden) $('dialog-pin').focus();
      if (uncertain) refresh();
      if (screen === 'app' && visible('settings') && !backtestLoaded) loadBacktest();
    }
  }

  $('login-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || Date.now() < retryUntil) return;
    const pin = $('login-pin').value;
    if (!/^\d{6}$/.test(pin)) {
      message('login-error', '6자리 숫자를 입력해 주세요.');
      return;
    }
    busy = true;
    updateButtons();
    message('login-error', '');
    try {
      await api('login', { pin });
      $('login-pin').value = '';
      session++;
      connectionError = '';
      setScreen('loading');
    } catch (error) {
      throttle(error);
      $('login-pin').value = '';
      message('login-error', error.status === 401 ? 'PIN을 확인해 주세요.' : errorText(error));
    } finally {
      busy = false;
      updateButtons();
      if (screen === 'loading') refresh();
      else $('login-pin').focus();
    }
  });
  for (const id of ['login-pin', 'dialog-pin']) {
    $(id).addEventListener('input', event => {
      event.target.value = event.target.value.replace(/\D/g, '').slice(0, 6);
    });
  }
  $('nav').addEventListener('click', event => {
    const button = event.target.closest('button[data-tab]');
    if (button) {
      selectTab(button.dataset.tab);
      savePanes();
    }
  });
  window.addEventListener('ai:focus', () => {
    if (screen !== 'app' || !state) return;
    if (visible('holdings')) renderHoldings();
    if (fillsSeen !== fillsKey()) loadFills();
  });
  $('periods').addEventListener('click', event => {
    const button = event.target.closest('button[data-period]');
    if (button && state) {
      period = button.dataset.period;
      renderEquityChart();
    }
  });
  $('history-switch').addEventListener('click', event => {
    const button = event.target.closest('button[data-history]');
    if (button && state) {
      historyType = button.dataset.history;
      historyLimit = 30;
      renderHistory();
    }
  });
  $('more-history').addEventListener('click', () => {
    historyLimit += 30;
    renderHistory();
  });
  $('limit-input').addEventListener('input', () => { settingsDirty = true; });
  $('goal-input').addEventListener('input', () => { goalDirty = true; renderGoalPlan(); });
  $('goal-period').addEventListener('click', event => {
    const b = event.target.closest('button[data-period]');
    if (!b) return;
    goalPeriod = b.dataset.period; goalDirty = true; renderGoalPlan();
  });
  $('goal-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const value = $('goal-input').valueAsNumber;
    if (!finite(value) || value < 0.1 || value > 100) { toast('목표는 0.1~100% 사이로 입력해 주세요.'); return; }
    const lock = on => { $('goal-input').disabled = on; for (const b of $('goal-period').querySelectorAll('button')) b.disabled = on; };
    busy = true; lock(true); updateButtons();
    try {
      const data = await api('goal', { rate: value / 100, period: goalPeriod });
      goalDirty = false;
      acceptState(data);
      toast(`목표를 ${goalText(data.goal)}로 저장했어요.`);
    } catch (error) {
      if (error.status === 401) loginScreen('다시 로그인해 주세요.');
      else toast(errorText(error));
    } finally { busy = false; lock(false); updateButtons(); }
  });
  $('settings-form').addEventListener('submit', event => {
    event.preventDefault();
    const value = $('limit-input').valueAsNumber;
    if (!finite(value) || value < 2 || value > 20) return;
    openDialog('settings', value / 100);
  });
  $('toggle-run').addEventListener('click', () => openDialog(state.status === 'running' ? 'pause' : 'resume'));
  $('start-go').addEventListener('click', () => openDialog('resume'));
  $('emergency').addEventListener('click', () => openDialog('emergency'));
  $('logout').addEventListener('click', () => openDialog('logout'));
  const pinFields = ['pin-now', 'pin-next', 'pin-again'];
  function closePinForm() {
    for (const id of pinFields) $(id).value = '';
    message('pin-error', '');
    show('pin-form', false);
    show('pin-open', state?.login !== false);
  }
  $('pin-open').addEventListener('click', () => {
    show('pin-open', false);
    show('pin-form', true);
    $('pin-now').focus();
  });
  $('pin-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const [pin, next, again] = pinFields.map(id => $(id).value);
    if (!/^\d{6}$/.test(pin) || !/^\d{6}$/.test(next)) return message('pin-error', '숫자 6자리를 입력해 주세요.');
    if (next !== again) return message('pin-error', '새 PIN 두 개가 서로 달라요.');
    message('pin-error', '');
    busy = true;
    cancelReads();   // 바꾸는 동안 옛 로그인으로 조회하다 로그아웃되지 않게
    updateButtons();
    $('pin-save').disabled = true;
    try {
      await api('pin', { pin, next });
      closePinForm();
      toast('PIN을 바꿨어요.');
    } catch (error) {
      if (error.status === 401) loginScreen('로그인 시간이 만료됐어요. 다시 로그인해 주세요.');
      else message('pin-error', error.status === 400 ? error.message : errorText(error));
    } finally {
      busy = false;
      $('pin-save').disabled = false;
      updateButtons();
      refresh();
    }
  });
  $('confirm-form').addEventListener('submit', event => {
    event.preventDefault();
    submitAction(false);
  });
  $('liquidate').addEventListener('click', () => submitAction(true));
  $('cancel').addEventListener('click', closeDialog);
  $('confirm').addEventListener('cancel', event => {
    event.preventDefault();
    if (!busy) closeDialog();
  });
  $('refresh').addEventListener('click', refresh);
  $('retry').addEventListener('click', refresh);
  $('backtest-reload').addEventListener('click', loadBacktest);
  document.addEventListener('visibilitychange', () => {
    startPolling();
    if (document.hidden) {
      cancelReads();
      updateButtons();
    } else {
      updateConnection();
      refresh();
      if (visible('settings') && !backtestLoaded) loadBacktest();
    }
  });
  window.addEventListener('offline', updateConnection);
  window.addEventListener('online', () => {
    updateConnection();
    refresh();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) refresh();
  });
  show('change-server', !PHONE && navigator.userAgent.includes('AutoInvestApp/'));
  show('phone-settings', PHONE && !!window.AutoInvestApp);
  $('phone-settings').addEventListener('click', () => window.AutoInvestApp?.openSettings());
  wide.addEventListener('change', () => { if (screen === 'app') layout(); });
  $('swap-panes').addEventListener('click', () => {
    [left, tab] = [tab, left];
    layout();
    savePanes();
  });
  $('pane-mode').addEventListener('click', () => {
    dual = !dual;
    layout();
    savePanes();
  });
  document.addEventListener('autoinvest:unauthorized', () => {
    if (screen === 'app') loginScreen('로그인 시간이 만료됐어요. 다시 로그인해 주세요.');
  });
  startPolling();
  refresh();
})();
