/**
 * orderManager.js
 * -----------------------------------------------------------------------
 * 실제 주문(매수/매도) 처리를 담당합니다. Paper 모드에서는 paperTrading.js 를
 * 사용하고, Live 모드에서는 bithumbClient.js 로 실제 주문을 보냅니다.
 * 이 파일에 명시된 순서(문서 15번 항목, 주문 전 검증 23단계)를 그대로 따릅니다.
 */
const { v4: uuidv4 } = require('uuid');
const bithumb = require('./bithumbClient');
const paperTrading = require('./paperTrading');
const positionManager = require('./positionManager');
const validators = require('./validators');
const logger = require('./logger');
const telegram = require('./telegram');
const fileStore = require('./fileStore');
const marketManager = require('./marketManager');

const usedClientOrderIds = new Set();
const openOrdersByMarket = new Map(); // 코인별 미체결 주문 존재 여부 (중복 주문 방지)
const coinLocks = new Set();          // 코인별 lock

function generateClientOrderId(market) {
  let id;
  do {
    id = `CS7-${market}-${Date.now()}-${uuidv4().slice(0, 8)}`;
  } while (usedClientOrderIds.has(id));
  usedClientOrderIds.add(id);
  return id;
}

function lockCoin(market) {
  if (coinLocks.has(market)) return false;
  coinLocks.add(market);
  return true;
}
function unlockCoin(market) {
  coinLocks.delete(market);
}

function recordTrade(trade) {
  const list = fileStore.readJson('trades.json', []);
  list.push(trade);
  fileStore.writeJson('trades.json', list.slice(-5000));
}

/**
 * 매수/매도 공통 주문 처리 함수.
 * side: 'buy' | 'sell'
 */
async function placeOrder({ side, market, price, priceTimestamp, krwAmount, qty, auto = true, mode }) {
  // 1. 코인 lock 확인
  if (!lockCoin(market)) {
    return { ok: false, reason: `${market} 코인은 현재 다른 주문 처리 중입니다 (lock).` };
  }
  try {
    // 2. 미체결 주문 존재 여부 확인 (중복 주문 방지)
    if (openOrdersByMarket.get(market)) {
      return { ok: false, reason: `${market} 코인에 미체결 주문이 이미 존재합니다.` };
    }

    // 3. 잔고/보유수량 조회
    let availableKrw = 0, holdingQty = 0;
    if (mode === 'PAPER') {
      const acc = paperTrading.getPaperBalance();
      availableKrw = acc.krw;
      holdingQty = (acc.holdings[market] && acc.holdings[market].qty) || 0;
    } else {
      const accounts = await bithumb.getAccounts();
      const krwAcc = accounts.find((a) => a.currency === 'KRW');
      availableKrw = krwAcc ? Number(krwAcc.balance) : 0;
      const coinCode = market.split('-')[1];
      const coinAcc = accounts.find((a) => a.currency === coinCode);
      holdingQty = coinAcc ? Number(coinAcc.balance) : 0;
    }

    // 4. 사전 검증 (validators.js)
    const orderKrw = side === 'buy' ? krwAmount : qty * price;
    const check = validators.validateOrder({
      side, price, priceTimestamp, availableKrw, holdingQty,
      orderKrw, orderQty: qty, hasOpenOrder: !!openOrdersByMarket.get(market)
    });
    if (!check.ok) {
      logger.log('warn', 'orderManager', `주문 검증 실패: ${check.reason}`, { market, side });
      return { ok: false, reason: check.reason };
    }

    // 5. client_order_id 생성 및 중복 확인
    const clientOrderId = generateClientOrderId(market);

    openOrdersByMarket.set(market, { clientOrderId, side, status: 'PENDING' });

    // 6. 실제 주문 전송 (Paper 또는 Live)
    let result;
    if (mode === 'PAPER') {
      result = side === 'buy'
        ? paperTrading.simulateBuy({ market, price, krwAmount: validators.capBuyAmount(availableKrw) < krwAmount ? validators.capBuyAmount(availableKrw) : krwAmount })
        : paperTrading.simulateSell({ market, price, qty });
    } else {
      const finalQty = side === 'buy' ? validators.truncateQty(validators.capBuyAmount(availableKrw) / price) : validators.truncateQty(qty);
      const payload = {
        market,
        side,
        volume: String(finalQty),
        price: String(price),
        ord_type: 'limit',
        identifier: clientOrderId
      };
      const apiResult = await bithumb.placeOrder(payload);
      // 체결 확인 (부분/전체 체결 구분)
      const status = await bithumb.getOrder(apiResult.uuid);
      result = {
        ok: status && (status.state === 'done' || status.state === 'cancel'),
        qty: Number(status?.executed_volume || 0),
        price,
        fee: Number(status?.paid_fee || 0),
        total: Number(status?.executed_volume || 0) * price,
        orderId: apiResult.uuid,
        partial: status?.state === 'wait' && Number(status?.executed_volume || 0) > 0
      };
    }

    openOrdersByMarket.delete(market);

    if (!result.ok) {
      logger.log('error', 'orderManager', `주문 실패: ${result.reason || '알 수 없음'}`, { market, side });
      await telegram.notify(`❌ 주문 실패\n코인: ${market}\n사유: ${result.reason || '알 수 없음'}\nclient_order_id: ${clientOrderId}`);
      marketManager.recordCoinError(market);
      return { ok: false, reason: result.reason || '주문 실패' };
    }

    marketManager.resetCoinError(market);

    // 7. 체결 확인 후에만 포지션 등록
    const trade = {
      time: new Date().toISOString(),
      market, side, mode, auto,
      price: result.price, qty: result.qty, fee: result.fee, total: result.total,
      clientOrderId, orderId: result.orderId || null, partial: !!result.partial
    };
    recordTrade(trade);

    // 8. 텔레그램 알림
    await telegram.notifyTrade({
      mode, side, auto, market, status: result.partial ? '부분체결' : '전체체결',
      price: result.price, volume: result.qty, total: result.total, fee: result.fee,
      filledAt: trade.time, clientOrderId
    });

    return { ok: true, trade };
  } finally {
    unlockCoin(market);
  }
}

function hasOpenOrder(market) {
  return !!openOrdersByMarket.get(market);
}

module.exports = { placeOrder, generateClientOrderId, hasOpenOrder, lockCoin, unlockCoin };
