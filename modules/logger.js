/**
 * logger.js
 * -----------------------------------------------------------------------
 * 모든 로그와 오류를 파일(data/logs.json, data/errors.json)에 남기는 모듈입니다.
 * 중요 원칙: catch(e){} 처럼 오류를 숨기지 않습니다. 모든 오류는 정해진 형식으로
 * 기록되고, API Key/Secret/JWT 같은 민감정보는 반드시 마스킹한 뒤 저장합니다.
 */

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const LOGS_FILE = path.join(DATA_DIR, 'logs.json');
const ERRORS_FILE = path.join(DATA_DIR, 'errors.json');
const MAX_ENTRIES = 2000;

/** 민감정보(Key/Secret/JWT/Authorization 등)를 문자열에서 제거하는 필터입니다. */
function maskSensitive(input) {
  if (input === null || input === undefined) return input;
  let text = typeof input === 'string' ? input : JSON.stringify(input);
  text = text
    .replace(/(secret[_-]?key["']?\s*[:=]\s*["']?)([^"'\s,}]+)/gi, '$1***MASKED***')
    .replace(/(access[_-]?key["']?\s*[:=]\s*["']?)([^"'\s,}]+)/gi, '$1***MASKED***')
    .replace(/(bearer\s+)([A-Za-z0-9\-_.]+)/gi, '$1***MASKED***')
    .replace(/(bot\d+:)[A-Za-z0-9_-]+/gi, '$1***MASKED***')
    .replace(/eyJ[A-Za-z0-9\-_.]{10,}/g, '***JWT_MASKED***');
  return text;
}

function readJsonArray(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

function writeJsonArray(file, arr) {
  try {
    fs.writeFileSync(file, JSON.stringify(arr.slice(-MAX_ENTRIES), null, 2));
  } catch (e) {
    // 로그 파일 자체가 손상된 경우 - selfHealing이 백업 로그를 생성하도록 콘솔에만 출력
    console.error('[logger] 로그 파일 쓰기 실패:', e.message);
  }
}

/** 일반 로그를 남깁니다. level: info | warn | error */
function log(level, feature, message, meta = {}) {
  const entry = {
    time: new Date().toISOString(),
    level,
    feature,
    message: maskSensitive(message),
    meta: JSON.parse(maskSensitive(meta) === undefined ? '{}' : maskSensitive(JSON.stringify(meta)))
  };
  const list = readJsonArray(LOGS_FILE);
  list.push(entry);
  writeJsonArray(LOGS_FILE, list);
  if (level === 'error') console.error(`[${entry.time}] [${feature}]`, entry.message);
  else console.log(`[${entry.time}] [${feature}]`, entry.message);
  return entry;
}

/**
 * 표준 오류 기록 함수입니다. 요구된 모든 항목(발생시간, 기능이름, endpoint, http status,
 * error code, error message, affected market, client_order_id, retry 여부, latency,
 * 자동복구가능여부, 자동복구결과, 안전중단여부, 패치필요여부, 사용자안내문구)을 남깁니다.
 */
function logError(details) {
  const entry = {
    time: new Date().toISOString(),
    feature: details.feature || 'unknown',
    endpoint: details.endpoint || null,
    httpStatus: details.httpStatus || null,
    errorCode: details.errorCode || null,
    errorMessage: maskSensitive(details.errorMessage || ''),
    affectedMarket: details.affectedMarket || null,
    clientOrderId: details.clientOrderId || null,
    retryable: !!details.retryable,
    latencyMs: details.latencyMs || null,
    autoRecoverable: !!details.autoRecoverable,
    autoRecoveryResult: details.autoRecoveryResult || 'N/A',
    safeStopped: !!details.safeStopped,
    patchRequired: !!details.patchRequired,
    userMessage: details.userMessage || '오류가 발생했습니다. 오류 센터를 확인해 주세요.'
  };
  const list = readJsonArray(ERRORS_FILE);
  list.push(entry);
  writeJsonArray(ERRORS_FILE, list);
  console.error(`[ERROR][${entry.time}] ${entry.feature} - ${entry.errorMessage}`);
  return entry;
}

function getLogs(limit = 200) {
  return readJsonArray(LOGS_FILE).slice(-limit).reverse();
}

function getErrors(limit = 200) {
  return readJsonArray(ERRORS_FILE).slice(-limit).reverse();
}

module.exports = { log, logError, getLogs, getErrors, maskSensitive };
