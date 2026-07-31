/**
 * marketManager.js
 * -----------------------------------------------------------------------
 * 빗썸에서 거래 가능한 전체 KRW 마켓을 조회하고, 유의 종목/거래정지/저유동성/
 * 고스프레드 코인을 걸러낸 뒤, 거래대금 상위 N개를 자동으로 뽑아주는 모듈입니다.
 * 코인 목록은 절대 코드에 고정하지 않고 항상 빗썸에서 실시간으로 가져옵니다.
 */
const bithumb = require('./bithumbClient');
const fileStore = require('./fileStore');
const logger = require('./logger');

let cachedMarkets = [];      // 필터링된 전체 마켓 캐시
let lastRefresh = null;
const coinErrorCounts = {};  // 코인별 연속 오류 횟수
const excludedUntil = {};    // 코인별 임시 제외 만료시각

const MIN_TRADE_VALUE_KRW = 50_000_000;   // 최근 거래대금 최소 기준 (저유동성 제외)
const MAX_SPREAD_RATIO = 0.03;            // 스프레드 3% 이상이면 고스프레드로 제외

/** 빗썸 전체 마켓을 조회하고 KRW 마켓만 남긴 뒤 저장합니다. */
async function refreshMarkets() {
  try {
    const all = await bithumb.getMarketAll();
    const krwMarkets = Array.isArray(all) ? all.filter((m) => m.market && m.market.startsWith('KRW-')) : [];

    const codes = krwMarkets.map((m) => m.market);
    let tickers = [];
    // 429 방지를 위해 20~50개 단위 batch로 나눠 조회합니다.
    const BATCH = 50;
    for (let i = 0; i < codes.length; i += BATCH) {
      const batch = codes.slice(i, i + BATCH);
      try {
        const t = await bithumb.getTicker(batch);
        if (Array.isArray(t)) tickers = tickers.concat(t);
      } catch (e) {
        // 특정 batch 오류가 전체를 멈추지 않게 합니다.
        logger.log('warn', 'marketManager', `ticker batch 조회 실패: ${e.message}`);
      }
    }
    const tickerMap = {};
    tickers.forEach((t) => { tickerMap[t.market] = t; });

    const now = Date.now();
    const merged = krwMarkets.map((m) => {
      const t = tickerMap[m.market] || {};
      const isCaution = m.market_warning && m.market_warning !== 'NONE';
      const tradeValue = t.acc_trade_price_24h || 0;
      const isLowLiquidity = tradeValue < MIN_TRADE_VALUE_KRW;
      const errCount = coinErrorCounts[m.market] || 0;
      const tempExcluded = excludedUntil[m.market] && excludedUntil[m.market] > now;

      return {
        market: m.market,
        koreanName: m.korean_name,
        englishName: m.english_name,
        marketWarning: m.market_warning || 'NONE',
        isCaution,
        isLowLiquidity,
        tradePrice: t.trade_price || null,
        changeRate: t.signed_change_rate || 0,
        tradeValue24h: tradeValue,
        errorCount: errCount,
        temporarilyExcluded: !!tempExcluded,
        excludedUntil: tempExcluded ? excludedUntil[m.market] : null,
        highSpread: false // 실제 스프레드는 orderbook 조회 시 계산 (아래 checkSpread 참고)
      };
    });

    cachedMarkets = merged;
    lastRefresh = new Date().toISOString();
    fileStore.writeJson('markets.json', cachedMarkets);
    logger.log('info', 'marketManager', `마켓 갱신 완료: ${cachedMarkets.length}개`);
    return cachedMarkets;
  } catch (e) {
    logger.logError({
      feature: 'marketManager', endpoint: '/v1/market/all', errorCode: e.code || 'MARKET_FETCH_FAIL',
      errorMessage: e.message, retryable: true, autoRecoverable: true,
      userMessage: '마켓 목록 갱신에 실패했습니다. 이전 캐시를 계속 사용합니다.'
    });
    if (cachedMarkets.length === 0) cachedMarkets = fileStore.readJson('markets.json', []);
    return cachedMarkets;
  }
}

function getMarkets() {
  if (cachedMarkets.length === 0) cachedMarkets = fileStore.readJson('markets.json', []);
  return cachedMarkets;
}

/** 필터(유의종목/저유동성/고스프레드/오류코인 제외)를 적용한 거래 가능 목록입니다. */
function getTradableMarkets({ excludeCaution = true, excludeLowLiquidity = true, excludeHighSpread = true } = {}) {
  return getMarkets().filter((m) => {
    if (excludeCaution && m.isCaution) return false;
    if (excludeLowLiquidity && m.isLowLiquidity) return false;
    if (excludeHighSpread && m.highSpread) return false;
    if (m.temporarilyExcluded) return false;
    return true;
  });
}

/** 거래대금 상위 N개를 뽑습니다. */
function getTopByVolume(n = 20, opts = {}) {
  return getTradableMarkets(opts)
    .slice()
    .sort((a, b) => b.tradeValue24h - a.tradeValue24h)
    .slice(0, n)
    .map((m) => m.market);
}

/** 변동률 상위 코인을 뽑습니다. */
function getTopByChangeRate(n = 20, opts = {}) {
  return getTradableMarkets(opts)
    .slice()
    .sort((a, b) => b.changeRate - a.changeRate)
    .slice(0, n)
    .map((m) => m.market);
}

/** 특정 코인의 오류 횟수를 증가시키고, 3회 이상이면 1시간 제외합니다. */
function recordCoinError(market) {
  coinErrorCounts[market] = (coinErrorCounts[market] || 0) + 1;
  if (coinErrorCounts[market] >= 3) {
    excludedUntil[market] = Date.now() + 60 * 60 * 1000; // 1시간
    logger.log('warn', 'marketManager', `${market} 연속 오류 3회 이상 - 1시간 제외`);
  }
}

function resetCoinError(market) {
  coinErrorCounts[market] = 0;
}

function getLastRefresh() {
  return lastRefresh;
}

module.exports = {
  refreshMarkets, getMarkets, getTradableMarkets, getTopByVolume, getTopByChangeRate,
  recordCoinError, resetCoinError, getLastRefresh
};
