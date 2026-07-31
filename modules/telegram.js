/**
 * telegram.js
 * -----------------------------------------------------------------------
 * 매수/매도/오류/복구/중단 상황을 텔레그램으로 알려주는 모듈입니다.
 * Bot Token 은 절대 프론트에 저장하지 않으며 .env 에서만 읽습니다.
 * 실패 시 최대 3회 재시도하고, 그래도 실패하면 로그만 남기고 자동매매는
 * 계속 진행합니다 (알림 오류 때문에 매매가 멈추지 않도록).
 */
const fetch = require('node-fetch');
const logger = require('./logger');
const secretsStore = require('./secretsStore');

const sentKeys = new Set(); // client_order_id/order_id 기준 중복 알림 방지

function isConfigured() {
  return !!(secretsStore.get('TELEGRAM_BOT_TOKEN') && secretsStore.get('TELEGRAM_CHAT_ID'));
}

async function sendRaw(text) {
  const token = secretsStore.get('TELEGRAM_BOT_TOKEN');
  const chatId = secretsStore.get('TELEGRAM_CHAT_ID');
  const url = `https://api.telegram.org/bot${token}/sendMessage`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' })
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`텔레그램 전송 실패: ${res.status} ${body}`);
  }
  return true;
}

/** 알림을 보냅니다. dedupeKey 가 있으면 같은 key로는 한 번만 보냅니다. */
async function notify(text, { dedupeKey = null, retries = 3 } = {}) {
  if (dedupeKey) {
    if (sentKeys.has(dedupeKey)) return { skipped: true };
    sentKeys.add(dedupeKey);
    if (sentKeys.size > 5000) sentKeys.clear();
  }
  if (!isConfigured()) {
    logger.log('warn', 'telegram', '텔레그램 미설정 - 알림을 건너뜁니다', { text });
    return { sent: false, reason: 'NOT_CONFIGURED' };
  }
  let lastErr = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      await sendRaw(text);
      return { sent: true };
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }
  logger.logError({
    feature: 'telegram', errorCode: 'TELEGRAM_FAIL', errorMessage: lastErr ? lastErr.message : '알 수 없음',
    retryable: false, autoRecoverable: false,
    userMessage: '텔레그램 알림 전송에 실패했습니다. 화면의 알림 오류 표시를 확인하세요.'
  });
  return { sent: false, reason: 'SEND_FAILED' };
}

function buildTradeMessage(t) {
  const modeTag = t.mode === 'LIVE' ? '[실거래]' : '[모의거래]';
  return `${modeTag} ${t.side === 'buy' ? '매수' : '매도'} ${t.auto ? '(자동)' : '(수동)'}
코인: ${t.market}
상태: ${t.status}
체결가: ${t.price ?? '-'}
체결수량: ${t.volume ?? '-'}
체결금액: ${t.total ?? '-'}
수수료: ${t.fee ?? '-'}
보유수량: ${t.holdingQty ?? '-'}
진입가: ${t.entryPrice ?? '-'}
손절가: ${t.stopLossPrice ?? '-'}
익절가: ${t.takeProfitPrice ?? '-'}
손익: ${t.pnl ?? '-'}
체결시간: ${t.filledAt ?? '-'}
client_order_id: ${t.clientOrderId ?? '-'}`;
}

async function notifyTrade(t) {
  return notify(buildTradeMessage(t), { dedupeKey: `trade:${t.clientOrderId || t.orderId}:${t.status}` });
}

async function sendTest() {
  return notify('[CoinShield 테스트 알림]\n텔레그램 모바일 알림이 정상적으로 연결되었습니다.\n이제 매수·매도 체결 및 오류 발생 시 모바일로 알림을 받을 수 있습니다.');
}

module.exports = { isConfigured, notify, notifyTrade, sendTest };
