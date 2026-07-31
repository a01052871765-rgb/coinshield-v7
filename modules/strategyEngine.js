/**
 * strategyEngine.js
 * -----------------------------------------------------------------------
 * CoinShield의 매매 판단 로직입니다. (참고 사이트 kalo.pythonanywhere.com 분석 결과를
 * 반영해) 다음 세 가지 기법을 결합한 "기본형이지만 정교한" 전략으로 구성했습니다.
 *
 * 1) TTM Squeeze : 변동성이 눌렸다가(스퀴즈) 터지는 시점과 방향을 찾는 지표.
 *    볼린저밴드가 켈트너채널 안으로 들어오면 "스퀴즈 ON"(에너지가 눌린 상태),
 *    빠져나오면 "스퀴즈 FIRE"(발사 시점)이고, 모멘텀 값의 부호로 방향을 봅니다.
 * 2) Triple Screen(삼중창) : 서로 다른 시간틀을 겹쳐서 보는 기법.
 *    1화면(일봉)으로 큰 흐름(추세)을 보고, 2화면(1시간봉)으로 눌림목(되돌림)을 찾고,
 *    3화면(5분봉)으로 정확한 진입 타이밍을 잡습니다. 세 화면이 같은 방향을 가리킬
 *    때만 신호를 인정합니다.
 * 3) Kelly 공식 : 그동안의 승률과 손익비를 바탕으로 "이번에 얼마를 투자하는 게
 *    수학적으로 합리적인가"를 계산합니다. 데이터가 부족하면 보수적인 값을 씁니다.
 *
 * 이 세 가지를 종합해 0~100점 점수를 매기고, 70점 이상만 진입 후보로 인정합니다.
 * (S등급 80점 이상 / A등급 70~79점 / F등급 70점 미만 - 진입 안 함)
 */
const bithumb = require('./bithumbClient');
const fileStore = require('./fileStore');
const logger = require('./logger');

// ---------------- 공통 통계 함수 ----------------
function sma(values, period) {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  return slice.reduce((a, b) => a + b, 0) / period;
}
function stddev(values, period) {
  const mean = sma(values, period);
  if (mean === null) return null;
  const slice = values.slice(-period);
  const variance = slice.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / period;
  return Math.sqrt(variance);
}
function ema(values, period) {
  if (values.length === 0) return null;
  const k = 2 / (period + 1);
  let out = values[0];
  for (let i = 1; i < values.length; i++) out = values[i] * k + out * (1 - k);
  return out;
}
function trueRange(high, low, prevClose) {
  return Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
}
function atr(candles, period) {
  if (candles.length < period + 1) return null;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    trs.push(trueRange(candles[i].high, candles[i].low, candles[i - 1].close));
  }
  return sma(trs, period);
}
function linregSlope(values) {
  // 단순 선형회귀 기울기 (TTM Squeeze 모멘텀 계산에 사용)
  const n = values.length;
  if (n < 2) return 0;
  const xMean = (n - 1) / 2;
  const yMean = values.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - xMean) * (values[i] - yMean);
    den += (i - xMean) * (i - xMean);
  }
  return den === 0 ? 0 : num / den;
}

// ---------------- 1) TTM Squeeze ----------------
/**
 * TTM Squeeze를 계산합니다.
 * - 볼린저밴드(20, 2.0)가 켈트너채널(20, K=0.4 * ATR) 안에 있으면 squeezeOn = true.
 * - momentum: 최근 20개 (종가 - 중심값) 의 선형회귀 기울기. 양수면 상승 모멘텀.
 * - score: 0~5점 (스퀴즈 해제 + 모멘텀 강도 기준, kalo 사이트의 "TTM Score 3/5" 표기와 동일한 방식)
 */
function computeTTMSqueeze(candles, period = 20, bbMult = 2.0, kFactor = 0.4) {
  if (candles.length < period + 1) return { squeezeOn: null, fired: false, momentum: 0, direction: 'NEUTRAL', score: 0 };
  const closes = candles.map((c) => c.close);
  const mid = sma(closes, period);
  const sd = stddev(closes, period);
  const bbUpper = mid + bbMult * sd;
  const bbLower = mid - bbMult * sd;

  // Keltner 채널: 중심선 ± (ATR * multiplier). 표준 multiplier(1.5)를 쓰고,
  // kFactor(0.4)는 스퀴즈 판정의 민감도(볼린저 폭 대비 여유값)로 반영합니다.
  const atrVal = atr(candles, period) || 0;
  const kMultiplier = 1.5 - kFactor; // kFactor가 클수록(민감할수록) 켈트너 폭을 좁혀 스퀴즈가 더 쉽게 잡히게 함
  const kUpper = mid + atrVal * kMultiplier;
  const kLower = mid - atrVal * kMultiplier;
  const squeezeOn = bbUpper < kUpper && bbLower > kLower; // 볼린저가 켈트너 "안"에 있으면 스퀴즈

  // 모멘텀: (종가 - (최근 고가/저가 평균과 SMA의 평균)) 의 선형회귀 기울기
  const window = closes.slice(-period);
  const highs = candles.slice(-period).map((c) => c.high);
  const lows = candles.slice(-period).map((c) => c.low);
  const donchianMid = (Math.max(...highs) + Math.min(...lows)) / 2;
  const momentumSeries = window.map((c, i) => c - ((donchianMid + mid) / 2));
  const momentum = linregSlope(momentumSeries);

  // 직전 캔들도 계산해서 "스퀴즈가 막 풀렸는지(fired)"를 판단합니다.
  const prevCandles = candles.slice(0, -1);
  let prevSqueezeOn = squeezeOn;
  if (prevCandles.length >= period) {
    const prevCloses = prevCandles.map((c) => c.close);
    const prevMid = sma(prevCloses, period);
    const prevSd = stddev(prevCloses, period);
    const prevAtr = atr(prevCandles, period) || 0;
    const prevBbUpper = prevMid + bbMult * prevSd;
    const prevBbLower = prevMid - bbMult * prevSd;
    const prevKUpper = prevMid + prevAtr * 1.5;
    const prevKLower = prevMid - prevAtr * 1.5;
    prevSqueezeOn = prevBbUpper < prevKUpper && prevBbLower > prevKLower;
  }
  const fired = prevSqueezeOn === true && squeezeOn === false;

  const direction = momentum > 0 ? 'UP' : momentum < 0 ? 'DOWN' : 'NEUTRAL';
  // 점수(0~5): 스퀴즈 해제(2점) + 모멘텀 방향 일치(2점) + 모멘텀 강도(1점)
  let score = 0;
  if (fired) score += 2;
  if (direction === 'UP') score += 2;
  if (Math.abs(momentum) > sd * 0.1) score += 1;

  return { squeezeOn, fired, momentum, direction, score: Math.min(5, score) };
}

// ---------------- 2) Triple Screen (삼중창) ----------------
/**
 * 일봉(추세) → 1시간봉(눌림목) → 5분봉(진입 타이밍) 순서로 확인합니다.
 * 세 화면 모두 상승 방향으로 정렬되어야 alignment=true 를 반환합니다.
 */
async function computeTripleScreen(market) {
  try {
    const [daily, hourly, m5] = await Promise.all([
      bithumb.getCandles(market, 'days', 60),
      bithumb.getCandles(market, 'minutes', 60, 60),
      bithumb.getCandles(market, 'minutes', 60, 5)
    ]);
    if (daily.length < 25 || hourly.length < 20 || m5.length < 20) {
      return { alignment: false, dailyTrend: 'UNKNOWN', hourlySignal: 'UNKNOWN', entrySignal: 'UNKNOWN' };
    }
    // 1화면: 일봉 20일 EMA 기울기로 큰 추세 판단
    const dailyCloses = daily.map((c) => c.close);
    const ema20 = ema(dailyCloses.slice(-25, -5), 20);
    const ema20Now = ema(dailyCloses.slice(-20), 20);
    const dailyTrend = ema20Now > ema20 ? 'UP' : 'DOWN';

    // 2화면: 1시간봉에서 스토캐스틱 유사 지표로 "눌림목(과매도에서 반등)" 확인
    const hourlyCloses = hourly.map((c) => c.close);
    const recentLow = Math.min(...hourlyCloses.slice(-14));
    const recentHigh = Math.max(...hourlyCloses.slice(-14));
    const lastClose = hourlyCloses[hourlyCloses.length - 1];
    const stoch = recentHigh === recentLow ? 50 : ((lastClose - recentLow) / (recentHigh - recentLow)) * 100;
    const hourlySignal = dailyTrend === 'UP' ? (stoch < 40 ? 'PULLBACK_BUY' : 'WAIT') : (stoch > 60 ? 'PULLBACK_SELL' : 'WAIT');

    // 3화면: 5분봉에서 최근 3개 캔들이 단기 EMA를 상향 돌파했는지로 진입 타이밍 확인
    const m5Closes = m5.map((c) => c.close);
    const shortEma = ema(m5Closes.slice(-10), 5);
    const entrySignal = dailyTrend === 'UP'
      ? (m5Closes[m5Closes.length - 1] > shortEma ? 'BREAKOUT_UP' : 'WAIT')
      : (m5Closes[m5Closes.length - 1] < shortEma ? 'BREAKOUT_DOWN' : 'WAIT');

    const alignment = dailyTrend === 'UP' && hourlySignal === 'PULLBACK_BUY' && entrySignal === 'BREAKOUT_UP';
    return { alignment, dailyTrend, hourlySignal, entrySignal };
  } catch (e) {
    logger.log('warn', 'strategyEngine', `Triple Screen 계산 실패 (${market}): ${e.message}`);
    return { alignment: false, dailyTrend: 'ERROR', hourlySignal: 'ERROR', entrySignal: 'ERROR' };
  }
}

// ---------------- 3) Kelly 공식 투자비중 ----------------
/**
 * f* = W - (1-W)/R   (W: 승률, R: 평균수익/평균손실 비율)
 * 데이터가 너무 적으면(10건 미만) 보수적으로 절반만 반영합니다.
 * 결과는 항상 0.02(2%) ~ profile.investRatio(프로파일 상한) 사이로 제한됩니다.
 */
function computeKellyFraction(market, profileMaxRatio) {
  const trades = fileStore.readJson('trades.json', []).filter((t) => t.side === 'sell' && (!market || t.market === market));
  if (trades.length < 5) {
    return Math.min(profileMaxRatio, 0.05); // 데이터 부족 시 최소 비중(5%)만 사용
  }
  const wins = trades.filter((t) => (t.total || 0) > 0);
  const losses = trades.filter((t) => (t.total || 0) <= 0);
  const winRate = wins.length / trades.length;
  const avgWin = wins.length ? wins.reduce((a, b) => a + b.total, 0) / wins.length : 0;
  const avgLoss = losses.length ? Math.abs(losses.reduce((a, b) => a + b.total, 0) / losses.length) : 1;
  const R = avgLoss === 0 ? 1 : avgWin / avgLoss;
  let kelly = winRate - (1 - winRate) / (R || 1);
  if (trades.length < 10) kelly *= 0.5; // 표본이 적으면 보수적으로 절반만 반영
  kelly = Math.max(0.02, Math.min(profileMaxRatio, kelly));
  return kelly;
}

// ---------------- 종합 점수 + 등급 ----------------
/**
 * 0~100점 종합 점수를 계산하고 S(80+)/A(70~79)/F(70미만, 진입 거부) 등급을 매깁니다.
 */
function gradeFromScore(score) {
  if (score >= 80) return 'S';
  if (score >= 70) return 'A';
  return 'F';
}

async function evaluateMarket(market, candlesM1, profile) {
  const ttm = computeTTMSqueeze(candlesM1);
  const triple = await computeTripleScreen(market);

  let score = 0;
  score += ttm.score * 10;               // TTM 0~5점 -> 0~50점
  if (triple.alignment) score += 30;      // 삼중창 완전 정렬 시 +30
  else if (triple.dailyTrend === 'UP') score += 10; // 큰 추세만 맞아도 +10
  if (ttm.direction === 'UP' && ttm.fired) score += 20; // 스퀴즈 발사 + 상승 방향 보너스

  score = Math.max(0, Math.min(100, score));
  const grade = gradeFromScore(score);
  const kellyFraction = computeKellyFraction(market, profile.investRatio);

  return {
    market, score, grade,
    ttmScore: ttm.score, squeezeOn: ttm.squeezeOn, fired: ttm.fired, momentumDirection: ttm.direction,
    tripleScreen: triple,
    kellyFraction,
    fire: grade !== 'F' && ttm.fired && ttm.direction === 'UP',
    recommendedRatio: kellyFraction,
    evaluatedAt: new Date().toISOString()
  };
}

// ---------------- 평가 결과 캐시 ----------------
// Triple Screen은 API 호출(일봉/시간봉/분봉)이 3번 필요해서, 감시 코인이 많을 때
// 매 15초마다 전부 다시 계산하면 요청 제한(429)에 걸리기 쉽습니다. 그래서 코인당
// 평가 결과를 일정 시간(기본 5분) 캐시해두고, 그 사이에는 캐시된 등급/점수를 씁니다.
const evalCache = new Map(); // market -> { result, at }
const EVAL_CACHE_MS = 5 * 60 * 1000;

async function evaluateMarketCached(market, candlesM1, profile) {
  const cached = evalCache.get(market);
  if (cached && (Date.now() - cached.at) < EVAL_CACHE_MS) {
    return cached.result;
  }
  const result = await evaluateMarket(market, candlesM1, profile);
  evalCache.set(market, { result, at: Date.now() });
  return result;
}

function getCachedSignals() {
  const out = {};
  evalCache.forEach((v, k) => { out[k] = v.result; });
  return out;
}

module.exports = {
  computeTTMSqueeze, computeTripleScreen, computeKellyFraction, gradeFromScore,
  evaluateMarket, evaluateMarketCached, getCachedSignals
};
