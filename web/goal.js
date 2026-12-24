'use strict';
// 목표 수익률 → '얼마나 공격적이어야 하나' 계산. 표시 전용: 매매 규칙·비중은 바꾸지 않는다.
// 주력 전략 백테스트(연복리·변동성·최대낙폭·최저 주)를 레버리지 L배로 늘렸다고 보고 계산한다.
// 성장률 g(L) = L·m − L²·σ²/2 (m은 g(1)이 실제 연복리와 맞도록 맞춘 산술 평균). L을 키우면 어느 순간부터 오히려 줄어든다.
(function (root) {
  const PER_YEAR = { week: 52, month: 12, year: 1 };
  const NAME = { week: '주', month: '월', year: '연' };

  // 표준정규 누적분포(Abramowitz-Stegun 근사)
  function phi(x) {
    const t = 1 / (1 + 0.2316419 * Math.abs(x));
    const d = 0.3989422804014327 * Math.exp(-x * x / 2);
    const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return x >= 0 ? 1 - p : p;
  }
  // 백테스트 주간 곡선으로 과거에 이 목표를 넘긴 기간 비율(주·월·연)
  function pastHitRate(curve, period, rate) {
    if (!Array.isArray(curve) || curve.length < 3) return null;
    const key = period === 'week' ? (c) => c.date : period === 'month' ? (c) => c.date.slice(0, 7) : (c) => c.date.slice(0, 4);
    const ends = curve.filter((c, i) => i === curve.length - 1 || key(c) !== key(curve[i + 1]));
    const r = [];
    for (let i = 1; i < ends.length - (period === 'week' ? 0 : 1); i++) r.push(ends[i].equity / ends[i - 1].equity - 1);
    return r.length ? { rate: r.filter((x) => x >= rate).length / r.length, n: r.length } : null;
  }

  function plan(goal, bt, maxDrawdown) {
    const n = PER_YEAR[goal && goal.period];
    if (!n || !(goal.rate > 0) || !bt || !(bt.volatility > 0) || !(bt.cagr > -1)) return null;
    const s2 = bt.volatility ** 2, g1 = Math.log1p(bt.cagr), m = g1 + s2 / 2;
    const growth = (L) => L * m - L * L * s2 / 2;
    const Lmax = Math.max(0, m / s2), gmax = m > 0 ? growth(Lmax) : 0;
    const need = (rate) => {
      const g = n * Math.log1p(rate);
      if (!(g > 0) || m <= 0 || g > gmax * (1 + 1e-9)) return null;
      const L = 2 * g / (m + Math.sqrt(Math.max(0, m * m - 2 * s2 * g)));   // 작은 근(뺄셈 오차 없는 꼴)
      return Number.isFinite(L) ? L : null;
    };
    const at = (L) => {
      const wipeout = L * bt.worstWeek <= -1;
      const mdd = wipeout ? 1 : 1 - (1 + bt.maxDrawdown) ** L;   // 로그 낙폭이 L배로 커진다고 근사, 한 주에 0이 되면 100%
      const per = growth(L) / n, sd = L * bt.volatility / Math.sqrt(n);
      return {
        lev: L, annual: Math.expm1(growth(L)), vol: L * bt.volatility, mdd: -Math.min(1, mdd),
        worstWeek: Math.max(-1, L * bt.worstWeek), wipeout,
        hit: 1 - phi((Math.log1p(goal.rate) - per) / sd),
      };
    };
    const L = need(goal.rate), Lnext = need(goal.rate + 0.01);
    const out = {
      period: goal.period, name: NAME[goal.period], rate: goal.rate,
      annualTarget: Math.expm1(n * Math.log1p(goal.rate)),
      weekly: Math.expm1(n * Math.log1p(goal.rate) / 52),
      base: at(1), ceiling: { lev: Lmax, annual: Math.expm1(gmax) },
      past: pastHitRate(bt.curve, goal.period, goal.rate),
      feasible: L !== null, need: L === null ? null : at(L),
    };
    if (L !== null && Lnext !== null) {
      const a = at(L), b = at(Lnext);
      out.perPoint = { lev: Lnext - L, mdd: a.mdd - b.mdd, vol: b.vol - a.vol };   // mdd: 더 깊어지는 폭(양수)
    } else out.perPoint = null;
    // 세 가지를 따로 판정: 지금 전략으로 충분한가 / 레버리지로 닿을 수 있는가(얼마나) / 손실 한도를 넘는가
    out.enough = g1 >= n * Math.log1p(goal.rate);
    out.level = out.enough ? 0 : L === null ? 4 : L <= 1.5 ? 1 : L <= 2.5 ? 2 : 3;
    out.label = ['지금 전략으로 충분', '공격적', '매우 공격적', '극단적', '지금 전략 범위 밖'][out.level];
    out.overLimit = !!out.need && maxDrawdown > 0 && -out.need.mdd > maxDrawdown;
    return out;
  }

  const api = { plan, pastHitRate, PER_YEAR, NAME };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AutoGoal = api;
})(typeof window === 'object' ? window : globalThis);
