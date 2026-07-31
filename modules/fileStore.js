/**
 * fileStore.js
 * -----------------------------------------------------------------------
 * data/*.json 파일을 안전하게 읽고 쓰기 위한 공용 헬퍼입니다. (스펙에 명시된 모듈은
 * 아니지만, 여러 모듈이 공통으로 사용하는 저수준 파일 입출력을 한 곳에 모아
 * 중복 코드를 줄이고 손상 시 백업 로직을 일관되게 적용하기 위해 추가했습니다.)
 */
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');

function filePath(name) {
  return path.join(DATA_DIR, name);
}

/** JSON 파일을 읽습니다. 손상되었으면 fallback 값을 반환하고 백업을 시도합니다. */
function readJson(name, fallback) {
  const p = filePath(name);
  try {
    if (!fs.existsSync(p)) return fallback;
    const raw = fs.readFileSync(p, 'utf8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch (e) {
    // 파일이 손상된 경우: 손상된 파일을 백업 폴더로 옮기고 기본값을 반환합니다.
    try {
      if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
      const backupName = `${name}.corrupted.${Date.now()}.bak`;
      fs.copyFileSync(p, path.join(BACKUP_DIR, backupName));
    } catch (_) { /* 백업조차 실패하면 그냥 기본값으로 진행 */ }
    return fallback;
  }
}

/** JSON 파일에 씁니다. 쓰기 전에 이전 버전을 backups 폴더에 남깁니다. */
function writeJson(name, data) {
  const p = filePath(name);
  try {
    if (fs.existsSync(p)) {
      if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
      fs.copyFileSync(p, path.join(BACKUP_DIR, `${name}.prev.bak`));
    }
    fs.writeFileSync(p, JSON.stringify(data, null, 2));
    return true;
  } catch (e) {
    console.error(`[fileStore] ${name} 쓰기 실패:`, e.message);
    return false;
  }
}

module.exports = { readJson, writeJson, filePath, DATA_DIR, BACKUP_DIR };
