/**
 * positionManager.js
 * -----------------------------------------------------------------------
 * 포지션(보유 코인)을 관리합니다. "체결 확인 전에는 포지션으로 등록하지 않는다"
 * 원칙을 지키며, 서버 재시작 시 positions.json 기준으로 복구하고 실제 잔고와
 * 재동기화합니다. 불일치가 발견되면 SAFE_STOPPED 로 전환해야 합니다 (autoTrader에서 처리).
 */
const fileStore = require('./fileStore');
const logger = require('./logger');

function loadPositions() {
  return fileStore.readJson('positions.json', []);
}
function savePositions(list) {
  fileStore.writeJson('positions.json', list);
}

function getPositions() {
  return loadPositions();
}

function getPosition(market) {
  return loadPositions().find((p) => p.market === market) || null;
}

/** 체결 확인이 끝난 뒤에만 호출되어야 합니다. */
function openPosition({ market, qty, entryPrice, stopLossPrice, takeProfitPrice, clientOrderId, mode, grade, score, kellyFraction }) {
  const list = loadPositions();
  const existing = list.find((p) => p.market === market);
  if (existing) {
    // 추가 매수: 평단가 재계산
    const newQty = existing.qty + qty;
    existing.entryPrice = ((existing.qty * existing.entryPrice) + (qty * entryPrice)) / newQty;
    existing.qty = newQty;
    existing.stopLossPrice = stopLossPrice;
    existing.takeProfitPrice = takeProfitPrice;
    existing.updatedAt = new Date().toISOString();
  } else {
    list.push({
      market, qty, entryPrice, stopLossPrice, takeProfitPrice,
      clientOrderId, mode, grade: grade || null, score: score || null, kellyFraction: kellyFraction || null,
      openedAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    });
  }
  savePositions(list);
  return getPosition(market);
}

function closePosition(market, closeQty) {
  let list = loadPositions();
  const pos = list.find((p) => p.market === market);
  if (!pos) return null;
  pos.qty -= closeQty;
  if (pos.qty <= 0.00000001) {
    list = list.filter((p) => p.market !== market);
  }
  savePositions(list);
  return pos;
}

/** 실제 빗썸 잔고(또는 모의 잔고)와 positions.json 을 비교해 불일치를 찾습니다. */
function checkMismatch(actualHoldings) {
  const list = loadPositions();
  const mismatches = [];
  list.forEach((p) => {
    const actualQty = actualHoldings[p.market] || 0;
    if (Math.abs(actualQty - p.qty) > Math.max(0.00000001, p.qty * 0.001)) {
      mismatches.push({ market: p.market, expected: p.qty, actual: actualQty });
    }
  });
  return mismatches;
}

module.exports = { getPositions, getPosition, openPosition, closePosition, checkMismatch };
