/**
 * patchAdvisor.js
 * -----------------------------------------------------------------------
 * 코드 수정이 필요한 오류를 발견했을 때 "패치 리포트"를 생성합니다.
 * 이 모듈은 절대로 스스로 코드를 수정하지 않습니다. 실거래 중에는 어떤 자동
 * 패치도 적용되지 않으며, Paper Trading에서 테스트를 통과하고 관리자가 직접
 * 승인해야만 "적용 대기" 상태로 표시됩니다. (ENABLE_AUTO_PATCH 기본값 false)
 */
const fileStore = require('./fileStore');
const logger = require('./logger');
const stateStore = require('./stateStore');
const secretsStore = require('./secretsStore');

function loadReports() {
  return fileStore.readJson('patch_reports.json', []);
}
function saveReports(list) {
  fileStore.writeJson('patch_reports.json', list);
}

/** 코드 수정이 필요해 보이는 오류에 대해 패치 리포트를 생성합니다. */
function createReport({ errorTime, errorMessage, func, endpoint, riskLevel = 'medium', suggestedFix = '(자동 제안 없음 - 개발자 확인 필요)' }) {
  const reports = loadReports();
  const report = {
    id: `PATCH-${Date.now()}`,
    createdAt: new Date().toISOString(),
    errorTime, errorMessage, function: func, endpoint, riskLevel,
    autoRecoverable: false,
    codeChangeRequired: true,
    suggestedFix,
    backupFileBeforeApply: null,
    testResult: 'PENDING',
    rollbackAvailable: true,
    adminApproved: false,
    status: 'AWAITING_REVIEW' // AWAITING_REVIEW -> APPROVED -> TESTED -> APPLIED (수동)
  };
  reports.push(report);
  saveReports(reports);
  stateStore.setState(stateStore.STATES.PATCH_REQUIRED, `패치 필요: ${func}`);
  logger.log('warn', 'patchAdvisor', `패치 리포트 생성됨: ${report.id}`);
  return report;
}

function getReports() {
  return loadReports();
}

/**
 * 관리자 승인 처리. ENABLE_AUTO_PATCH가 false이면 승인은 되지만 실제 코드는
 * 자동 적용되지 않고, "개발자가 수동으로 반영해야 함" 상태로만 남습니다.
 * Live Trading 중에는 승인 자체를 막습니다.
 */
function approvePatch(id, adminPin) {
  const adminPinValue = secretsStore.get('ADMIN_PIN');
  if (!adminPinValue || adminPin !== adminPinValue) {
    return { ok: false, reason: 'ADMIN_PIN이 일치하지 않습니다.' };
  }
  const state = stateStore.getState();
  if (state.mode === 'LIVE') {
    return { ok: false, reason: 'Live Trading 중에는 패치를 승인할 수 없습니다. Paper Trading으로 전환 후 진행하세요.' };
  }
  const reports = loadReports();
  const report = reports.find((r) => r.id === id);
  if (!report) return { ok: false, reason: '패치 리포트를 찾을 수 없습니다.' };

  report.adminApproved = true;
  report.status = 'APPROVED_PENDING_MANUAL_APPLY';
  if (process.env.ENABLE_AUTO_PATCH !== 'true') {
    report.testResult = 'NOT_RUN (ENABLE_AUTO_PATCH=false, 수동 적용 필요)';
  }
  saveReports(reports);
  logger.log('info', 'patchAdvisor', `패치 승인됨 (수동 적용 대기): ${id}`);
  return { ok: true, report };
}

module.exports = { createReport, getReports, approvePatch };
