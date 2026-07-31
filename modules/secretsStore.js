/**
 * secretsStore.js
 * -----------------------------------------------------------------------
 * 폰 하나만으로 앱을 사용할 때는 .env 파일을 직접 편집할 방법이 없기 때문에,
 * 앱 화면(설정 탭)에서 입력한 API 키/토큰을 data/secrets.json 에 저장하고 여기서
 * 관리합니다. .env 값이 있으면 그것을 기본값으로 쓰고, 화면에서 입력한 값이 있으면
 * 그 값을 우선 사용합니다. 이 파일 내용은 절대 프론트로 그대로 내려주지 않고
 * (조회 API는 마스킹된 값만 반환) 로그에도 남기지 않습니다.
 */
const fileStore = require('./fileStore');
const logger = require('./logger');

const FIELDS = [
  'BITHUMB_ACCESS_KEY', 'BITHUMB_SECRET_KEY',
  'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'ADMIN_PIN'
];

function loadSecrets() {
  return fileStore.readJson('secrets.json', {});
}

/** 실제 사용할 값을 반환합니다 (화면 입력값 우선, 없으면 .env). */
function get(key) {
  const secrets = loadSecrets();
  if (secrets[key]) return secrets[key];
  return process.env[key] || '';
}

/** 화면(설정 탭)에서 입력한 값을 저장합니다. */
function save(values) {
  const secrets = loadSecrets();
  FIELDS.forEach((f) => {
    if (values[f] !== undefined && values[f] !== null && values[f] !== '') {
      secrets[f] = String(values[f]);
    }
  });
  fileStore.writeJson('secrets.json', secrets);
  logger.log('info', 'secretsStore', 'API 키/토큰 설정이 저장되었습니다. (값은 로그에 남기지 않습니다)');
  return true;
}

/** 화면에 보여줄 마스킹된 상태만 반환합니다 (실제 값은 절대 내려주지 않음). */
function getMaskedStatus() {
  const status = {};
  FIELDS.forEach((f) => { status[f] = !!get(f); });
  return status;
}

module.exports = { get, save, getMaskedStatus, FIELDS };
