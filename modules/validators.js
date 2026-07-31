/**
 * validators.js
 * -----------------------------------------------------------------------
 * 주문을 보내기 전에 반드시 통과해야 하는 검증 로직들을 모아둔 모듈입니다.
 * "주문 전 검증 없이는 절대 주문하지 않는다"는 원칙을 이 파일이 지킵니다.
 */

const MIN_ORDER_KRW = 5000; // 빗썸 최소 주문금액 (일반적으로 5,000원)

/** 시세가 유효한지 확인합니다 (0, null, undefined, NaN 이면 안됨). */
function isValidPrice(price) {
  return typeof price === 'number' && isFinite(price) && price > 0;
}

/** 데이터가 오래되지 않았는지 확인합니다 (기본 30초 이내). */
function isFresh(timestamp, maxAgeMs = 30000) {
  if (!timestamp) return false;
  return (Date.now() - timestamp) <= maxAgeMs;
}

/** 최소 주문금액을 충족하는지 확인합니다. */
function meetsMinOrder(krwAmount) {
  return krwAmount >= MIN_ORDER_KRW;
}

/** 매수 주문 시 사용 가능 KRW의 97% (설정값) 이하인지 확인/보정합니다. */
function capBuyAmount(availableKrw, ratio = Number(process.env.MAX_ORDER_KRW_RATIO || 0.97)) {
  const maxUsable = Math.floor(availableKrw * ratio);
  return maxUsable;
}

/** 매도 수량이 보유 수량을 초과하지 않는지 확인합니다. */
function hasEnoughToSell(holdingQty, sellQty) {
  return sellQty > 0 && sellQty <= holdingQty;
}

/** 수량 소수점을 보정합니다 (기본 8자리, 내림). */
function truncateQty(qty, decimals = 8) {
  const factor = Math.pow(10, decimals);
  return Math.floor(qty * factor) / factor;
}

/** 종합 사전 검증. 하나라도 실패하면 이유와 함께 false를 반환합니다. */
function validateOrder({ side, price, priceTimestamp, availableKrw, holdingQty, orderKrw, orderQty, hasOpenOrder }) {
  if (!isValidPrice(price)) return { ok: false, reason: '현재가가 유효하지 않습니다.' };
  if (!isFresh(priceTimestamp)) return { ok: false, reason: '시세 데이터가 오래되었습니다.' };
  if (hasOpenOrder) return { ok: false, reason: '동일 코인에 미체결 주문이 존재합니다.' };

  if (side === 'buy') {
    if (!meetsMinOrder(orderKrw)) return { ok: false, reason: '최소 주문금액에 미달합니다.' };
    const cap = capBuyAmount(availableKrw);
    if (orderKrw > cap) return { ok: false, reason: '주문금액이 사용 가능 KRW(97% 한도)를 초과합니다.' };
  } else if (side === 'sell') {
    if (!hasEnoughToSell(holdingQty, orderQty)) return { ok: false, reason: '매도 수량이 보유 수량을 초과합니다.' };
  }
  return { ok: true };
}

module.exports = { isValidPrice, isFresh, meetsMinOrder, capBuyAmount, hasEnoughToSell, truncateQty, validateOrder, MIN_ORDER_KRW };
