const http = require('http');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { WebSocket, WebSocketServer } = require('ws');

const PORT = parseInt(process.env.PORT || '3000', 10);
const AGENT_TOKEN = process.env.AGENT_TOKEN || '';
const UPSTREAM_URL = (process.env.UPSTREAM_URL || 'https://umkt75n6060z2tku210s9r4q.sirdseaflower.com').replace(/\/+$/, '');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'printers.json');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
const CATALOG_FILE = path.join(__dirname, 'catalog', 'printers_catalog.json');
const OPERATION_START_ISO = process.env.OPERATION_START_ISO || '2026-12-17T08:00:00-05:00';

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

let catalog = [];
const catalogBySerial = new Map();

function loadCatalog() {
  try {
    if (fs.existsSync(CATALOG_FILE)) {
      const raw = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
      if (Array.isArray(raw)) {
        catalog = raw;
        catalogBySerial.clear();
        for (const item of catalog) {
          if (item.serial) {
            catalogBySerial.set(String(item.serial).trim().toUpperCase(), item);
          }
        }
        console.log(`[catalog] Cargadas ${catalog.length} impresoras del inventario.`);
      }
    }
  } catch (err) {
    console.error('[catalog] Error cargando catálogo:', err.message);
  }
}

loadCatalog();

// Persistent store of known PCs/printers
// Map: agentId -> { agentId, hostname, device, online, connectedAt, lastSeen, lastScanAt, scanning, lastError, metrics }
const printers = new Map();
const upstreamPrinters = new Map(); // espejo en vivo desde main (UPSTREAM_URL)
const agentSockets = new Map(); // agentId -> WebSocket
const scanTimers = new Map(); // agentId -> Timeout
const uiSockets = new Set();
const SCAN_TIMEOUT_MS = parseInt(process.env.SCAN_TIMEOUT_MS || '20000', 10);

// Base de datos de historial de consumo por serial
// Map: serial -> Array<{ timestamp, totalPages, tonerPct, drumPct, cartridgeNominal, drumNominal, agentId }>
const consumptionHistory = new Map();

function loadHistory() {
  try {
    if (fs.existsSync(HISTORY_FILE)) {
      const raw = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
      if (raw && typeof raw === 'object') {
        for (const [serial, entries] of Object.entries(raw)) {
          if (Array.isArray(entries)) consumptionHistory.set(serial, entries);
        }
      }
    }
  } catch (err) {
    console.error('[history] Error cargando historial:', err.message);
  }
}

function saveHistory() {
  try {
    const obj = {};
    for (const [serial, entries] of consumptionHistory.entries()) {
      obj[serial] = entries;
    }
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(obj, null, 2), 'utf8');
  } catch (err) {
    console.error('[history] Error guardando historial:', err.message);
  }
}

function calcTotalPages(sta) {
  if (!sta) return 0;
  return (
    Number(sta.A4_letter_count || 0) +
    Number(sta.legal_filio_count || 0) +
    Number(sta.A5_count || 0) +
    Number(sta.B5_exe_count || 0) +
    Number(sta.B6_env_count || 0) +
    Number(sta.other_count || 0)
  );
}

function recordConsumptionSnapshot(p) {
  const sta = p?.metrics?.static;
  const dyn = p?.metrics?.dynamic;
  const serial = String(sta?.serial_number || '').trim().toUpperCase();
  if (!serial || !sta || !dyn) return;

  const ts = p.lastScanAt || new Date().toISOString();
  const totalPages = calcTotalPages(sta);
  const tonerPct = Number(dyn.k_toner_remain ?? 100);
  const drumPct = Number(dyn.durm_remain ?? 100);
  const cartridgeNominal = Number(sta.Cartridge_TotilCount || 3000);
  const drumNominal = Number(sta.DrumTotle_Count || 30000);

  let list = consumptionHistory.get(serial);
  if (!list) {
    list = [];
    consumptionHistory.set(serial, list);
  }

  const last = list[list.length - 1];
  if (last && last.timestamp === ts) return;
  if (last && last.totalPages === totalPages && last.tonerPct === tonerPct && last.drumPct === drumPct) {
    return;
  }

  list.push({
    timestamp: ts,
    totalPages,
    tonerPct,
    drumPct,
    cartridgeNominal,
    drumNominal,
    agentId: p.agentId || '',
  });

  // Mantener hasta 500 lecturas por impresora
  if (list.length > 500) list.splice(0, list.length - 500);
  saveHistory();
}

loadHistory();

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      if (Array.isArray(raw)) {
        for (const item of raw) {
          printers.set(item.agentId, {
            ...item,
            online: false,
            scanning: false,
          });
        }
      }
    }
  } catch (err) {
    console.error('[state] Error cargando estado previo:', err.message);
  }
}

function saveState() {
  try {
    const list = Array.from(printers.values()).map((p) => ({
      ...p,
      online: false,
      scanning: false,
    }));
    fs.writeFileSync(STATE_FILE, JSON.stringify(list, null, 2), 'utf8');
  } catch (err) {
    console.error('[state] Error guardando estado:', err.message);
  }
}

loadState();

function enrichPrinter(p) {
  const serial = String(p?.metrics?.static?.serial_number || '').trim().toUpperCase();
  const cat = serial ? (catalogBySerial.get(serial) || null) : null;
  const historyList = serial ? (consumptionHistory.get(serial) || []) : [];
  return {
    ...p,
    serial: serial || null,
    catalog: cat,
    historyCount: historyList.length,
  };
}

function getPrintersList() {
  const merged = new Map();
  for (const [id, p] of upstreamPrinters.entries()) {
    merged.set(id, p);
  }
  for (const [id, p] of printers.entries()) {
    merged.set(id, p);
  }
  return Array.from(merged.values())
    .map(enrichPrinter)
    .sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      const ca = a.catalog?.consultorio || a.hostname || a.agentId;
      const cb = b.catalog?.consultorio || b.hostname || b.agentId;
      return String(ca).localeCompare(String(cb), 'es', { numeric: true });
    });
}

function getStatePayload() {
  return {
    type: 'state',
    printers: getPrintersList(),
    catalog,
    operationStart: OPERATION_START_ISO,
  };
}

function broadcastUI(payload) {
  const msg = JSON.stringify(payload);
  for (const ws of uiSockets) {
    if (ws.readyState === 1) {
      ws.send(msg);
    }
  }
}

function clearScanTimer(agentId) {
  const t = scanTimers.get(agentId);
  if (t) {
    clearTimeout(t);
    scanTimers.delete(agentId);
  }
}

function sendScanToAgent(agentId) {
  const ws = agentSockets.get(agentId);
  const record = printers.get(agentId);
  if (!ws || ws.readyState !== 1 || !record) {
    return { ok: false, error: 'Agente desconectado' };
  }

  clearScanTimer(agentId);
  record.scanning = true;
  record.lastError = null;
  broadcastUI(getStatePayload());

  const requestId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  ws.send(JSON.stringify({
    type: 'scan',
    requestId,
    requestedAt: new Date().toISOString(),
  }));

  const timer = setTimeout(() => {
    scanTimers.delete(agentId);
    const rec = printers.get(agentId);
    if (rec && rec.scanning) {
      rec.scanning = false;
      rec.lastError = `Tiempo de espera agotado (${Math.round(SCAN_TIMEOUT_MS / 1000)}s) sin respuesta del agente`;
      broadcastUI(getStatePayload());
      console.log(`[scan] ${agentId}: TIMEOUT`);
    }
  }, SCAN_TIMEOUT_MS);
  scanTimers.set(agentId, timer);

  return { ok: true };
}

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    uptime: process.uptime(),
    onlineAgents: agentSockets.size,
    totalKnown: printers.size,
  });
});

app.get('/api/printers', (_req, res) => {
  res.json({ printers: getPrintersList(), catalog });
});

app.get('/api/catalog', (_req, res) => {
  res.json({ catalog });
});

app.get('/api/history', (_req, res) => {
  const obj = {};
  for (const [serial, entries] of consumptionHistory.entries()) {
    obj[serial] = entries;
  }
  res.json({ operationStart: OPERATION_START_ISO, history: obj });
});

app.post('/api/scan/:agentId', async (req, res) => {
  const { agentId } = req.params;
  if (agentSockets.has(agentId)) {
    const result = sendScanToAgent(agentId);
    if (!result.ok) return res.status(409).json(result);
    return res.json({ ok: true, agentId });
  }
  if (UPSTREAM_URL && upstreamPrinters.has(agentId)) {
    try {
      const r = await fetch(`${UPSTREAM_URL}/api/scan/${encodeURIComponent(agentId)}`, { method: 'POST' });
      const data = await r.json().catch(() => ({ ok: r.ok }));
      return res.status(r.status).json(data);
    } catch (err) {
      return res.status(502).json({ ok: false, error: `Error puente upstream: ${err.message}` });
    }
  }
  return res.status(409).json({ ok: false, error: 'Agente desconectado' });
});

app.post('/api/scan-all', async (_req, res) => {
  const triggered = [];
  for (const [agentId] of agentSockets.entries()) {
    const r = sendScanToAgent(agentId);
    if (r.ok) triggered.push(agentId);
  }
  if (UPSTREAM_URL) {
    try {
      const r = await fetch(`${UPSTREAM_URL}/api/scan-all`, { method: 'POST' });
      const data = await r.json().catch(() => ({}));
      if (Array.isArray(data.triggered)) {
        for (const id of data.triggered) {
          if (!triggered.includes(id)) triggered.push(id);
        }
      }
    } catch (err) {
      console.error('[bridge] Error reenviando scan-all:', err.message);
    }
  }
  res.json({ ok: true, count: triggered.length, triggered });
});

app.delete('/api/printers/:agentId', async (req, res) => {
  const { agentId } = req.params;
  if (agentSockets.has(agentId)) {
    return res.status(409).json({ ok: false, error: 'No se puede eliminar un agente conectado' });
  }
  if (printers.has(agentId)) {
    printers.delete(agentId);
    saveState();
    broadcastUI(getStatePayload());
    return res.json({ ok: true });
  }
  if (UPSTREAM_URL && upstreamPrinters.has(agentId)) {
    try {
      const r = await fetch(`${UPSTREAM_URL}/api/printers/${encodeURIComponent(agentId)}`, { method: 'DELETE' });
      const data = await r.json().catch(() => ({ ok: r.ok }));
      return res.status(r.status).json(data);
    } catch (err) {
      return res.status(502).json({ ok: false, error: `Error puente upstream: ${err.message}` });
    }
  }
  res.json({ ok: true });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  const pathname = url.pathname;

  if (pathname === '/ws/agent') {
    if (AGENT_TOKEN) {
      const token = url.searchParams.get('token') || request.headers['x-agent-token'];
      if (token !== AGENT_TOKEN) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      handleAgentConnection(ws);
    });
  } else if (pathname === '/ws/ui') {
    wss.handleUpgrade(request, socket, head, (ws) => {
      handleUIConnection(ws);
    });
  } else {
    socket.destroy();
  }
});

function handleUIConnection(ws) {
  uiSockets.add(ws);
  ws.send(JSON.stringify(getStatePayload()));

  ws.on('close', () => {
    uiSockets.delete(ws);
  });
}

function handleAgentConnection(ws) {
  let currentAgentId = null;
  ws.isAlive = true;

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', (data) => {
    ws.isAlive = true;
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }

    const now = new Date().toISOString();

    if (msg.type === 'register') {
      const agentId = String(msg.agentId || msg.hostname || 'unknown').trim();
      currentAgentId = agentId;

      // Close previous socket for same agentId if any
      const prev = agentSockets.get(agentId);
      if (prev && prev !== ws) {
        try { prev.terminate(); } catch {}
      }
      agentSockets.set(agentId, ws);

      const existing = printers.get(agentId) || {};
      printers.set(agentId, {
        ...existing,
        agentId,
        hostname: msg.hostname || agentId,
        device: msg.device || existing.device || 'USB001',
        user: msg.user || existing.user || '',
        online: true,
        scanning: false,
        connectedAt: now,
        lastSeen: now,
        lastError: null,
      });

      saveState();
      broadcastUI(getStatePayload());
      ws.send(JSON.stringify({ type: 'registered', agentId, serverTime: now }));
      console.log(`[agent] Conectado: ${agentId} (${msg.device || 'USB001'})`);
      return;
    }

    if (!currentAgentId) return;
    const record = printers.get(currentAgentId);
    if (!record) return;
    record.lastSeen = now;

    if (msg.type === 'heartbeat') {
      return;
    }

    if (msg.type === 'scan_result') {
      clearScanTimer(currentAgentId);
      record.scanning = false;
      record.lastScanAt = now;
      if (msg.device) {
        record.device = msg.device;
      }
      if (msg.ok) {
        record.metrics = msg.metrics;
        record.lastError = null;
        recordConsumptionSnapshot(record);
      } else {
        record.lastError = msg.error || 'Error desconocido al consultar la impresora';
      }
      saveState();
      broadcastUI(getStatePayload());
      console.log(`[scan] ${currentAgentId}: ${msg.ok ? 'OK' : 'ERROR - ' + record.lastError}`);
    }
  });

  ws.on('close', () => {
    if (currentAgentId && agentSockets.get(currentAgentId) === ws) {
      clearScanTimer(currentAgentId);
      agentSockets.delete(currentAgentId);
      const record = printers.get(currentAgentId);
      if (record) {
        record.online = false;
        record.scanning = false;
        record.lastSeen = new Date().toISOString();
      }
      broadcastUI(getStatePayload());
      console.log(`[agent] Desconectado: ${currentAgentId}`);
    }
  });
}

// Keepalive check every 60s (agents send JSON heartbeat every 25s)
const heartbeatInterval = setInterval(() => {
  for (const [agentId, ws] of agentSockets.entries()) {
    if (ws.isAlive === false) {
      ws.terminate();
      agentSockets.delete(agentId);
      continue;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch {}
  }
}, 60000);

wss.on('close', () => clearInterval(heartbeatInterval));

function startUpstreamBridge() {
  if (!UPSTREAM_URL) return;
  const wsUrl = UPSTREAM_URL.replace(/^http/i, 'ws') + '/ws/ui';
  console.log(`[bridge] Conectando espejo en vivo con ${wsUrl}`);

  const connect = () => {
    const uws = new WebSocket(wsUrl);

    uws.on('open', () => {
      console.log('[bridge] Puente conectado a main.');
    });

    uws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'state' && Array.isArray(msg.printers)) {
          upstreamPrinters.clear();
          for (const p of msg.printers) {
            if (p && p.agentId) {
              upstreamPrinters.set(p.agentId, p);
              recordConsumptionSnapshot(p);
            }
          }
          broadcastUI(getStatePayload());
        }
      } catch {}
    });

    uws.on('close', () => {
      console.log('[bridge] Puente desconectado, reintentando en 5s...');
      setTimeout(connect, 5000);
    });

    uws.on('error', (err) => {
      console.error('[bridge] Error:', err.message);
    });
  };

  connect();
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Pantum Metrics Server escuchando en http://0.0.0.0:${PORT}`);
  startUpstreamBridge();
});
