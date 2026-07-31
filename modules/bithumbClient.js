/**
 * bithumbClient.js
 * -----------------------------------------------------------------------
 * 빗썸 "최신" API(Bithumb API 2.1.0, Upbit 오픈API와 유사한 JWT 방식)를 호출하는
 * 클라이언트입니다. 구형 Api-Key/Api-Sign/Api-Nonce/HMAC-SHA512 방식은 사용하지
 * 않습니다.
 *
 * 인증 절차:
 * 1) access_key, secret_key 는 .env 에서만 읽습니다 (절대 프론트 노출 금지).
 * 2) 매 요청마다 nonce(uuid)와 timestamp 를 생성합니다.
 * 3) 요청 파라미터가 있으면 query_hash(SHA512)를 만듭니다.
 * 4) 위 값들로 JWT를 서명하여 Authorization: Bearer 헤더로 전송합니다.
 * 5) 응답의 401/403/NotAllowIP/out_of_scope 등을 분류해 상위 모듈에 알립니다.
 */

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const fetch = require('node-fetch');
const logger = require('./logger');
const secretsStore = require('./secretsStore');

const BASE_URL = 'https://api.bithumb.com';

function getKeys() {
  return {
    accessKey: secretsStore.get('BITHUMB_ACCESS_KEY'),
    secretKey: secretsStore.get('BITHUMB_SECRET_KEY')
  };
}

/** 인증키가 설정되어 있는지 확인합니다 (앱이 죽지 않고 안내만 하도록). */
function hasKeys() {
  const { accessKey, secretKey } = getKeys();
  return !!(accessKey && secretKey);
}

/** query 파라미터로 query_hash를 생성합니다. */
function buildQueryHash(params) {
  if (!params || Object.keys(params).length === 0) return null;
  const query = Object.keys(params)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`)
    .join('&');
  const hash = crypto.createHash('sha512').update(query, 'utf8').digest('hex');
  return { query, hash };
}

/** Private API 호출용 JWT Authorization 헤더를 생성합니다. */
function buildAuthHeader(params) {
  const { accessKey, secretKey } = getKeys();
  if (!accessKey || !secretKey) {
    const err = new Error('BITHUMB_ACCESS_KEY / BITHUMB_SECRET_KEY 가 설정되지 않았습니다.');
    err.code = 'NO_API_KEY';
    throw err;
  }
  const payload = {
    access_key: accessKey,
    nonce: uuidv4(),
    timestamp: Date.now()
  };
  const qh = buildQueryHash(params);
  if (qh) {
    payload.query_hash = qh.hash;
    payload.query_hash_alg = 'SHA512';
  }
  const token = jwt.sign(payload, secretKey);
  return `Bearer ${token}`;
}

/** 오류 코드를 분류합니다. (401/403/NotAllowIP/out_of_scope/기타) */
function classifyError(status, bodyText) {
  let code = 'UNKNOWN';
  if (status === 401) code = 'AUTH_FAILED';
  else if (status === 403) code = 'FORBIDDEN';
  else if (status === 429) code = 'RATE_LIMIT';
  else if (status >= 500) code = 'SERVER_ERROR';
  if (bodyText && /not.?allow.?ip/i.test(bodyText)) code = 'NOT_ALLOW_IP';
  if (bodyText && /out_of_scope/i.test(bodyText)) code = 'OUT_OF_SCOPE';
  if (bodyText && /invalid_parameter/i.test(bodyText)) code = 'INVALID_PARAMETER';
  if (bodyText && /invalid_price/i.test(bodyText)) code = 'INVALID_PRICE';
  if (bodyText && /insufficient/i.test(bodyText)) code = 'INSUFFICIENT_FUNDS';
  return code;
}

async function request(method, endpoint, { params = null, isPrivate = false, feature = 'bithumb' } = {}) {
  const start = Date.now();
  const url = new URL(BASE_URL + endpoint);
  const options = { method, headers: { 'Content-Type': 'application/json' } };

  try {
    if (isPrivate) {
      options.headers.Authorization = buildAuthHeader(params);
    }
    if (method === 'GET' && params) {
      Object.keys(params).forEach((k) => url.searchParams.append(k, params[k]));
    } else if (params) {
      options.body = JSON.stringify(params);
    }

    const res = await fetch(url.toString(), options);
    const text = await res.text();
    const latency = Date.now() - start;

    if (!res.ok) {
      const code = classifyError(res.status, text);
      logger.logError({
        feature,
        endpoint,
        httpStatus: res.status,
        errorCode: code,
        errorMessage: text,
        retryable: code === 'RATE_LIMIT' || code === 'SERVER_ERROR',
        latencyMs: latency,
        autoRecoverable: code === 'RATE_LIMIT',
        userMessage: describeError(code)
      });
      const err = new Error(`빗썸 API 오류 (${code})`);
      err.code = code;
      err.status = res.status;
      throw err;
    }

    try {
      return JSON.parse(text);
    } catch (e) {
      return text;
    }
  } catch (e) {
    if (!e.code) {
      logger.logError({
        feature,
        endpoint,
        errorCode: 'NETWORK_ERROR',
        errorMessage: e.message,
        retryable: true,
        autoRecoverable: true,
        latencyMs: Date.now() - start,
        userMessage: '네트워크 오류가 발생했습니다. 자동 재시도됩니다.'
      });
      e.code = 'NETWORK_ERROR';
    }
    throw e;
  }
}

function describeError(code) {
  const map = {
    AUTH_FAILED: '인증에 실패했습니다. API Key/Secret을 확인하고 관리자에게 문의하세요.',
    FORBIDDEN: '거래 권한이 없습니다. 빗썸 API 권한 설정을 확인하세요.',
    NOT_ALLOW_IP: '허용되지 않은 IP입니다. 서버 IP를 빗썸 허용 IP 목록에 등록하세요. (재시도하지 않습니다)',
    OUT_OF_SCOPE: 'API 권한 범위를 벗어났습니다. 빗썸 API 권한(조회/거래)을 확인하세요.',
    RATE_LIMIT: '요청이 많아 제한되었습니다. 잠시 후 자동으로 다시 시도합니다.',
    SERVER_ERROR: '빗썸 서버 오류입니다. 자동으로 재시도합니다.',
    INVALID_PARAMETER: '요청 파라미터가 올바르지 않습니다. 패치 리포트가 생성됩니다.',
    INVALID_PRICE: '호가 단위가 올바르지 않습니다. 패치 리포트가 생성됩니다.',
    INSUFFICIENT_FUNDS: '잔고가 부족합니다.',
    NETWORK_ERROR: '네트워크 연결에 문제가 있습니다.',
    UNKNOWN: '알 수 없는 오류가 발생했습니다.'
  };
  return map[code] || map.UNKNOWN;
}

// ---- Public endpoints (인증 불필요) ----
async function getMarketAll() {
  return request('GET', '/v1/market/all', { feature: 'marketManager' });
}
async function getTicker(markets) {
  return request('GET', '/v1/ticker', { params: { markets: markets.join(',') }, feature: 'ticker' });
}
async function getOrderbook(markets) {
  return request('GET', '/v1/orderbook', { params: { markets: markets.join(',') }, feature: 'orderbook' });
}
/**
 * 캔들(OHLC) 조회. Triple Screen(일봉→시간봉→분봉) 다중 시간틀 분석에 사용합니다.
 * unit: 'days' | 'weeks' | 'minutes'
 * minuteUnit: unit이 'minutes'일 때 분 단위 (1,3,5,15,30,60,240 등)
 */
async function getCandles(market, unit = 'days', count = 60, minuteUnit = 5) {
  const endpoint = unit === 'minutes' ? `/v1/candles/minutes/${minuteUnit}` : `/v1/candles/${unit}`;
  const data = await request('GET', endpoint, { params: { market, count }, feature: 'candles' });
  // 빗썸/업비트류 API는 최신순으로 내려오므로, 계산이 편하도록 과거→최신 순으로 뒤집어 반환합니다.
  return Array.isArray(data) ? data.slice().reverse() : [];
}

// ---- Private endpoints (인증 필요) ----
async function getAccounts() {
  return request('GET', '/v1/accounts', { isPrivate: true, feature: 'balance' });
}
async function getOrderChance(market) {
  return request('GET', '/v1/orders/chance', { params: { market }, isPrivate: true, feature: 'orderChance' });
}
async function placeOrder(orderPayload) {
  return request('POST', '/v1/orders', { params: orderPayload, isPrivate: true, feature: 'order' });
}
async function getOrder(uuid) {
  return request('GET', '/v1/order', { params: { uuid }, isPrivate: true, feature: 'orderStatus' });
}
async function getOrders(params) {
  return request('GET', '/v1/orders', { params, isPrivate: true, feature: 'orderList' });
}
async function cancelOrder(uuid) {
  return request('DELETE', '/v1/order', { params: { uuid }, isPrivate: true, feature: 'orderCancel' });
}

module.exports = {
  hasKeys, classifyError, describeError,
  getMarketAll, getTicker, getOrderbook, getCandles,
  getAccounts, getOrderChance, placeOrder, getOrder, getOrders, cancelOrder
};
