/**
 * app.js
 * -----------------------------------------------------------------------
 * 모바일 화면 로직입니다. 이 파일은 "표시와 조작"만 담당하며, 빗썸 API를
 * 직접 호출하지 않습니다. 항상 이 서버의 /api/* 엔드포인트만 호출합니다.
 */
let allMarkets = [];
let selectedMarkets = new Set();
let liveStep1Token = null;
// 폰 하나로 앱을 감싸는 버전(nodejs-mobile)에서는 index.html에서
// window.COINSHIELD_API_BASE = 'http://localhost:포트' 를 지정해 앱 내부에서
// 실행 중인 서버를 가리키게 합니다. 일반 웹/서버 배포에서는 빈 값(상대경로)을 씁니다.
const API_BASE = (typeof window !== 'undefined' && window.COINSHIELD_API_BASE) || '';

function showTab(name) {
  document.querySelectorAll('.tabpage').forEach((el) => el.classList.remove('active'));
  const target = document.getElementById(`tab-${name}`);
  if (target) target.classList.add('active');
  document.querySelectorAll('.navbtn').forEach((b) => b.classList.remove('active'));
  const navBtn = document.querySelector(`.navbtn[data-tab="${name}"]`);
  if (navBtn) navBtn.classList.add('active');
  document.getElementById('moreMenu').style.display = 'none';
  refreshTabData(name);
}

function toggleMore() {
  const box = document.getElementById('moreMenu');
  box.style.display = box.style.display === 'none' ? 'block' : 'none';
}

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => { el.style.display = 'none'; }, 2600);
}

async function api(path, opts = {}) {
  try {
    const res = await fetch(API_BASE + path, {
      method: opts.method || 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    return await res.json();
  } catch (e) {
    toast('서버 통신 오류: ' + e.message);
    return { ok: false, reason: e.message };
  }
}

function fmtKrw(n) {
  if (n === undefined || n === null || isNaN(n)) return '-';
  return Math.round(n).toLocaleString('ko-KR') + '원';
}

// ---------------- 대시보드 ----------------
async function loadDashboard() {
  const health = await api('/api/health');
  const state = health.state || {};
  document.getElementById('dashState').textContent = state.current || '-';
  document.getElementById('dashMode').textContent = state.mode || '-';
  document.getElementById('dashMode').className = 'badge ' + (state.mode === 'LIVE' ? 'bad' : 'ok');
  document.getElementById('modePill').textContent = state.mode || 'PAPER';
  document.getElementById('modePill').className = 'mode-pill ' + (state.mode === 'LIVE' ? 'live' : 'paper');

  const balance = await api('/api/balance');
  if (balance.mode === 'PAPER') {
    document.getElementById('dashKrw').textContent = fmtKrw(balance.krw);
    document.getElementById('dashEquity').textContent = fmtKrw(balance.krw); // 코인평가액은 tickers 조회 후 합산 가능(단순화)
  } else if (balance.accounts) {
    const krw = balance.accounts.find((a) => a.currency === 'KRW');
    document.getElementById('dashKrw').textContent = fmtKrw(krw ? krw.balance : 0);
  }

  const positions = await api('/api/positions');
  document.getElementById('dashPositionCount').textContent = positions.length ?? '-';

  const settings = await api('/api/settings');
  document.getElementById('dashSelectedCount').textContent = (settings.selectedMarkets || []).length || settings.topVolumeCount || '-';

  const healing = await api('/api/self-healing/status');
  document.getElementById('dashHealing').textContent = healing.safeStops && healing.safeStops.length ? '점검 필요' : '정상';
  document.getElementById('dashHealing').className = 'badge ' + (healing.safeStops && healing.safeStops.length ? 'bad' : 'ok');
  document.getElementById('dashLastPrice').textContent = healing.at ? new Date(healing.at).toLocaleTimeString('ko-KR') : '-';
  document.getElementById('dashPatch').textContent = state.current === 'PATCH_REQUIRED' ? '필요' : '없음';
  document.getElementById('dashPatch').className = 'badge ' + (state.current === 'PATCH_REQUIRED' ? 'warn' : 'ok');

  const trades = await api('/api/trades');
  document.getElementById('dashTradeCount').textContent = trades.filter((t) => t.time && t.time.slice(0, 10) === new Date().toISOString().slice(0, 10)).length;
  document.getElementById('dashRecentTrades').innerHTML = trades.slice(0, 5).map(tradeRow).join('') || '<div class="small">체결 내역이 없습니다.</div>';

  const errors = await api('/api/errors');
  document.getElementById('dashRecentErrors').innerHTML = errors.slice(0, 5).map(errorRow).join('') || '<div class="small">오류가 없습니다.</div>';
}

function tradeRow(t) {
  return `<div class="coin-item">
    <div><div class="name">${t.market} · ${t.side === 'buy' ? '매수' : '매도'}</div><div class="sub">${t.time ? new Date(t.time).toLocaleString('ko-KR') : ''}</div></div>
    <div class="chg ${t.side === 'buy' ? 'neg' : 'pos'}">${fmtKrw(t.total)}</div>
  </div>`;
}
function errorRow(e) {
  return `<div class="coin-item">
    <div><div class="name">${e.feature || '-'} ${e.errorCode ? '(' + e.errorCode + ')' : ''}</div><div class="sub">${e.userMessage || e.errorMessage || ''}</div></div>
    <div class="sub">${e.time ? new Date(e.time).toLocaleTimeString('ko-KR') : ''}</div>
  </div>`;
}

// ---------------- API 키/알림 설정 (폰 내부 저장) ----------------
async function saveConfig() {
  const body = {
    BITHUMB_ACCESS_KEY: document.getElementById('cfgAccessKey').value,
    BITHUMB_SECRET_KEY: document.getElementById('cfgSecretKey').value,
    TELEGRAM_BOT_TOKEN: document.getElementById('cfgTelegramToken').value,
    TELEGRAM_CHAT_ID: document.getElementById('cfgTelegramChatId').value,
    ADMIN_PIN: document.getElementById('cfgAdminPin').value
  };
  const result = await api('/api/config', { method: 'POST', body });
  ['cfgAccessKey','cfgSecretKey','cfgTelegramToken','cfgTelegramChatId','cfgAdminPin'].forEach((id) => { document.getElementById(id).value = ''; });
  loadConfigStatus();
  toast('저장되었습니다.');
}
async function loadConfigStatus() {
  const status = await api('/api/config');
  const label = (k, name) => status[k] ? `${name} 등록됨 ✅` : `${name} 미등록`;
  document.getElementById('cfgStatus').textContent =
    [label('BITHUMB_ACCESS_KEY','빗썸 Access'), label('BITHUMB_SECRET_KEY','빗썸 Secret'),
     label('TELEGRAM_BOT_TOKEN','텔레그램 Token'), label('TELEGRAM_CHAT_ID','텔레그램 ChatID'),
     label('ADMIN_PIN','관리자 PIN')].join(' · ');
}

// ---------------- API 연결 ----------------
async function checkConnection() {
  const result = await api('/api/connect/check');
  document.getElementById('connAuth').textContent = result.connected ? '연동 완료' : (result.message || '실패');
  document.getElementById('connAuth').className = 'badge ' + (result.connected ? 'ok' : 'bad');
  document.getElementById('connIp').textContent = result.reason === 'NOT_ALLOW_IP' ? '허용 IP 아님' : (result.connected ? '정상' : '확인 필요');
  document.getElementById('connIp').className = 'badge ' + (result.reason === 'NOT_ALLOW_IP' ? 'bad' : 'ok');

  const health = await api('/api/self-healing/status');
  document.getElementById('connHealing').textContent = health.at ? '정상' : '대기 중';
  document.getElementById('connHealing').className = 'badge ' + (health.at ? 'ok' : 'warn');

  document.getElementById('connTelegram').textContent = '설정 화면에서 테스트하세요';
  toast(result.connected ? '빗썸 연동 완료 - 자동매매 준비 완료 (현재 모드: Paper Trading)' : (result.message || '연결 확인 실패'));
}

// ---------------- 수동매매 ----------------
async function manualOrder(side) {
  const market = document.getElementById('manualMarket').value.trim();
  const price = Number(document.getElementById('manualPrice').value);
  const amount = Number(document.getElementById('manualAmount').value);
  if (!market || !price || !amount) { toast('코인/가격/금액(수량)을 모두 입력하세요.'); return; }
  const body = side === 'buy' ? { market, price, krwAmount: amount } : { market, price, qty: amount };
  const result = await api(`/api/order/${side}`, { method: 'POST', body });
  toast(result.ok ? '주문 처리 완료' : ('주문 실패: ' + result.reason));
}

// ---------------- 자동매매 ----------------
async function autoControl(action) {
  const result = await api(`/api/auto/${action}`, { method: 'POST' });
  toast(result.ok ? `자동매매 ${action} 처리됨` : (result.reason || '처리 실패'));
  loadDashboard();
}

async function killSwitch() {
  if (!confirm('정말로 Kill Switch를 실행하시겠습니까? 자동매매가 즉시 중단됩니다.')) return;
  const result = await api('/api/killswitch', { method: 'POST', body: { reason: '사용자 수동 실행' } });
  toast(result.ok ? 'Kill Switch 실행됨' : '실행 실패');
}

async function startLiveStep1() {
  const result = await api('/api/live/step1', { method: 'POST' });
  liveStep1Token = result.token;
  alert(result.warning);
  document.getElementById('liveStep2Box').style.display = 'block';
}
async function confirmLiveStep2() {
  const pin = document.getElementById('adminPinLive').value;
  const result = await api('/api/live/step2', { method: 'POST', body: { token: liveStep1Token, adminPin: pin } });
  if (result.ok) {
    toast('Live Trading 활성화됨. 체크리스트: ' + result.checklist.join(' / '));
  } else {
    toast(result.reason);
  }
}

function gradeBadge(grade) {
  if (!grade) return '';
  return `<span class="grade-badge grade-${grade}">${grade}</span>`;
}

async function loadSignals() {
  const signals = await api('/api/signals');
  window.__lastSignals = signals; // 전체 코인 선택 탭에서도 등급 표시에 재사용
  const entries = Object.values(signals).sort((a, b) => b.score - a.score);
  document.getElementById('signalList').innerHTML = entries.map((s) => `
    <div class="signal-row">
      <div>
        <div style="display:flex;align-items:center;gap:6px">${gradeBadge(s.grade)}<span class="name">${s.market}</span>
          ${s.fire ? '<span class="fire-tag">FIRE</span>' : '<span class="wait-tag">WAIT</span>'}</div>
        <div class="signal-meta">
          <span>TTM ${s.ttmScore}/5</span>
          <span>Kelly 비중 ${(s.kellyFraction * 100).toFixed(1)}%</span>
          <span>일봉추세 ${s.tripleScreen?.dailyTrend || '-'}</span>
        </div>
      </div>
      <div class="chg ${s.score >= 70 ? 'pos' : 'neg'}">${s.score}점</div>
    </div>`).join('') || '<div class="small">아직 계산된 신호가 없습니다. 자동매매를 시작하면 코인별로 점수가 계산됩니다.</div>';
}

async function loadPositions() {
  const positions = await api('/api/positions');
  document.getElementById('positionList').innerHTML = positions.map((p) => `
    <div class="coin-item">
      <div><div class="name">${p.market}</div><div class="sub">진입가 ${fmtKrw(p.entryPrice)} · 수량 ${p.qty}</div></div>
      <div class="sub">손절 ${fmtKrw(p.stopLossPrice)} / 익절 ${fmtKrw(p.takeProfitPrice)}</div>
    </div>`).join('') || '<div class="small">보유 포지션이 없습니다.</div>';
}

// ---------------- 전체 코인 선택 ----------------
async function loadMarkets() {
  const result = await api('/api/markets');
  allMarkets = result.markets || [];
  const settings = await api('/api/settings');
  selectedMarkets = new Set(settings.selectedMarkets || []);
  renderCoinList();
}

function renderCoinList() {
  const q = (document.getElementById('coinSearch')?.value || '').toUpperCase();
  const filtered = allMarkets.filter((m) => m.market.toUpperCase().includes(q) || (m.koreanName || '').includes(q));
  const signals = window.__lastSignals || {};
  document.getElementById('coinList').innerHTML = filtered.map((m) => `
    <div class="coin-item">
      <div>
        <div class="name">${gradeBadge(signals[m.market]?.grade)} ${m.koreanName || m.market} ${m.isCaution ? '<span class="badge warn">유의</span>' : ''}</div>
        <div class="sub">${m.market} · 거래대금 ${fmtKrw(m.tradeValue24h)}</div>
      </div>
      <div style="text-align:right">
        <div class="chg ${m.changeRate >= 0 ? 'pos' : 'neg'}">${(m.changeRate * 100).toFixed(2)}%</div>
        <input type="checkbox" ${selectedMarkets.has(m.market) ? 'checked' : ''} onchange="toggleCoin('${m.market}', this.checked)">
      </div>
    </div>`).join('') || '<div class="small">마켓 데이터를 불러오는 중이거나 결과가 없습니다.</div>';

  document.getElementById('coinSummary').textContent =
    `전체 ${allMarkets.length}개 · 선택 ${selectedMarkets.size}개 · 유의종목 ${allMarkets.filter(m=>m.isCaution).length}개 제외 권장`;
}

function toggleCoin(market, checked) {
  if (checked) selectedMarkets.add(market); else selectedMarkets.delete(market);
  persistSelectedMarkets();
}
function selectTop(n) {
  const sorted = allMarkets.filter((m) => !m.isCaution && !m.isLowLiquidity).sort((a, b) => b.tradeValue24h - a.tradeValue24h).slice(0, n);
  selectedMarkets = new Set(sorted.map((m) => m.market));
  persistSelectedMarkets(); renderCoinList();
  toast(`거래대금 상위 ${n}개가 선택되었습니다.`);
}
function selectAll() {
  if (!confirm('전체 코인 자동매매는 급등락, 저유동성, 스프레드 확대 위험이 크므로 반드시 Paper Trading과 소액 테스트 후 사용하세요. 계속하시겠습니까?')) return;
  selectedMarkets = new Set(allMarkets.map((m) => m.market));
  persistSelectedMarkets(); renderCoinList();
}
function deselectAll() { selectedMarkets = new Set(); persistSelectedMarkets(); renderCoinList(); }

async function persistSelectedMarkets() {
  await api('/api/settings', { method: 'POST', body: { selectedMarkets: Array.from(selectedMarkets) } });
}

// ---------------- 체결 내역 ----------------
async function loadTrades() {
  const trades = await api('/api/trades');
  document.getElementById('tradesList').innerHTML = trades.map(tradeRow).join('') || '<div class="small">체결 내역이 없습니다.</div>';
}

// ---------------- 분석 ----------------
async function loadAnalysis() {
  const trades = await api('/api/trades');
  const sells = trades.filter((t) => t.side === 'sell');
  const wins = sells.filter((t) => (t.total || 0) > 0);
  document.getElementById('anaTotal').textContent = trades.length;
  document.getElementById('anaWinRate').textContent = sells.length ? Math.round((wins.length / sells.length) * 100) + '%' : '-';
  document.getElementById('anaAvgWin').textContent = '-';
  document.getElementById('anaAvgLoss').textContent = '-';

  const byCoin = {};
  trades.forEach((t) => { byCoin[t.market] = (byCoin[t.market] || 0) + (t.side === 'sell' ? t.total : -t.total); });
  document.getElementById('anaByCoin').innerHTML = Object.keys(byCoin).map((m) => `
    <div class="row"><span class="k">${m}</span><span class="${byCoin[m] >= 0 ? 'chg pos' : 'chg neg'}">${fmtKrw(byCoin[m])}</span></div>
  `).join('') || '<div class="small">데이터가 없습니다.</div>';
}

// ---------------- 알림 설정 ----------------
async function sendTestTelegram() {
  const result = await api('/api/telegram/test', { method: 'POST' });
  toast(result.sent ? '테스트 알림이 전송되었습니다.' : '전송 실패 - 텔레그램 설정을 확인하세요.');
  document.getElementById('notifyTelegramStatus').textContent = result.sent ? '연결됨' : '미설정/실패';
  document.getElementById('notifyTelegramStatus').className = 'badge ' + (result.sent ? 'ok' : 'bad');
}
async function saveNotifySettings() {
  await api('/api/settings', { method: 'POST', body: {
    notifications: {
      buy: document.getElementById('notifyBuy').checked,
      sell: document.getElementById('notifySell').checked,
      stopTakeProfit: document.getElementById('notifyStopTp').checked,
      orderFail: document.getElementById('notifyFail').checked,
      error: document.getElementById('notifyError').checked,
      recovery: document.getElementById('notifyRecovery').checked
    }
  }});
}
async function saveSettingsPartial(obj) { await api('/api/settings', { method: 'POST', body: obj }); }

// ---------------- 로그 ----------------
async function loadLogs() {
  const logs = await api('/api/logs');
  document.getElementById('logsList').innerHTML = logs.map((l) => `
    <div class="coin-item"><div><div class="name">[${l.level}] ${l.feature}</div><div class="sub">${l.message}</div></div>
    <div class="sub">${new Date(l.time).toLocaleTimeString('ko-KR')}</div></div>`).join('') || '<div class="small">로그가 없습니다.</div>';
}

// ---------------- 오류/복구 센터 ----------------
async function runSelfHealing() {
  const result = await api('/api/self-healing/run', { method: 'POST' });
  document.getElementById('healingResult').textContent =
    `점검 완료 (${new Date(result.at).toLocaleTimeString('ko-KR')}) - 복구: ${result.recovered.join(', ') || '없음'} / 안전중단: ${result.safeStops.join(', ') || '없음'}`;
}
async function loadErrorsCenter() {
  const errors = await api('/api/errors');
  document.getElementById('errorList').innerHTML = errors.map(errorRow).join('') || '<div class="small">오류가 없습니다.</div>';
  const patches = await api('/api/patch-reports');
  document.getElementById('patchList').innerHTML = patches.map((p) => `
    <div class="coin-item"><div><div class="name">${p.id}</div><div class="sub">${p.errorMessage}</div></div>
    <div class="badge ${p.adminApproved ? 'ok' : 'warn'}">${p.status}</div></div>`).join('') || '<div class="small">패치 리포트가 없습니다.</div>';
}

function refreshTabData(name) {
  if (name === 'dashboard') loadDashboard();
  if (name === 'connect') { checkConnection(); loadConfigStatus(); }
  if (name === 'auto') { loadPositions(); loadSignals(); }
  if (name === 'coins') { loadMarkets(); loadSignals(); }
  if (name === 'trades') loadTrades();
  if (name === 'analysis') loadAnalysis();
  if (name === 'logs') loadLogs();
  if (name === 'errors') loadErrorsCenter();
}

// 초기 로드 및 30초마다 대시보드 자동 갱신 (모바일 화면이 꺼져도 서버는 계속 동작합니다)
loadDashboard();
setInterval(() => { if (document.getElementById('tab-dashboard').classList.contains('active')) loadDashboard(); }, 15000);

// PWA: 홈 화면에 앱처럼 설치할 수 있도록 서비스워커를 등록합니다.
// (시세/잔고 등 실시간 데이터는 service-worker.js에서 캐시하지 않도록 처리되어 있습니다)
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/service-worker.js').catch((e) => console.warn('SW 등록 실패:', e));
  });
}
