/**
 * scheduler.js
 * -----------------------------------------------------------------------
 * 주기적으로 실행되어야 하는 작업들(마켓 목록 갱신, Self-Healing 점검 등)을
 * 한 곳에서 시작시키는 모듈입니다.
 */
const marketManager = require('./marketManager');
const selfHealing = require('./selfHealing');
const logger = require('./logger');

function start() {
  // 서버 시작 시 1회 즉시 실행
  marketManager.refreshMarkets().catch((e) => logger.log('error', 'scheduler', e.message));

  // 마켓 목록은 10분마다 갱신 (문서 요구사항: 5~30분 주기)
  setInterval(() => {
    marketManager.refreshMarkets().catch((e) => logger.log('error', 'scheduler', e.message));
  }, 10 * 60 * 1000);

  // Self-Healing Supervisor는 1분마다 점검
  selfHealing.start(60 * 1000);

  logger.log('info', 'scheduler', '스케줄러 시작됨 (마켓 갱신 10분, Self-Healing 1분)');
}

module.exports = { start };
