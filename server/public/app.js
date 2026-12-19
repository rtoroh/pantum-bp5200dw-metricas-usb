const wsStatusEl = document.getElementById('wsStatus');
const scanAllBtn = document.getElementById('scanAllBtn');

const kpiRegistered = document.getElementById('kpiRegistered');
const kpiOnline = document.getElementById('kpiOnline');
const kpiPages = document.getElementById('kpiPages');
const kpiLowToner = document.getElementById('kpiLowToner');

const tabRegistered = document.getElementById('tabRegistered');
const tabPending = document.getElementById('tabPending');
const tabMaintenance = document.getElementById('tabMaintenance');
const badgeRegistered = document.getElementById('badgeRegistered');
const badgePending = document.getElementById('badgePending');
const badgeMaintenance = document.getElementById('badgeMaintenance');

const viewRegistered = document.getElementById('viewRegistered');
const viewPending = document.getElementById('viewPending');
const viewMaintenance = document.getElementById('viewMaintenance');
const maintenanceTableBody = document.getElementById('maintenanceTableBody');

const infoBtn = document.getElementById('infoBtn');
const infoModal = document.getElementById('infoModal');
const closeInfoBtn = document.getElementById('closeInfoBtn');

const arenaGrid = document.getElementById('arenaGrid');
const novalitoGrid = document.getElementById('novalitoGrid');
const arenaCount = document.getElementById('arenaCount');
const novalitoCount = document.getElementById('novalitoCount');

const pendingTableBody = document.getElementById('pendingTableBody');
const pendingSearch = document.getElementById('pendingSearch');
const filterPills = document.querySelectorAll('.filter-pill');

const unmatchedBlock = document.getElementById('unmatchedBlock');
const unmatchedCount = document.getElementById('unmatchedCount');
const unmatchedList = document.getElementById('unmatchedList');

let printersState = [];
let catalogState = [];
let operationStartIso = '2026-12-17T08:00:00-05:00';
let activeTab = 'registered';
let pendingFilter = 'INSTALLED';
let pendingQuery = '';
let ws = null;
let reconnectTimer = null;

function mapPrinterStatus(code) {
  switch (Number(code)) {
    case 1: return 'Reposo (Sleep)';
    case 3: return 'Lista (Ready)';
    case 4: return 'Ocupada (Busy)';
    case 7: return 'Procesando (Doing)';
    default: return `Código ${code}`;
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

function levelClass(pct) {
  const n = Number(pct);
  if (n <= 20) return 'low';
  if (n <= 45) return 'warn';
  return 'ok';
}

function formatDate(iso) {
  if (!iso) return 'Nunca';
  try {
    return new Date(iso).toLocaleString('es-ES', {
      dateStyle: 'short',
      timeStyle: 'medium',
    });
  } catch {
    return iso;
  }
}

function formatConsultorio(raw) {
  const val = String(raw || '').trim();
  if (!val) return 'Sin asignar';
  if (/^\d+[A-Za-z]?$/.test(val)) return `Consultorio ${val}`;
  return val;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function triggerScan(agentId) {
  try {
    await fetch(`/api/scan/${encodeURIComponent(agentId)}`, { method: 'POST' });
  } catch (err) {
    console.error('Error solicitando scan:', err);
  }
}

async function triggerScanAll() {
  try {
    await fetch('/api/scan-all', { method: 'POST' });
  } catch (err) {
    console.error('Error solicitando scan-all:', err);
  }
}

async function deletePrinter(agentId) {
  try {
    await fetch(`/api/printers/${encodeURIComponent(agentId)}`, { method: 'DELETE' });
  } catch (err) {
    console.error('Error eliminando equipo:', err);
  }
}

function renderPrinterCard(p) {
  const dyn = p.metrics?.dynamic;
  const sta = p.metrics?.static;
  const pages = calcTotalPages(sta);
  const toner = dyn ? Number(dyn.k_toner_remain) : null;
  const drum = dyn ? Number(dyn.durm_remain) : null;

  const title = formatConsultorio(p.catalog?.consultorio || p.user || p.hostname);
  const serial = p.serial || p.catalog?.serial || '—';
  const port = p.device || 'USB001';
  const pcName = p.hostname || p.agentId;

  let bodyHtml = '';
  if (p.lastError) {
    bodyHtml += `<div class="error-box"><strong>Error:</strong> ${escapeHtml(p.lastError)}</div>`;
  }

  if (dyn && sta) {
    bodyHtml += `
      <div class="bars">
        <div class="bar-row">
          <div class="bar-label">
            <span>Tóner restante</span>
            <span>${toner}%</span>
          </div>
          <div class="bar-track">
            <div class="bar-fill ${levelClass(toner)}" style="width:${Math.max(0, Math.min(100, toner))}%"></div>
          </div>
        </div>
        <div class="bar-row">
          <div class="bar-label">
            <span>Tambor restante</span>
            <span>${drum}%</span>
          </div>
          <div class="bar-track">
            <div class="bar-fill ${levelClass(drum)}" style="width:${Math.max(0, Math.min(100, drum))}%"></div>
          </div>
        </div>
      </div>

      <div class="stats-grid">
        <div class="stat-box">
          <span class="stat-label">Estado impresora</span>
          <span class="stat-value">${escapeHtml(mapPrinterStatus(dyn.printer_status))}</span>
        </div>
        <div class="stat-box">
          <span class="stat-label">Páginas impresas</span>
          <span class="stat-value">${pages.toLocaleString('es-ES')}</span>
        </div>
        <div class="stat-box">
          <span class="stat-label">Atascos de papel</span>
          <span class="stat-value">${Number(sta.jam_count || 0)}</span>
        </div>
        <div class="stat-box">
          <span class="stat-label">Firmware</span>
          <span class="stat-value">${escapeHtml(sta.firmware_version || '—')}</span>
        </div>
      </div>

      <details class="more-details">
        <summary>Ver detalle técnico</summary>
        <div class="detail-list">
          <div class="detail-item"><span>A4 / Letter</span><strong>${Number(sta.A4_letter_count || 0)}</strong></div>
          <div class="detail-item"><span>Legal / Folio</span><strong>${Number(sta.legal_filio_count || 0)}</strong></div>
          <div class="detail-item"><span>A5</span><strong>${Number(sta.A5_count || 0)}</strong></div>
          <div class="detail-item"><span>B5 / Executive</span><strong>${Number(sta.B5_exe_count || 0)}</strong></div>
          <div class="detail-item"><span>B6 / Envelope</span><strong>${Number(sta.B6_env_count || 0)}</strong></div>
          <div class="detail-item"><span>Otros</span><strong>${Number(sta.other_count || 0)}</strong></div>
          <div class="detail-item"><span>Fabricación</span><strong>${escapeHtml(sta.product_date || '—')}</strong></div>
          <div class="detail-item"><span>Cartucho nom.</span><strong>${Number(sta.Cartridge_TotilCount || 0)}</strong></div>
          <div class="detail-item"><span>Tambor nom.</span><strong>${Number(sta.DrumTotle_Count || 0)}</strong></div>
          <div class="detail-item"><span>Trabajo activo</span><strong>${escapeHtml(dyn.job_owner || 'Ninguno')}</strong></div>
          <div class="detail-item"><span>Bandejas</span><strong>${Number(sta.PaperBox_Num || 0)}</strong></div>
          <div class="detail-item"><span>Usuario PC</span><strong>${escapeHtml(p.user || '—')}</strong></div>
        </div>
      </details>
    `;
  }

  return `
    <article class="printer-card ${p.online ? '' : 'offline'}">
      <div class="card-header">
        <div>
          <h3 class="pc-title">${escapeHtml(title)}</h3>
          <div class="pc-meta">
            Serial: <code>${escapeHtml(serial)}</code> · Puerto: <code>${escapeHtml(port)}</code> · Equipo: <code>${escapeHtml(pcName)}</code>
          </div>
        </div>
        <div class="card-actions">
          <span class="badge ${p.online ? 'badge-online' : 'badge-offline'}">
            ${p.online ? '● Online' : '○ Offline'}
          </span>
          <button
            class="btn btn-primary"
            data-scan="${escapeHtml(p.agentId)}"
            ${!p.online || p.scanning ? 'disabled' : ''}
          >
            ${p.scanning ? '<span class="spin">↻</span> Escaneando...' : 'Scan'}
          </button>
        </div>
      </div>

      ${bodyHtml}

      <div class="card-footer">
        <span>Último scan: ${escapeHtml(formatDate(p.lastScanAt))}</span>
        ${!p.online ? `<button class="btn btn-danger-ghost" data-delete="${escapeHtml(p.agentId)}">Eliminar</button>` : ''}
      </div>
    </article>
  `;
}

function bindCardActions(container) {
  container.querySelectorAll('[data-scan]').forEach((btn) => {
    btn.addEventListener('click', () => triggerScan(btn.getAttribute('data-scan')));
  });
  container.querySelectorAll('[data-delete]').forEach((btn) => {
    btn.addEventListener('click', () => deletePrinter(btn.getAttribute('data-delete')));
  });
}

function render() {
  const registeredPrinters = printersState.filter((p) => p.catalog && p.catalog.ips);
  const unmatchedPrinters = printersState.filter((p) => !p.catalog || !p.catalog.ips);

  const arenaPrinters = registeredPrinters.filter((p) => p.catalog.ips === 'ARENA');
  const novalitoPrinters = registeredPrinters.filter((p) => p.catalog.ips === 'NOVALITO');

  const registeredSerials = new Set(
    registeredPrinters.map((p) => String(p.serial || '').toUpperCase())
  );

  const totalArenaCatalog = catalogState.filter((c) => c.ips === 'ARENA').length;
  const totalNovalitoCatalog = catalogState.filter((c) => c.ips === 'NOVALITO').length;
  const totalInstalledCatalog = totalArenaCatalog + totalNovalitoCatalog;

  const pendingInstalled = catalogState.filter(
    (c) => c.installed && !registeredSerials.has(c.serial.toUpperCase())
  );

  const onlineRegistered = registeredPrinters.filter((p) => p.online).length;
  const onlineAny = printersState.filter((p) => p.online).length;

  let totalPages = 0;
  let lowTonerCount = 0;
  for (const p of registeredPrinters) {
    if (p.metrics?.static) totalPages += calcTotalPages(p.metrics.static);
    if (p.metrics?.dynamic && Number(p.metrics.dynamic.k_toner_remain) <= 20) lowTonerCount++;
  }

  kpiRegistered.textContent = `${registeredPrinters.length} / ${totalInstalledCatalog || 56}`;
  kpiOnline.textContent = onlineRegistered;
  kpiPages.textContent = totalPages.toLocaleString('es-ES');
  kpiLowToner.textContent = lowTonerCount;
  scanAllBtn.disabled = onlineAny === 0;

  badgeRegistered.textContent = registeredPrinters.length;
  badgePending.textContent = pendingInstalled.length;
  badgeMaintenance.textContent = registeredPrinters.length;

  arenaCount.textContent = `${arenaPrinters.length} / ${totalArenaCatalog || 46} registradas`;
  novalitoCount.textContent = `${novalitoPrinters.length} / ${totalNovalitoCatalog || 10} registradas`;

  // Render ARENA
  if (arenaPrinters.length === 0) {
    arenaGrid.innerHTML = `<div class="empty-sede">No hay impresoras asociadas al programa todavía en sede ARENA.</div>`;
  } else {
    arenaGrid.innerHTML = arenaPrinters.map(renderPrinterCard).join('');
    bindCardActions(arenaGrid);
  }

  // Render Novalito
  if (novalitoPrinters.length === 0) {
    novalitoGrid.innerHTML = `<div class="empty-sede">No hay impresoras asociadas al programa todavía en sede Novalito.</div>`;
  } else {
    novalitoGrid.innerHTML = novalitoPrinters.map(renderPrinterCard).join('');
    bindCardActions(novalitoGrid);
  }

  // Render tabla de equipos por asociar
  const q = pendingQuery.trim().toLowerCase();
  const rows = catalogState.filter((c) => {
    const isLinked = registeredSerials.has(c.serial.toUpperCase());
    if (pendingFilter === 'INSTALLED' && (!c.installed || isLinked)) return false;
    if (pendingFilter === 'ARENA' && (c.ips !== 'ARENA' || isLinked)) return false;
    if (pendingFilter === 'NOVALITO' && (c.ips !== 'NOVALITO' || isLinked)) return false;
    if (pendingFilter === 'UNINSTALLED' && c.installed) return false;
    if (q) {
      const hay = `${c.serial} ${c.consultorio} ${c.ips}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (rows.length === 0) {
    pendingTableBody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:24px;">No hay equipos en esta categoría.</td></tr>`;
  } else {
    pendingTableBody.innerHTML = rows.map((c) => `
      <tr>
        <td>${c.numero}</td>
        <td><code>${escapeHtml(c.serial)}</code></td>
        <td><strong>${escapeHtml(formatConsultorio(c.consultorio))}</strong></td>
        <td>${c.ips ? `<span class="badge badge-ips">${escapeHtml(c.ips)}</span>` : '<span class="badge badge-offline">Sin sede</span>'}</td>
        <td>${c.installed ? '<span class="badge badge-pending">Pendiente de asociar</span>' : '<span class="badge badge-offline">Sin instalar</span>'}</td>
      </tr>
    `).join('');
  }

  // Render equipos sin serial reconocido (ej. JOHN-PC) dentro del submenú para poder limpiarlos
  if (unmatchedPrinters.length > 0) {
    unmatchedBlock.classList.remove('hidden');
    unmatchedCount.textContent = unmatchedPrinters.length;
    unmatchedList.innerHTML = unmatchedPrinters.map((p) => `
      <div class="unmatched-row">
        <div>
          <strong>${escapeHtml(p.hostname || p.agentId)}</strong>
          <span style="color:var(--text-muted);margin-left:8px;">
            Puerto: ${escapeHtml(p.device || '—')} · Usuario: ${escapeHtml(p.user || '—')}
            ${p.lastError ? ' · Error: ' + escapeHtml(p.lastError) : ''}
          </span>
        </div>
        <div>
          ${!p.online ? `<button class="btn btn-danger-ghost" data-delete="${escapeHtml(p.agentId)}">Eliminar</button>` : '<span class="badge badge-online">Online</span>'}
        </div>
      </div>
    `).join('');
    bindCardActions(unmatchedList);
  } else {
    unmatchedBlock.classList.add('hidden');
  }

  // Render tabla de predicción de mantenimiento
  renderMaintenance(registeredPrinters);
}

function formatShortDate(dateObj) {
  return dateObj.toLocaleDateString('es-ES', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function renderMaintenance(registeredPrinters) {
  const startMs = new Date(operationStartIso).getTime();
  const nowMs = Date.now();
  const elapsedDays = Math.max((nowMs - startMs) / (1000 * 60 * 60 * 24), 0.25);

  const items = registeredPrinters.map((p) => {
    const sta = p.metrics?.static;
    const dyn = p.metrics?.dynamic;
    const pages = calcTotalPages(sta);
    const tonerPct = dyn ? Number(dyn.k_toner_remain ?? 100) : 100;
    const drumPct = dyn ? Number(dyn.durm_remain ?? 100) : 100;
    const cartNom = Number(sta?.Cartridge_TotilCount || 3000);
    const drumNom = Number(sta?.DrumTotle_Count || 30000);

    const pagesPerDay = pages / elapsedDays;
    const tonerRemPages = Math.min(Math.round(cartNom * (tonerPct / 100)), Math.max(0, cartNom - pages));
    const drumRemPages = Math.min(Math.round(drumNom * (drumPct / 100)), Math.max(0, drumNom - pages));

    const tonerDaysLeft = pagesPerDay > 0 ? Math.ceil(tonerRemPages / pagesPerDay) : null;
    const drumDaysLeft = pagesPerDay > 0 ? Math.ceil(drumRemPages / pagesPerDay) : null;

    return {
      p,
      pages,
      pagesPerDay,
      tonerPct,
      drumPct,
      tonerDaysLeft,
      drumDaysLeft,
      tonerDate: tonerDaysLeft !== null ? new Date(nowMs + tonerDaysLeft * 86400000) : null,
      drumDate: drumDaysLeft !== null ? new Date(nowMs + drumDaysLeft * 86400000) : null,
    };
  }).sort((a, b) => {
    const da = a.tonerDaysLeft === null ? 999999 : a.tonerDaysLeft;
    const db = b.tonerDaysLeft === null ? 999999 : b.tonerDaysLeft;
    return da - db;
  });

  if (items.length === 0) {
    maintenanceTableBody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:var(--text-muted);padding:24px;">No hay impresoras registradas con lecturas todavía.</td></tr>`;
    return;
  }

  maintenanceTableBody.innerHTML = items.map((it) => {
    const title = formatConsultorio(it.p.catalog?.consultorio || it.p.hostname);
    const ips = it.p.catalog?.ips || '—';
    const serial = it.p.serial || '—';

    const tonerPred = it.tonerDate
      ? `<span class="maint-date">${escapeHtml(formatShortDate(it.tonerDate))}</span><span class="maint-sub">en ~${it.tonerDaysLeft.toLocaleString('es-ES')} días</span>`
      : `<span class="maint-sub">Sin consumo aún</span>`;

    const drumPred = it.drumDate
      ? `<span class="maint-date">${escapeHtml(formatShortDate(it.drumDate))}</span><span class="maint-sub">en ~${it.drumDaysLeft.toLocaleString('es-ES')} días</span>`
      : `<span class="maint-sub">Sin consumo aún</span>`;

    return `
      <tr>
        <td>
          <strong>${escapeHtml(title)}</strong>
          <span class="maint-sub">${escapeHtml(ips)} · <code>${escapeHtml(serial)}</code></span>
        </td>
        <td><strong>${it.pages.toLocaleString('es-ES')}</strong></td>
        <td>${it.pagesPerDay.toFixed(1)} págs/día</td>
        <td><span class="badge ${it.tonerPct <= 20 ? 'badge-pending' : 'badge-online'}">${it.tonerPct}%</span></td>
        <td>${tonerPred}</td>
        <td><span class="badge ${it.drumPct <= 20 ? 'badge-pending' : 'badge-online'}">${it.drumPct}%</span></td>
        <td>${drumPred}</td>
        <td>${Number(it.p.historyCount || 0)}</td>
      </tr>
    `;
  }).join('');
}

function setTab(tab) {
  activeTab = tab;
  tabRegistered.classList.toggle('active', tab === 'registered');
  tabPending.classList.toggle('active', tab === 'pending');
  tabMaintenance.classList.toggle('active', tab === 'maintenance');
  viewRegistered.classList.toggle('hidden', tab !== 'registered');
  viewPending.classList.toggle('hidden', tab !== 'pending');
  viewMaintenance.classList.toggle('hidden', tab !== 'maintenance');
}

tabRegistered.addEventListener('click', () => setTab('registered'));
tabPending.addEventListener('click', () => setTab('pending'));
tabMaintenance.addEventListener('click', () => setTab('maintenance'));

infoBtn.addEventListener('click', () => infoModal.classList.remove('hidden'));
closeInfoBtn.addEventListener('click', () => infoModal.classList.add('hidden'));
infoModal.addEventListener('click', (e) => {
  if (e.target === infoModal) infoModal.classList.add('hidden');
});

filterPills.forEach((pill) => {
  pill.addEventListener('click', () => {
    filterPills.forEach((p) => p.classList.remove('active'));
    pill.classList.add('active');
    pendingFilter = pill.getAttribute('data-filter');
    render();
  });
});

pendingSearch.addEventListener('input', (e) => {
  pendingQuery = e.target.value;
  render();
});

function connectWS() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/ws/ui`);

  ws.addEventListener('open', () => {
    wsStatusEl.textContent = 'Conectado en vivo';
    wsStatusEl.className = 'conn-pill conn-online';
  });

  ws.addEventListener('message', (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === 'state') {
        if (Array.isArray(msg.printers)) printersState = msg.printers;
        if (Array.isArray(msg.catalog)) catalogState = msg.catalog;
        if (msg.operationStart) operationStartIso = msg.operationStart;
        render();
      }
    } catch {}
  });

  ws.addEventListener('close', () => {
    wsStatusEl.textContent = 'Reconectando...';
    wsStatusEl.className = 'conn-pill conn-offline';
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connectWS, 2500);
  });
}

scanAllBtn.addEventListener('click', triggerScanAll);
connectWS();
