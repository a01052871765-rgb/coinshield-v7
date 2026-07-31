/**
 * paperTrading.js
 * -----------------------------------------------------------------------
 * 모의거래(Paper Trading) 엔진입니다. 실제 주문을 보내지 않고, 가상 잔고로
 * 매수/매도를 시뮬레이션합니다. 기본값은 항상 이 모드입니다.
 */
const fileStore = require('./fileStore');
const logger = require('./logger');

const STARTING_KRW = 10_000_000; // 모의거래 시작 잔고 (1천만원)

function loadPaperAccount() {
  return fileStore.readJson('paper_account.json', { krw: STARTING_KRW, holdings: {} });
}
function savePaperAccount(acc) {
  fileStore.writeJson('paper_account.json', acc);
}

function getPaperBalance() {
  return loadPaperAccount();
}

/** 모의 매수를 시뮬레이션합니다. */
function simulateBuy({ market, price, krwAmount, feeRate = 0.0004 }) {
  const acc = loadPaperAccount();
  const fee = krwAmount * feeRate;
  const netKrw = krwAmount - fee;
  if (krwAmount > acc.krw) {
    return { ok: false, reason: '모의 잔고 부족' };
  }
  const qty = netKrw / price;
  acc.krw -= krwAmount;
  acc.holdings[market] = acc.holdings[market] || { qty: 0, avgPrice: 0 };
  const prev = acc.holdings[market];
  const newQty = prev.qty + qty;
  prev.avgPrice = newQty > 0 ? ((prev.qty * prev.avgPrice) + (qty * price)) / newQty : price;
  prev.qty = newQty;
  savePaperAccount(acc);
  logger.log('info', 'paperTrading', `모의 매수 체결: ${market} ${qty}@${price}`);
  return { ok: true, qty, price, fee, total: krwAmount };
}

/** 모의 매도를 시뮬레이션합니다. */
function simulateSell({ market, price, qty, feeRate = 0.0004 }) {
  const acc = loadPaperAccount();
  const holding = acc.holdings[market];
  if (!holding || holding.qty < qty) {
    return { ok: false, reason: '모의 보유 수량 부족' };
  }
  const gross = qty * price;
  const fee = gross * feeRate;
  const net = gross - fee;
  holding.qty -= qty;
  acc.krw += net;
  savePaperAccount(acc);
  logger.log('info', 'paperTrading', `모의 매도 체결: ${market} ${qty}@${price}`);
  return { ok: true, qty, price, fee, total: net, avgEntryPrice: holding.avgPrice };
}

module.exports = { getPaperBalance, simulateBuy, simulateSell, STARTING_KRW };
