/**
 * auth.js
 * -----------------------------------------------------------------------
 * 빗썸 연동 확인 흐름을 담당합니다. 문서의 "연동 확인 순서" 12단계를 실제로
 * 수행하고, 성공/실패를 stateStore 에 반영합니다.
 */
const bithumb = require('./bithumbClient');
const stateStore = require('./stateStore');
const logger = require('./logger');

/**
 * 빗썸 연동 상태를 점검합니다.
 * 반환값 status: DISCONNECTED | CONNECTED | ERROR
 */
async function checkConnection() {
  if (!bithumb.hasKeys()) {
    stateStore.setState(stateStore.STATES.DISCONNECTED, 'API 키 미설정');
    return { connected: false, reason: 'NO_API_KEY', message: '.env에 빗썸 API Key/Secret Key를 입력해 주세요.' };
  }

  stateStore.setState(stateStore.STATES.CONNECTING, '연결 확인 중');
  try {
    const accounts = await bithumb.getAccounts();
    stateStore.setState(stateStore.STATES.CONNECTED, '빗썸 연동 완료');
    return { connected: true, accounts };
  } catch (e) {
    stateStore.setState(stateStore.STATES.ERROR, e.code || 'AUTH_ERROR');
    // 401/403/NotAllowIP/out_of_scope 오류 시 자동매매 시작을 차단합니다.
    return { connected: false, reason: e.code || 'UNKNOWN', message: bithumb.describeError(e.code) };
  }
}

module.exports = { checkConnection };
