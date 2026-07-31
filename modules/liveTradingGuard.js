/**
 * liveTradingGuard.js
 * -----------------------------------------------------------------------
 * Live Trading(실거래) 전환을 지키는 문지기 모듈입니다. 반드시 2단계 확인을
 * 거쳐야 하며, 기본값은 항상 OFF 입니다. 출금 API는 여기에도, 그 어디에도
 * 구현하지 않습니다.
 */
const bithumb = require('./bithumbClient');
const stateStore = require('./stateStore');
const logger = require('./logger');
const telegram = require('./telegram');
const secretsStore = require('./secretsStore');

const pendingConfirmations = new Map(); // step1 confirmation token 저장

/** 1단계: 경고 문구 확인 요청 → confirmation token 발급 */
function requestStep1() {
  const token = `LIVE-CONFIRM-${Date.now()}`;
  pendingConfirmations.set(token, { step: 1, expires: Date.now() + 5 * 60 * 1000 });
  return {
    token,
    warning: '실거래 모드에서는 실제 빗썸 계정의 자산으로 매수·매도 주문이 실행됩니다. 자동매매는 손실이 발생할 수 있으며 수익을 보장하지 않습니다. 반드시 소액으로만 테스트하세요.'
  };
}

/** 2단계: PIN 확인 + API 권한/허용 IP 점검 후 최종 활성화 */
async function confirmStep2(token, adminPin) {
  const pending = pendingConfirmations.get(token);
  if (!pending || pending.expires < Date.now()) {
    return { ok: false, reason: '확인 토큰이 유효하지 않거나 만료되었습니다. 처음부터 다시 진행하세요.' };
  }
  const adminPinValue = secretsStore.get('ADMIN_PIN');
  if (!adminPinValue || adminPin !== adminPinValue) {
    return { ok: false, reason: 'ADMIN_PIN이 일치하지 않습니다. 설정 화면에서 먼저 PIN을 등록하세요.' };
  }
  // API 권한 확인 (계정 조회가 성공해야 함)
  try {
    await bithumb.getAccounts();
  } catch (e) {
    return { ok: false, reason: `빗썸 API 인증에 실패하여 Live Trading을 켤 수 없습니다: ${e.message}` };
  }

  pendingConfirmations.delete(token);
  stateStore.setMode('LIVE');
  stateStore.setFlag('liveTradingArmed', true);
  logger.log('warn', 'liveTradingGuard', 'Live Trading이 2단계 확인을 거쳐 활성화되었습니다.');
  await telegram.notify('⚠️ Live Trading(실거래) 모드가 활성화되었습니다. 실제 자산으로 주문이 실행됩니다.');
  return {
    ok: true,
    checklist: [
      '소액으로 먼저 테스트했는지 확인하세요.',
      '빗썸에서 서버 IP를 허용 IP로 등록했는지 확인하세요.',
      'API 권한이 조회/거래로만 설정되어 있고 출금 권한이 없는지 확인하세요.',
      '텔레그램 알림이 정상 작동하는지 확인하세요.'
    ]
  };
}

/** Paper Trading으로 되돌립니다 (언제든 가능). */
function revertToPaper() {
  stateStore.setMode('PAPER');
  stateStore.setFlag('liveTradingArmed', false);
  logger.log('info', 'liveTradingGuard', 'Paper Trading 모드로 전환되었습니다.');
}

module.exports = { requestStep1, confirmStep2, revertToPaper };
