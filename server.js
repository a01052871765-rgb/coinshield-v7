/**
 * server.js
 * -----------------------------------------------------------------------
 * CoinShield v7 Stable Pro 백엔드 진입점입니다.
 * - 빗썸 API Key/Secret은 여기(서버)에서만 다룹니다.
 * - 모바일 화면은 이 서버가 제공하는 API만 호출합니다.
 * - 자동매매 엔진은 서버에서만 실행되며, 모바일 화면이 꺼져도 계속 동작합니다.
 * - Live Trading 기본값은 항상 OFF 입니다.
 */
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const rateLimit = require('express-rate-limit');

const stateStore = require('./modules/stateStore');
const auth = require('./modules/auth');
const marketManager = require('./modules/marketManager');
const bithumb = require('./modules/bithumbClient');
const orderManager = require('./modules/orderManager');
const positionManager = require('./modules/positionManager');
const paperTrading = require('./modules/paperTrading');
const riskManager = require('./modules/riskManager');
const autoTrader = require('./modules/autoTrader');
const liveTradingGuard = require('./modules/liveTradingGuard');
const telegram = require('./modules/telegram');
const logger = require('./modules/logger');
const selfHealing = require('./modules/selfHealing');
const patchAdvisor = require('./modules/patchAdvisor');
const scheduler = require('./modules/scheduler');
const fileStore = require('./modules/fileStore');
const secretsStore = require('./modules/secretsStore');

const app = express();
const PORT = process.env.PORT || 3000;

// ---- 기본 보안/미들웨어 ----
app.use(express.json());
app.use(cors({ origin: process.env.ALLOWED_ORIGIN ? process.env.ALLOWED_ORIGIN.split(',') : '*' }));
app.use(rateLimit({ windowMs: 60 * 1000, max: 120, standardHeaders: true, legacyHeaders: false }));
app.use(express.static(path.join(__dirname, 'public')));

function requireAdminPin(req, res, next) {
  const pin = req.body.adminPin || req.query.adminPin;
  const adminPinValue = secretsStore.get('ADMIN_PIN');
  if (!adminPinValue || pin !== adminPinValue) {
    return res.status(403).json({ ok: false, reason: 'ADMIN_PIN이 필요합니다. 설정 탭에서 먼저 등록하세요.' });
  }
  next();
}

// ================= 설정(API 키/토큰) - 폰 하나로 쓸 때 .env 대신 화면에서 입력 =================
app.get('/api/config', (req, res) => {
  res.json(secretsStore.getMaskedStatus());
});
app.post('/api/config', (req, res) => {
  secretsStore.save(req.body || {});
  res.json({ ok: true, status: secretsStore.getMaskedStatus() });
});

// ================= 상태/연결 =================
app.get('/api/health', (req, res) => {
  res.json({ ok: true, state: stateStore.getState(), time: new Date().toISOString() });
});

app.get('/api/connect/check', async (req, res) => {
  const result = await auth.checkConnection();
  res.json(result);
});

// ================= 마켓 =================
app.get('/api/markets', (req, res) => {
  res.json({ markets: marketManager.getMarkets(), lastRefresh: marketManager.getLastRefresh() });
});

app.post('/api/markets/refresh', async (req, res) => {
  const markets = await marketManager.refreshMarkets();
  res.json({ ok: true, count: markets.length });
});

app.get('/api/tickers', async (req, res) => {
  try {
    const codes = (req.query.markets || '').split(',').filter(Boolean);
    if (codes.length === 0) return res.json({ tickers: [] });
    const tickers = await bithumb.getTicker(codes);
    res.json({ tickers });
  } catch (e) {
    res.status(500).json({ ok: false, reason: e.message });
  }
});

// ================= 잔고/주문 =================
app.get('/api/balance', async (req, res) => {
  const state = stateStore.getState();
  if (state.mode === 'PAPER') {
    return res.json({ mode: 'PAPER', ...paperTrading.getPaperBalance() });
  }
  try {
    const accounts = await bithumb.getAccounts();
    res.json({ mode: 'LIVE', accounts });
  } catch (e) {
    res.status(500).json({ ok: false, reason: e.message });
  }
});

app.get('/api/orders/chance', async (req, res) => {
  try {
    const chance = await bithumb.getOrderChance(req.query.market);
    res.json(chance);
  } catch (e) {
    res.status(500).json({ ok: false, reason: e.message });
  }
});

app.post('/api/order/buy', async (req, res) => {
  const state = stateStore.getState();
  const { market, price, krwAmount } = req.body;
  const result = await orderManager.placeOrder({
    side: 'buy', market, price: Number(price), priceTimestamp: Date.now(),
    krwAmount: Number(krwAmount), auto: false, mode: state.mode
  });
  res.json(result);
});

app.post('/api/order/sell', async (req, res) => {
  const state = stateStore.getState();
  const { market, price, qty } = req.body;
  const result = await orderManager.placeOrder({
    side: 'sell', market, price: Number(price), priceTimestamp: Date.now(),
    qty: Number(qty), auto: false, mode: state.mode
  });
  res.json(result);
});

app.get('/api/order/:id', async (req, res) => {
  try {
    const status = await bithumb.getOrder(req.params.id);
    res.json(status);
  } catch (e) {
    res.status(500).json({ ok: false, reason: e.message });
  }
});

app.get('/api/orders', async (req, res) => {
  try {
    const orders = await bithumb.getOrders(req.query);
    res.json(orders);
  } catch (e) {
    res.status(500).json({ ok: false, reason: e.message });
  }
});

app.post('/api/orders/cancel', async (req, res) => {
  try {
    const result = await bithumb.cancelOrder(req.body.uuid);
    res.json(result);
  } catch (e) {
    res.status(500).json({ ok: false, reason: e.message });
  }
});

app.get('/api/trades', (req, res) => {
  res.json(fileStore.readJson('trades.json', []).slice(-200).reverse());
});

app.get('/api/positions', (req, res) => {
  res.json(positionManager.getPositions());
});

// ================= 자동매매 제어 =================
app.post('/api/auto/start', (req, res) => {
  const state = stateStore.getState();
  const targetState = state.mode === 'LIVE' ? stateStore.STATES.LIVE_RUNNING : stateStore.STATES.PAPER_RUNNING;
  if (state.mode === 'LIVE' && !state.flags.liveTradingArmed) {
    return res.status(400).json({ ok: false, reason: 'Live Trading 2단계 확인을 먼저 완료하세요.' });
  }
  stateStore.setState(targetState, '자동매매 시작');
  stateStore.setFlag('autoTradingEnabled', true);
  autoTrader.start(15000);
  telegram.notify(`▶️ 자동매매 시작 (모드: ${state.mode})`);
  res.json({ ok: true, state: stateStore.getState() });
});

app.post('/api/auto/stop', (req, res) => {
  autoTrader.stop();
  stateStore.setFlag('autoTradingEnabled', false);
  stateStore.setState(stateStore.STATES.STOPPED, '사용자 중지');
  telegram.notify('⏹ 자동매매 중지');
  res.json({ ok: true, state: stateStore.getState() });
});

app.post('/api/auto/pause', (req, res) => {
  stateStore.setState(stateStore.STATES.PAUSED, '사용자 일시정지');
  res.json({ ok: true, state: stateStore.getState() });
});

app.get('/api/auto/status', (req, res) => {
  res.json({ state: stateStore.getState(), risk: riskManager.getDailyStats() });
});

// TTM Squeeze / Triple Screen / Kelly 비중 기반 실시간 신호 + S/A/F 등급 조회
app.get('/api/signals', (req, res) => {
  res.json(autoTrader.getSignals());
});

app.post('/api/killswitch', async (req, res) => {
  autoTrader.stop();
  await riskManager.triggerKillSwitch(req.body.reason || '사용자 Kill Switch');
  res.json({ ok: true, state: stateStore.getState() });
});

// ================= Live Trading 2단계 확인 =================
app.post('/api/live/step1', (req, res) => {
  res.json(liveTradingGuard.requestStep1());
});
app.post('/api/live/step2', async (req, res) => {
  const result = await liveTradingGuard.confirmStep2(req.body.token, req.body.adminPin);
  res.json(result);
});
app.post('/api/live/revert', (req, res) => {
  liveTradingGuard.revertToPaper();
  res.json({ ok: true });
});

// ================= 설정 =================
app.get('/api/settings', (req, res) => {
  res.json(fileStore.readJson('settings.json', {}));
});
app.post('/api/settings', (req, res) => {
  const current = fileStore.readJson('settings.json', {});
  const updated = { ...current, ...req.body };
  fileStore.writeJson('settings.json', updated);
  res.json({ ok: true, settings: updated });
});

// ================= 로그/오류 =================
app.get('/api/logs', (req, res) => res.json(logger.getLogs(300)));
app.get('/api/errors', (req, res) => res.json(logger.getErrors(300)));

// ================= Self-Healing =================
app.get('/api/self-healing/status', (req, res) => res.json(selfHealing.getStatus()));
app.post('/api/self-healing/run', async (req, res) => res.json(await selfHealing.runDiagnostics()));

// ================= 패치 리포트 =================
app.get('/api/patch-reports', (req, res) => res.json(patchAdvisor.getReports()));
app.post('/api/admin/approve-patch', requireAdminPin, (req, res) => {
  res.json(patchAdvisor.approvePatch(req.body.id, req.body.adminPin));
});

// ================= 텔레그램 =================
app.post('/api/telegram/test', async (req, res) => {
  res.json(await telegram.sendTest());
});

// ---- 시작 ----
app.listen(PORT, () => {
  logger.log('info', 'server', `CoinShield v7 서버 시작됨 (port ${PORT})`);
  stateStore.setMode(process.env.LIVE_TRADING === 'true' ? 'PAPER' : 'PAPER'); // 실거래는 반드시 2단계 확인 후에만 활성화
  scheduler.start();
});
