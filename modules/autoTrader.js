/**
 * autoTrader.js
 * -----------------------------------------------------------------------
 * 자동매매 엔진의 핵심입니다. 서버에서만 실행되며, 모바일 화면이 꺼져도
 * 계속 작동합니다. TTM Squeeze + Triple Screen(삼중창) + Kelly 공식 비중 조절을
 * 결합한 strategyEngine.js의 판단을 바탕으로 진입/청산을 결정하고,
 * orderManager를 통해서만 주문을 실행합니다. (S/A 등급만 진입, F등급은 진입 거부)
 *
 * 흐름: IDLE → SIGNAL_DETECTED → PRECHECK_BALANCE → ORDER_CHANCE_CHECK →
 *      ORDER_READY → ORDER_SENT → ORDER_CONFIRMED → POSITION_OPEN →
 *      TAKE_PROFIT_OR_STOP_LOSS_MONITORING → SELL_SENT → POSITION_CLOSED
 */
const bithumb = require('./bithumbClient');
const marketManager = require('./marketManager');
const orderManager = require('./orderManager');
const positionManager = require('./positionManager');
const paperTrading = require('./paperTrading');
const riskManager = require('./riskManager');
const validators = require('./validators');
const stateStore = require('./stateStore');
const logger = require('./logger');
const telegram = require('./telegram');
const fileStore = require('./fileStore');
const strategyEngine = require('./strategyEngine');

let running = false;      // autoCycle 중복 실행 방지
let timer = null;
const priceCache = new Map(); // market -> { price, ts }
const candleCache = new Map(); // market -> 최근 5분봉 근사 캔들 (TTM Squeeze 계산용)

function getSettings() {
  return fileStore.readJson('settings.json', {});
}

/** 가격을 갱신하고, TTM Squeeze 계산에 쓸 초경량 5분봉 캔들을 근사로 쌓습니다. */
async function updatePrices(markets) {
  const now = Date.now();
  const BATCH = 30;
  for (let i = 0; i < markets.length; i += BATCH) {
    const batch = markets.slice(i, i + BATCH);
    try {
      const tickers = await bithumb.getTicker(batch);
      (tickers || []).forEach((t) => {
        priceCache.set(t.market, { price: t.trade_price, ts: now });
        const arr = candleCache.get(t.market) || [];
        const price = t.trade_price;
        arr.push({ open: price, high: t.high_price || price, low: t.low_price || price, close: price, ts: now });
        if (arr.length > 60) arr.shift();
        candleCache.set(t.market, arr);
      });
    } catch (e) {
      logger.log('warn', 'autoTrader', `시세 갱신 실패 (일부): ${e.message}`);
    }
  }
}

/**
 * strategyEngine으로 종합 평가(TTM Squeeze/Triple Screen/Kelly)를 수행하고,
 * S/A 등급(70점 이상)만 진입 후보로 통과시킵니다. F등급은 무조건 거부합니다.
 */
async function evaluateEntry(market, marketInfo, profile) {
  if (marketInfo.isCaution || marketInfo.isLowLiquidity) return null;
  if (marketInfo.changeRate >= 0.15) return null; // 급등 직후 추격매수 방지
  const candles = candleCache.get(market) || [];
  if (candles.length < 15) return null;
  const signal = await strategyEngine.evaluateMarketCached(market, candles, profile);
  if (signal.grade === 'F') return null; // F등급(70점 미만)은 진입 거부
  if (!signal.fire) return null;
  return signal;
}

/** 단일 코인에 대한 자동매매 사이클(신규 진입 또는 청산 판단). */
async function processMarket(market, mode, profile) {
  const marketInfo = marketManager.getMarkets().find((m) => m.market === market);
  if (!marketInfo) return;
  const priceInfo = priceCache.get(market);
  if (!priceInfo || !validators.isFresh(priceInfo.ts) || !validators.isValidPrice(priceInfo.price)) return;
  if (orderManager.hasOpenOrder(market)) return;

  const position = positionManager.getPosition(market);

  if (!position) {
    // 진입 검토
    const canEnter = riskManager.canEnterNewPosition(getEquityEstimate(mode));
    if (!canEnter.ok) return;
    const signal = await evaluateEntry(market, marketInfo, profile);
    if (!signal) return; // F등급이거나 신호(FIRE) 조건 미충족 시 진입하지 않음

    const settings = getSettings();
    const availableKrw = mode === 'PAPER' ? paperTrading.getPaperBalance().krw : await getLiveAvailableKrw();
    // Kelly 공식으로 계산된 비중(과거 승률/손익비 기반)을 프로파일 상한 이내로 사용합니다.
    const investRatio = signal.kellyFraction;
    const krwAmount = Math.floor(availableKrw * investRatio);
    if (!validators.meetsMinOrder(krwAmount)) return;

    const positions = positionManager.getPositions();
    if (positions.length >= (settings.custom?.maxConcurrentPositions || 5)) return;

    const result = await orderManager.placeOrder({
      side: 'buy', market, price: priceInfo.price, priceTimestamp: priceInfo.ts,
      krwAmount, auto: true, mode
    });
    if (result.ok) {
      const entryPrice = result.trade.price;
      positionManager.openPosition({
        market, qty: result.trade.qty, entryPrice,
        stopLossPrice: entryPrice * (1 - profile.stopLoss),
        takeProfitPrice: entryPrice * (1 + profile.takeProfit),
        clientOrderId: result.trade.clientOrderId, mode,
        grade: signal.grade, score: signal.score, kellyFraction: signal.kellyFraction
      });
      logger.log('info', 'autoTrader', `${market} 진입 (등급 ${signal.grade}, 점수 ${signal.score}, Kelly 비중 ${(signal.kellyFraction * 100).toFixed(1)}%)`);
    }
  } else {
    // 청산 검토 (익절/손절)
    const price = priceInfo.price;
    let shouldSell = false, sellReason = '';
    if (price <= position.stopLossPrice) { shouldSell = true; sellReason = '손절'; }
    else if (price >= position.takeProfitPrice) { shouldSell = true; sellReason = '익절'; }

    if (shouldSell) {
      const result = await orderManager.placeOrder({
        side: 'sell', market, price, priceTimestamp: priceInfo.ts,
        qty: position.qty, auto: true, mode
      });
      if (result.ok) {
        positionManager.closePosition(market, result.trade.qty);
        const pnl = (result.trade.price - position.entryPrice) * result.trade.qty;
        riskManager.recordTradeResult({ pnl, equity: getEquityEstimate(mode) });
        logger.log('info', 'autoTrader', `${sellReason} 청산: ${market} pnl=${pnl.toFixed(0)}`);
      }
    }
  }
}

async function getLiveAvailableKrw() {
  try {
    const accounts = await bithumb.getAccounts();
    const krwAcc = accounts.find((a) => a.currency === 'KRW');
    return krwAcc ? Number(krwAcc.balance) : 0;
  } catch (e) {
    return 0;
  }
}

function getEquityEstimate(mode) {
  if (mode === 'PAPER') {
    const acc = paperTrading.getPaperBalance();
    let total = acc.krw;
    Object.keys(acc.holdings).forEach((m) => {
      const p = priceCache.get(m);
      if (p) total += acc.holdings[m].qty * p.price;
    });
    return total;
  }
  return 10_000_000; // Live 자산 추정은 balance API로 별도 조회 (단순화)
}

/** 자동매매 메인 루프. 코인별로 순차 처리하되, 하나의 오류가 전체를 멈추지 않게 합니다. */
async function tick() {
  if (running) return; // autoCycle 중복 실행 방지
  running = true;
  try {
    const state = stateStore.getState();
    if (![stateStore.STATES.PAPER_RUNNING, stateStore.STATES.LIVE_RUNNING].includes(state.current)) return;

    const settings = getSettings();
    const markets = settings.selectedMarkets && settings.selectedMarkets.length > 0
      ? settings.selectedMarkets
      : marketManager.getTopByVolume(settings.topVolumeCount || 20);

    await updatePrices(markets);

    const profile = settings.profile === 'custom' ? settings.custom : (settings.profiles[settings.profile] || settings.profiles.balanced);
    const mode = state.mode;

    for (const market of markets) {
      try {
        await processMarket(market, mode, profile);
      } catch (e) {
        // 특정 코인 오류가 전체 엔진을 멈추게 하지 않습니다.
        marketManager.recordCoinError(market);
        logger.logError({
          feature: 'autoTrader', affectedMarket: market, errorMessage: e.message,
          autoRecoverable: true, userMessage: `${market} 처리 중 오류가 발생하여 해당 코인만 건너뜁니다.`
        });
      }
    }
  } finally {
    running = false;
  }
}

function start(intervalMs = 15000) {
  if (timer) return;
  timer = setInterval(() => { tick().catch((e) => logger.log('error', 'autoTrader', e.message)); }, intervalMs);
  logger.log('info', 'autoTrader', '자동매매 루프 시작');
}

function stop() {
  if (timer) { clearInterval(timer); timer = null; }
  logger.log('info', 'autoTrader', '자동매매 루프 중지');
}

/** UI(실시간 신호 화면)에서 조회할 수 있도록 현재 캐시된 신호(등급/점수/Kelly 비중)를 반환합니다. */
function getSignals() {
  return strategyEngine.getCachedSignals();
}

module.exports = { start, stop, tick, getSignals };
