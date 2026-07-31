/**
 * stateStore.js
 * -----------------------------------------------------------------------
 * CoinShield의 "지금 시스템이 어떤 상태인가"를 한 곳에서만 관리하는 모듈입니다.
 * 다른 모듈들은 절대 자기 마음대로 상태를 만들지 않고, 이 파일의 함수를 통해서만
 * 상태를 읽고 바꿉니다. (초보자용 설명: 신호등을 하나만 두고 모두가 그 신호등만
 * 보고 움직이게 하는 것과 같습니다.)
 */

// 시스템이 가질 수 있는 모든 상태값 목록입니다.
const STATES = {
  DISCONNECTED: 'DISCONNECTED',     // 빗썸 미연동
  CONNECTING: 'CONNECTING',         // 빗썸 연결 확인 중
  CONNECTED: 'CONNECTED',           // 빗썸 연동 완료
  READY: 'READY',                   // 자동매매 준비 완료
  PAPER_RUNNING: 'PAPER_RUNNING',   // 모의 자동매매 실행 중
  LIVE_RUNNING: 'LIVE_RUNNING',     // 실거래 자동매매 실행 중
  PAUSED: 'PAUSED',                 // 일시정지
  RECOVERING: 'RECOVERING',         // 자동 복구 중
  SAFE_STOPPED: 'SAFE_STOPPED',     // 안전 중단
  PATCH_REQUIRED: 'PATCH_REQUIRED', // 코드 수정 필요
  ERROR: 'ERROR',                   // 오류 발생
  STOPPED: 'STOPPED'                // 자동매매 중지
};

// 실제 현재 상태를 담아두는 메모리 객체입니다. (서버가 켜져 있는 동안 유지됩니다)
const state = {
  current: STATES.DISCONNECTED,
  mode: 'PAPER',            // PAPER | LIVE
  history: [],              // 상태가 바뀐 기록 (최근 200개만 보관)
  lastUpdated: new Date().toISOString(),
  flags: {
    liveTradingArmed: false,   // Live 2단계 확인이 끝났는지 여부
    autoTradingEnabled: false,
    killSwitchActive: false
  }
};

/** 현재 상태값을 반환합니다. */
function getState() {
  return { ...state, flags: { ...state.flags } };
}

/** 상태를 안전하게 전환합니다. 반드시 이 함수를 통해서만 상태를 바꿔야 합니다. */
function setState(newState, reason = '') {
  if (!STATES[newState]) {
    throw new Error(`알 수 없는 상태값입니다: ${newState}`);
  }
  const prev = state.current;
  state.current = newState;
  state.lastUpdated = new Date().toISOString();
  state.history.push({ from: prev, to: newState, reason, at: state.lastUpdated });
  if (state.history.length > 200) state.history.shift();
  return getState();
}

function setMode(mode) {
  state.mode = mode === 'LIVE' ? 'LIVE' : 'PAPER';
  return getState();
}

function setFlag(key, value) {
  if (!(key in state.flags)) return getState();
  state.flags[key] = value;
  return getState();
}

module.exports = { STATES, getState, setState, setMode, setFlag };
