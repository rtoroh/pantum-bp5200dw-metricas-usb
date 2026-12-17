const wsStatusEl = document.getElementById('wsStatus');
const scanAllBtn = document.getElementById('scanAllBtn');
const printersGrid = document.getElementById('printersGrid');
const emptyState = document.getElementById('emptyState');

const kpiOnline = document.getElementById('kpiOnline');
const kpiTotal = document.getElementById('kpiTotal');
const kpiPages = document.getElementById('kpiPages');
const kpiLowToner = document.getElementById('kpiLowToner');

let printersState = [];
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

function render() {
  const onlineCount = printersState.filter((p) => p.online).length;
  let totalPages = 0;
  let lowTonerCount = 0;

  for (const p of printersState) {
    if (p.metrics?.static) {
      totalPages += calcTotalPages(p.metrics.static);
    }
    if (p.metrics?.dynamic && Number(p.metrics.dynamic.k_toner_remain) <= 20) {
      lowTonerCount++;
    }
  }

  kpiOnline.textContent = onlineCount;
  kpiTotal.textContent = printersState.length;
  kpiPages.textContent = totalPages.toLocaleString('es-ES');
  kpiLowToner.textContent = lowTonerCount;
  scanAllBtn.disabled = onlineCount === 0;

  if (printersState.length === 0) {
    printersGrid.innerHTML = '';
    emptyState.classList.remove('hidden');
    return;
  }

  emptyState.classList.add('hidden');
  printersGrid.innerHTML = printersState.map((p) => {
    const dyn = p.metrics?.dynamic;
    const sta = p.metrics?.static;
    const pages = calcTotalPages(sta);
    const toner = dyn ? Number(dyn.k_toner_remain) : null;
    const drum = dyn ? Number(dyn.durm_remain) : null;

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
            <span class="stat-label">N.º de serie</span>
            <span class="stat-value">${escapeHtml(sta.serial_number || '—')}</span>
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
            <div class="detail-item"><span>Firmware</span><strong>${escapeHtml(sta.firmware_version || '—')}</strong></div>
            <div class="detail-item"><span>Fabricación</span><strong>${escapeHtml(sta.product_date || '—')}</strong></div>
            <div class="detail-item"><span>Cartucho nom.</span><strong>${Number(sta.Cartridge_TotilCount || 0)}</strong></div>
            <div class="detail-item"><span>Tambor nom.</span><strong>${Number(sta.DrumTotle_Count || 0)}</strong></div>
            <div class="detail-item"><span>Trabajo activo</span><strong>${escapeHtml(dyn.job_owner || 'Ninguno')}</strong></div>
            <div class="detail-item"><span>Bandejas</span><strong>${Number(sta.PaperBox_Num || 0)}</strong></div>
          </div>
        </details>
      `;
    } else if (!p.lastError) {
      bodyHtml += `<div class="no-data">Sin lecturas todavía. Presiona <strong>Scan</strong> para consultar la impresora.</div>`;
    }

    return `
      <article class="printer-card ${p.online ? '' : 'offline'}">
        <div class="card-header">
          <div>
            <h3 class="pc-title">${escapeHtml(p.hostname || p.agentId)}</h3>
            <div class="pc-meta">Puerto: ${escapeHtml(p.device || 'USB001')}${p.user ? ' · Usuario: ' + escapeHtml(p.user) : ''}</div>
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
  }).join('');

  printersGrid.querySelectorAll('[data-scan]').forEach((btn) => {
    btn.addEventListener('click', () => triggerScan(btn.getAttribute('data-scan')));
  });
  printersGrid.querySelectorAll('[data-delete]').forEach((btn) => {
    btn.addEventListener('click', () => deletePrinter(btn.getAttribute('data-delete')));
  });
}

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
      if (msg.type === 'state' && Array.isArray(msg.printers)) {
        printersState = msg.printers;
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
