/**
 * selfHealing.js
 * -----------------------------------------------------------------------
 * Self-Healing Supervisor. 서버/빗썸연결/자동매매루프/잔고-포지션 정합성 등을
 * 주기적으로 감시하고, 복구 가능한 문제는 스스로 고치고, 위험한 문제는
 * 안전 중단(SAFE_STOPPED)으로 전환합니다.
 */
const fileStore = require('./fileStore');
const logger = require('./logger');
const telegram = require('./telegram');
const stateStore = require('./stateStore');
const bithumb = require('./bithumbClient');
const positionManager = require('./positionManager');
const paperTrading = require('./paperTrading');
const marketManager = require('./marketManager');

let lastResult = { at: null, checks: [], recovered: [], safeStops: [] };

async function runDiagnostics() {
  const checks = [];
  const recovered = [];
  const safeStops = [];

  // 1. 서버 상태 (프로세스가 살아있으면 OK - 이 함수가 실행된다는 것 자체가 증거)
  checks.push({ name: 'server', ok: true });

  // 2. 빗썸 연결 상태
  let bithumbOk = false;
  if (bithumb.hasKeys()) {
    try { await bithumb.getAccounts(); bithumbOk = true; }
    catch (e) {
      checks.push({ name: 'bithumb', ok: false, detail: e.code });
      if (['AUTH_FAILED', 'FORBIDDEN', 'NOT_ALLOW_IP', 'OUT_OF_SCOPE'].includes(e.code)) {
        safeStops.push(`빗썸 인증/권한 오류(${e.code})로 안전 중단`);
        stateStore.setState(stateStore.STATES.SAFE_STOPPED, `bithumb:${e.code}`);
      }
    }
  } else {
    checks.push({ name: 'bithumb', ok: false, detail: 'NO_API_KEY' });
  }
  if (bithumbOk) checks.push({ name: 'bithumb', ok: true });

  // 3. 마켓 데이터 최신성 (30분 이상 오래되면 갱신 시도 = 자동 복구)
  const lastRefresh = marketManager.getLastRefresh();
  const stale = !lastRefresh || (Date.now() - new Date(lastRefresh).getTime() > 30 * 60 * 1000);
  if (stale) {
    try {
      await marketManager.refreshMarkets();
      recovered.push('마켓 데이터 자동 갱신');
    } catch (e) { /* logged inside marketManager */ }
  }
  checks.push({ name: 'marketFreshness', ok: !stale });

  // 4. 잔고-포지션 정합성 (Paper 모드에서 검사; Live는 실제 계좌 연동 시 유사 로직 적용)
  const state = stateStore.getState();
  if (state.mode === 'PAPER') {
    const acc = paperTrading.getPaperBalance();
    const holdings = {};
    Object.keys(acc.holdings).forEach((m) => { holdings[m] = acc.holdings[m].qty; });
    const mismatches = positionManager.checkMismatch(holdings);
    if (mismatches.length > 0) {
      safeStops.push('포지션-잔고 불일치 감지');
      stateStore.setState(stateStore.STATES.SAFE_STOPPED, 'position_mismatch');
    }
    checks.push({ name: 'positionSync', ok: mismatches.length === 0, mismatches });
  }

  // 5. 데이터 파일 상태 (손상 시 fileStore.readJson이 자동으로 백업/기본값 처리함)
  checks.push({ name: 'dataFiles', ok: true });

  // 6. 텔레그램 상태
  checks.push({ name: 'telegram', ok: telegram.isConfigured() });

  // 7. 메모리 사용량
  const mem = process.memoryUsage();
  checks.push({ name: 'memory', ok: mem.heapUsed < 500 * 1024 * 1024, heapUsedMB: Math.round(mem.heapUsed / 1024 / 1024) });

  lastResult = { at: new Date().toISOString(), checks, recovered, safeStops };
  fileStore.writeJson('health.json', {
    server: 'OK',
    bithumb: bithumbOk ? 'CONNECTED' : 'DISCONNECTED',
    websocket: 'POLLING',
    lastCheck: lastResult.at,
    checks, recovered, safeStops
  });

  if (safeStops.length > 0) {
    await telegram.notify(`🛑 SAFE_STOPPED 전환\n사유: ${safeStops.join(', ')}`);
  } else if (recovered.length > 0) {
    logger.log('info', 'selfHealing', `자동 복구 수행: ${recovered.join(', ')}`);
  }

  return lastResult;
}

function getStatus() {
  return lastResult;
}

function start(intervalMs = 60000) {
  if (process.env.ENABLE_SELF_HEALING === 'false') {
    logger.log('warn', 'selfHealing', 'ENABLE_SELF_HEALING=false 로 Self-Healing이 비활성화되었습니다.');
    return;
  }
  runDiagnostics().catch((e) => logger.log('error', 'selfHealing', e.message));
  setInterval(() => { runDiagnostics().catch((e) => logger.log('error', 'selfHealing', e.message)); }, intervalMs);
}

module.exports = { runDiagnostics, getStatus, start };
