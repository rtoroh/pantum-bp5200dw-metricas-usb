const wsStatusEl = document.getElementById('wsStatus');
const scanAllBtn = document.getElementById('scanAllBtn');

const kpiRegistered = document.getElementById('kpiRegistered');
const kpiOnline = document.getElementById('kpiOnline');
const kpiPages = document.getElementById('kpiPages');
const kpiLowToner = document.getElementById('kpiLowToner');

const tabRegistered = document.getElementById('tabRegistered');
const tabPending = document.getElementById('tabPending');
const badgeRegistered = document.getElementById('badgeRegistered');
const badgePending = document.getElementById('badgePending');

const viewRegistered = document.getElementById('viewRegistered');
const viewPending = document.getElementById('viewPending');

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
}

function setTab(tab) {
  activeTab = tab;
  const isReg = tab === 'registered';
  tabRegistered.classList.toggle('active', isReg);
  tabPending.classList.toggle('active', !isReg);
  viewRegistered.classList.toggle('hidden', !isReg);
  viewPending.classList.toggle('hidden', isReg);
}

tabRegistered.addEventListener('click', () => setTab('registered'));
tabPending.addEventListener('click', () => setTab('pending'));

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
