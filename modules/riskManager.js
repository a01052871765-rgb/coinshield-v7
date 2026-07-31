/**
 * riskManager.js
 * -----------------------------------------------------------------------
 * 일 손실 한도, 연속 손실, Kill Switch 등 자산을 지키기 위한 규칙을 담당합니다.
 * 출금 API는 이 프로젝트 어디에도 구현되어 있지 않습니다 (요구사항 절대 금지 항목).
 */
const fileStore = require('./fileStore');
const logger = require('./logger');
const telegram = require('./telegram');
const stateStore = require('./stateStore');

let consecutiveLosses = 0;
let pausedUntil = null;
let dailyStats = { date: new Date().toISOString().slice(0, 10), realizedPnl: 0, startEquity: null };

function resetDailyIfNeeded(currentEquity) {
  const today = new Date().toISOString().slice(0, 10);
  if (dailyStats.date !== today) {
    dailyStats = { date: today, realizedPnl: 0, startEquity: currentEquity };
  }
  if (dailyStats.startEquity === null) dailyStats.startEquity = currentEquity;
}

/** 매매 체결 결과를 리스크 통계에 반영합니다. */
function recordTradeResult({ pnl, equity }) {
  resetDailyIfNeeded(equity);
  dailyStats.realizedPnl += pnl;
  if (pnl < 0) {
    consecutiveLosses += 1;
    const max = Number(process.env.MAX_CONSECUTIVE_LOSSES || 3);
    if (consecutiveLosses >= max) {
      pausedUntil = Date.now() + 60 * 60 * 1000; // 1시간 휴식
      logger.log('warn', 'riskManager', `연속 손실 ${consecutiveLosses}회 - 1시간 휴식`);
      telegram.notify(`⚠️ 연속 손실 ${consecutiveLosses}회로 1시간 동안 신규 진입을 중단합니다.`);
    }
  } else {
    consecutiveLosses = 0;
  }
}

/** 신규 진입 가능 여부를 확인합니다. */
function canEnterNewPosition(currentEquity) {
  resetDailyIfNeeded(currentEquity);
  if (pausedUntil && Date.now() < pausedUntil) {
    return { ok: false, reason: '연속 손실로 인한 휴식 시간입니다.' };
  }
  const limitPercent = Number(process.env.DAILY_LOSS_LIMIT_PERCENT || 3);
  if (dailyStats.startEquity) {
    const lossPercent = (-dailyStats.realizedPnl / dailyStats.startEquity) * 100;
    if (lossPercent >= limitPercent) {
      return { ok: false, reason: '일 손실 한도에 도달했습니다.' };
    }
  }
  return { ok: true };
}

function getDailyStats() {
  return { ...dailyStats, consecutiveLosses, pausedUntil };
}

/** Kill Switch: 자동매매 즉시 중지, 미체결 취소, (모의)청산은 호출측(autoTrader/orderManager)에서 수행합니다. */
async function triggerKillSwitch(reason = '사용자 요청') {
  stateStore.setFlag('killSwitchActive', true);
  stateStore.setFlag('autoTradingEnabled', false);
  stateStore.setState(stateStore.STATES.SAFE_STOPPED, `KillSwitch: ${reason}`);
  logger.log('warn', 'riskManager', `Kill Switch 실행: ${reason}`);
  await telegram.notify(`🛑 Kill Switch 실행됨\n사유: ${reason}\n자동매매가 즉시 중단되었습니다.`);
  return true;
}

module.exports = { recordTradeResult, canEnterNewPosition, getDailyStats, triggerKillSwitch };
