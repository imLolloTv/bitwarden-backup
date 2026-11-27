// Cached formatters (Intl.* & js-cache-function-results)
const LOCALE = navigator.languages?.[0] || "it-IT";

const dateTimeFormatter = new Intl.DateTimeFormat(LOCALE, {
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const intFormatter = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });
const decimalFormatter = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
const relativeFormatter = new Intl.RelativeTimeFormat(LOCALE, { numeric: "auto" });

const VALID_FILTERS = new Set(["all", "encrypted", "plain"]);
const VALID_SORTS = new Set(["date-desc", "date-asc", "size-desc", "name-asc"]);

function readInitialUrlState() {
  const params = new URLSearchParams(window.location.search);
  const filter = params.get("filter");
  const sort = params.get("sort");
  const search = params.get("q") || "";
  return {
    filter: filter && VALID_FILTERS.has(filter) ? filter : "all",
    sort: sort && VALID_SORTS.has(sort) ? sort : "date-desc",
    search,
  };
}

const initialUrl = readInitialUrlState();

const state = {
  authEnabled: false,
  authenticated: false,
  username: null,
  hasDefaultEncryptionKey: false,
  backups: [],
  backupsByName: new Map(), // O(1) lookup (js-index-maps)
  summary: null,
  checksums: new Map(),
  filter: initialUrl.filter,
  sort: initialUrl.sort,
  search: initialUrl.search,
  activeBackup: null,
  activeInspection: null,
  pendingDelete: null,
  lastFocusedEl: null,
};

const $ = (id) => document.getElementById(id);

const els = {
  loginView: $("login-view"),
  appView: $("app-view"),
  loginForm: $("login-form"),
  loginUsername: $("login-username"),
  loginPassword: $("login-password"),
  loginError: $("login-error"),
  loginSubmit: $("login-submit"),
  authPill: $("auth-pill"),
  btnLogout: $("btn-logout"),
  btnRefresh: $("btn-refresh"),
  btnVerifyAll: $("btn-verify-all"),
  btnOpenUpload: $("btn-open-upload"),
  btnEmptyUpload: $("btn-empty-upload"),

  statTotal: $("stat-total"),
  statRetention: $("stat-retention"),
  statSize: $("stat-size"),
  statLatest: $("stat-latest"),
  statLatestDetail: $("stat-latest-detail"),
  statEncryption: $("stat-encryption"),
  statEncryptionDetail: $("stat-encryption-detail"),

  searchInput: $("search-input"),
  sortSelect: $("sort-select"),
  tableContainer: $("table-container"),
  backupTbody: $("backup-tbody"),
  emptyState: $("empty-state"),
  emptyTitle: $("empty-title"),
  emptyDescription: $("empty-description"),

  drawerBackdrop: $("drawer-backdrop"),
  drawerTitle: $("drawer-title"),
  drawerSubtitle: $("drawer-subtitle"),
  btnCloseDrawer: $("btn-close-drawer"),
  decryptPanel: $("decrypt-panel"),
  decryptForm: $("decrypt-form"),
  defaultKeyToggle: $("default-key-toggle"),
  useDefaultKey: $("use-default-key"),
  manualKeyField: $("manual-key-field"),
  decryptKeyInput: $("decrypt-key-input"),
  decryptError: $("decrypt-error"),
  btnDecryptInspect: $("btn-decrypt-inspect"),
  btnDecryptDownload: $("btn-decrypt-download"),
  inspectorLoading: $("inspector-loading"),
  inspectorPanel: $("inspector-panel"),
  vaultStats: $("vault-stats"),
  vaultSearch: $("vault-search"),
  vaultTypeFilter: $("vault-type-filter"),
  vaultItemsList: $("vault-items-list"),

  uploadModal: $("upload-modal"),
  uploadForm: $("upload-form"),
  uploadFile: $("upload-file"),
  uploadChecksum: $("upload-checksum"),
  uploadOverwrite: $("upload-overwrite"),
  uploadError: $("upload-error"),
  uploadSubmit: $("upload-submit"),

  deleteModal: $("delete-modal"),
  deleteFilename: $("delete-filename"),
  deleteChecksumNote: $("delete-checksum-note"),
  confirmDeleteBtn: $("confirm-delete-btn"),

  toastRegion: $("toast-region"),
};

function syncUrlState() {
  const params = new URLSearchParams();
  if (state.search.trim()) params.set("q", state.search.trim());
  if (state.filter !== "all") params.set("filter", state.filter);
  if (state.sort !== "date-desc") params.set("sort", state.sort);
  const query = params.toString();
  const nextUrl = query ? `${window.location.pathname}?${query}` : window.location.pathname;
  window.history.replaceState(null, "", nextUrl);
}

function formatBytes(bytes) {
  if (!bytes) return "0\u00A0B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  const formatted = idx === 0 ? intFormatter.format(value) : decimalFormatter.format(value);
  return `${formatted}\u00A0${units[idx]}`;
}

function formatDateTime(iso) {
  if (!iso) return "—";
  return dateTimeFormatter.format(new Date(iso));
}

function formatRelative(iso) {
  if (!iso) return "—";
  const diffSec = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
  const absSec = Math.abs(diffSec);
  if (absSec < 60) return relativeFormatter.format(diffSec, "second");
  const diffMin = Math.round(diffSec / 60);
  if (Math.abs(diffMin) < 60) return relativeFormatter.format(diffMin, "minute");
  const diffHours = Math.round(diffMin / 60);
  if (Math.abs(diffHours) < 24) return relativeFormatter.format(diffHours, "hour");
  const diffDays = Math.round(diffHours / 24);
  if (Math.abs(diffDays) < 30) return relativeFormatter.format(diffDays, "day");
  return formatDateTime(iso);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showToast(message, variant = "info") {
  const el = document.createElement("div");
  el.className = `toast ${variant}`;
  el.textContent = message;
  els.toastRegion.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3600);
}

function restoreFocus() {
  if (state.lastFocusedEl && typeof state.lastFocusedEl.focus === "function") {
    state.lastFocusedEl.focus();
  }
  state.lastFocusedEl = null;
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, options);
  if (res.status === 401 && !url.startsWith("/api/auth/")) {
    state.authenticated = false;
    renderAuthGate();
    throw new Error("Sessione scaduta: effettua nuovamente l’accesso");
  }
  return res;
}

function applyInitialControls() {
  els.searchInput.value = state.search;
  els.sortSelect.value = state.sort;
  document.querySelectorAll(".seg-btn").forEach((btn) => {
    const isActive = btn.dataset.filter === state.filter;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-pressed", String(isActive));
  });
}

function renderAuthGate() {
  if (state.authEnabled && !state.authenticated) {
    els.appView.hidden = true;
    els.loginView.hidden = false;
    if (window.matchMedia("(pointer: fine)").matches) {
      els.loginPassword.focus();
    }
  } else {
    els.loginView.hidden = true;
    els.appView.hidden = false;
    els.btnLogout.hidden = !state.authEnabled;
    els.authPill.hidden = false;
    if (state.authEnabled) {
      els.authPill.textContent = `Accesso protetto (${state.username})`;
      els.authPill.className = "status-pill secure";
    } else {
      els.authPill.textContent = "Accesso locale";
      els.authPill.className = "status-pill";
    }
  }
}

async function checkAuth() {
  const res = await fetch("/api/auth/status");
  const data = await res.json();
  state.authEnabled = Boolean(data.authEnabled);
  state.authenticated = Boolean(data.authenticated);
  state.username = data.username || null;
  state.hasDefaultEncryptionKey = Boolean(data.hasDefaultEncryptionKey);
  renderAuthGate();
  if (state.authenticated || !state.authEnabled) {
    await loadBackups();
  }
}

async function loadBackups() {
  try {
    const res = await apiFetch("/api/backups");
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Errore nel caricamento dei backup");
    state.backups = data.backups || [];
    state.backupsByName = new Map(state.backups.map((b) => [b.filename, b]));
    state.summary = data.summary || null;
    state.hasDefaultEncryptionKey = Boolean(data.hasDefaultEncryptionKey);
    renderSummary();
    renderTable();
  } catch (err) {
    showToast(err.message, "error");
  }
}

function renderSummary() {
  const s = state.summary;
  if (!s) return;
  els.statTotal.textContent = intFormatter.format(s.totalCount);
  els.statRetention.textContent = `rotazione ultimi ${s.retentionLimit}`;
  els.statSize.textContent = formatBytes(s.totalSize);

  if (s.latestBackupAt) {
    els.statLatest.textContent = formatRelative(s.latestBackupAt);
    els.statLatestDetail.textContent = formatDateTime(s.latestBackupAt);
  } else {
    els.statLatest.textContent = "—";
    els.statLatestDetail.textContent = "Nessun file presente";
  }

  if (s.totalCount === 0) {
    els.statEncryption.textContent = "—";
    els.statEncryptionDetail.textContent = "Nessun backup";
  } else {
    const pct = Math.round((s.encryptedCount / s.totalCount) * 100);
    els.statEncryption.textContent = `${pct}%\u00A0AES-256`;
    els.statEncryptionDetail.textContent = `${s.encryptedCount} crittografati · ${s.plaintextCount} in chiaro`;
  }
}

function getFilteredBackups() {
  const q = state.search.trim().toLowerCase();
  const filtered = [];
  for (const b of state.backups) {
    if (state.filter === "encrypted" && !b.encrypted) continue;
    if (state.filter === "plain" && b.encrypted) continue;
    if (q && !b.filename.toLowerCase().includes(q)) continue;
    filtered.push(b);
  }

  return filtered.toSorted((a, b) => {
    switch (state.sort) {
      case "date-asc":
        return new Date(a.mtime).getTime() - new Date(b.mtime).getTime();
      case "size-desc":
        return b.size - a.size;
      case "name-asc":
        return a.filename.localeCompare(b.filename);
      case "date-desc":
      default:
        return new Date(b.mtime).getTime() - new Date(a.mtime).getTime();
    }
  });
}

function renderChecksumBadge(backup) {
  if (!backup.encrypted) return "";
  const check = state.checksums.get(backup.filename);
  if (check) {
    if (check.status === "valid") {
      return `<span class="badge badge-ok" title="SHA-256: ${escapeHtml(check.actual)}">SHA-256 valido</span>`;
    }
    if (check.status === "mismatch") {
      return `<span class="badge badge-danger" title="${escapeHtml(check.message)}">Hash non valido</span>`;
    }
    if (check.status === "missing") {
      return `<span class="badge badge-neutral">Senza .sha256</span>`;
    }
    return `<span class="badge badge-danger" title="${escapeHtml(check.message)}">Errore verifica</span>`;
  }
  return backup.hasChecksum
    ? `<span class="badge badge-neutral">SHA-256 pronto</span>`
    : `<span class="badge badge-neutral">Senza .sha256</span>`;
}

function renderTable() {
  const list = getFilteredBackups();
  if (list.length === 0) {
    els.tableContainer.hidden = true;
    els.emptyState.hidden = false;
    if (state.backups.length > 0) {
      els.emptyTitle.textContent = "Nessun backup corrisponde ai filtri";
      els.emptyDescription.textContent = "Modifica la ricerca o il filtro sul formato per vedere gli altri file.";
      els.btnEmptyUpload.hidden = true;
    } else {
      els.emptyTitle.textContent = "Nessun backup presente";
      els.emptyDescription.innerHTML =
        'Quando il servizio <code translate="no">bitwarden-backup</code> completa un export, i file compaiono qui automaticamente.';
      els.btnEmptyUpload.hidden = false;
    }
    return;
  }

  els.tableContainer.hidden = false;
  els.emptyState.hidden = true;

  els.backupTbody.innerHTML = list
    .map((b) => {
      const encBadge = b.encrypted
        ? `<span class="badge badge-encrypted">AES-256</span>`
        : `<span class="badge badge-plain">JSON in chiaro</span>`;
      const checksumBadge = renderChecksumBadge(b);
      const encodedName = encodeURIComponent(b.filename);
      const safeName = escapeHtml(b.filename);

      return `
        <tr>
          <td>
            <div class="file-cell">
              <span class="file-name" translate="no">${safeName}</span>
              <span class="file-meta">${escapeHtml(formatRelative(b.mtime))}</span>
            </div>
          </td>
          <td class="date-cell">${escapeHtml(formatDateTime(b.mtime))}</td>
          <td class="col-num">${escapeHtml(formatBytes(b.size))}</td>
          <td>
            <div class="badges">${encBadge}${checksumBadge}</div>
          </td>
          <td class="col-actions">
            <div class="row-actions">
              <button type="button" class="icon-btn" data-action="inspect" data-file="${safeName}" aria-label="Ispeziona ${safeName}" title="Ispeziona contenuto">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
              </button>
              ${
                b.hasChecksum
                  ? `<button type="button" class="icon-btn" data-action="verify" data-file="${safeName}" aria-label="Verifica integrità SHA-256 di ${safeName}" title="Verifica integrità SHA-256">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                        <path d="m9 12 2 2 4-4" />
                      </svg>
                    </button>`
                  : ""
              }
              <a class="icon-btn" href="/api/backups/${encodedName}/download" aria-label="Scarica ${safeName}" title="Scarica file">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
              </a>
              <button type="button" class="icon-btn danger" data-action="delete" data-file="${safeName}" aria-label="Elimina ${safeName}" title="Elimina backup">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                  <polyline points="3 6 5 6 21 6" />
                  <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                  <path d="M10 11v6" />
                  <path d="M14 11v6" />
                </svg>
              </button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");
}

async function verifyChecksums(filename = null) {
  els.btnVerifyAll.disabled = true;
  try {
    const res = await apiFetch("/api/backups/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(filename ? { filename } : {}),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Verifica fallita");

    const results = data.results || [];
    for (const r of results) {
      state.checksums.set(r.filename, r);
    }
    renderTable();

    if (results.length === 0) {
      showToast("Nessun backup crittografato da verificare");
      return;
    }

    let valid = 0;
    let mismatch = 0;
    for (const r of results) {
      if (r.status === "valid") valid++;
      else if (r.status === "mismatch") mismatch++;
    }

    if (mismatch > 0) {
      showToast(`${mismatch} backup con hash non corrispondente!`, "error");
    } else if (filename) {
      const r = results[0];
      showToast(`${r.filename}: ${r.message}`, r.status === "valid" ? "ok" : "info");
    } else {
      showToast(`Verifica completata: ${valid}/${results.length} backup validi`, "ok");
    }
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    els.btnVerifyAll.disabled = false;
  }
}

/* Vault Inspector Drawer */
function openDrawer(backup) {
  state.lastFocusedEl = document.activeElement;
  state.activeBackup = backup;
  state.activeInspection = null;
  els.drawerTitle.textContent = backup.filename;
  els.drawerSubtitle.textContent = `${formatDateTime(backup.mtime)} · ${formatBytes(backup.size)}`;
  els.decryptError.hidden = true;
  els.decryptKeyInput.value = "";
  els.vaultSearch.value = "";
  els.vaultTypeFilter.value = "all";
  els.inspectorPanel.hidden = true;
  els.inspectorLoading.hidden = true;
  els.drawerBackdrop.hidden = false;

  if (backup.encrypted) {
    els.decryptPanel.hidden = false;
    els.defaultKeyToggle.hidden = !state.hasDefaultEncryptionKey;
    els.useDefaultKey.checked = state.hasDefaultEncryptionKey;
    els.manualKeyField.hidden = state.hasDefaultEncryptionKey;
    if (!state.hasDefaultEncryptionKey && window.matchMedia("(pointer: fine)").matches) {
      els.decryptKeyInput.focus();
    } else {
      els.btnCloseDrawer.focus();
    }
  } else {
    els.decryptPanel.hidden = true;
    els.btnCloseDrawer.focus();
    inspectPlaintext(backup.filename);
  }
}

function closeDrawer() {
  els.drawerBackdrop.hidden = true;
  state.activeBackup = null;
  state.activeInspection = null;
  els.decryptKeyInput.value = "";
  restoreFocus();
}

async function inspectPlaintext(filename) {
  els.inspectorLoading.hidden = false;
  try {
    const res = await apiFetch(`/api/backups/${encodeURIComponent(filename)}/inspect`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Impossibile ispezionare il backup");
    state.activeInspection = data.inspection;
    renderInspection();
  } catch (err) {
    showToast(err.message, "error");
    closeDrawer();
  } finally {
    els.inspectorLoading.hidden = true;
  }
}

async function runDecrypt(mode) {
  if (!state.activeBackup) return;
  const useDefaultKey = state.hasDefaultEncryptionKey && els.useDefaultKey.checked;
  const key = els.decryptKeyInput.value;

  if (!useDefaultKey && !key) {
    els.decryptError.textContent = "Inserisci la chiave di crittografia per procedere.";
    els.decryptError.hidden = false;
    els.decryptKeyInput.focus();
    return;
  }

  els.decryptError.hidden = true;
  els.btnDecryptInspect.disabled = true;
  els.btnDecryptDownload.disabled = true;
  const prevInspectText = els.btnDecryptInspect.textContent;
  const prevDownloadText = els.btnDecryptDownload.textContent;
  if (mode === "inspect") els.btnDecryptInspect.textContent = "Decrittografia…";
  else els.btnDecryptDownload.textContent = "Preparazione…";

  try {
    const res = await apiFetch(`/api/backups/${encodeURIComponent(state.activeBackup.filename)}/decrypt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, useDefaultKey, mode }),
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || "Decrittografia fallita");
    }

    if (mode === "download") {
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = state.activeBackup.filename.replace(/\.enc$/, "");
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast("Backup decrittografato scaricato", "ok");
      return;
    }

    const data = await res.json();
    state.activeInspection = data.inspection;
    els.decryptPanel.hidden = true;
    renderInspection();
  } catch (err) {
    els.decryptError.textContent = err.message;
    els.decryptError.hidden = false;
    if (!useDefaultKey) els.decryptKeyInput.focus();
  } finally {
    els.btnDecryptInspect.disabled = false;
    els.btnDecryptDownload.disabled = false;
    els.btnDecryptInspect.textContent = prevInspectText;
    els.btnDecryptDownload.textContent = prevDownloadText;
  }
}

function renderInspection() {
  const ins = state.activeInspection;
  if (!ins) return;
  els.inspectorPanel.hidden = false;

  els.vaultStats.innerHTML = `
    <span class="vault-stat-chip"><strong>${intFormatter.format(ins.itemCount)}</strong> elementi</span>
    <span class="vault-stat-chip"><strong>${intFormatter.format(ins.countsByType.login)}</strong> login</span>
    <span class="vault-stat-chip"><strong>${intFormatter.format(ins.countsByType.note)}</strong> note</span>
    <span class="vault-stat-chip"><strong>${intFormatter.format(ins.countsByType.card)}</strong> carte</span>
    <span class="vault-stat-chip"><strong>${intFormatter.format(ins.folderCount)}</strong> cartelle</span>
  `;

  renderVaultItems();
}

function renderVaultItems() {
  const ins = state.activeInspection;
  if (!ins) return;

  const q = els.vaultSearch.value.trim().toLowerCase();
  const typeFilter = els.vaultTypeFilter.value;

  const items = [];
  for (const it of ins.items) {
    if (typeFilter !== "all" && String(it.type) !== typeFilter) continue;
    if (q) {
      const haystack = [it.name, it.username, it.folderName, ...(it.uris || [])].filter(Boolean).join(" ").toLowerCase();
      if (!haystack.includes(q)) continue;
    }
    items.push(it);
  }

  if (items.length === 0) {
    els.vaultItemsList.innerHTML = `<div class="vault-item muted">Nessun elemento corrisponde al filtro.</div>`;
    els.vaultItemsList._renderedItems = [];
    return;
  }

  els.vaultItemsList.innerHTML = items
    .map((it, idx) => {
      const folderBadge = it.folderName ? `<span class="badge badge-neutral">${escapeHtml(it.folderName)}</span>` : "";
      const totpBadge = it.totp ? `<span class="badge badge-ok" translate="no">2FA</span>` : "";
      const uriText = it.uris[0] ? `<span translate="no">${escapeHtml(it.uris[0])}</span>` : "";
      const cardText = it.cardLast4
        ? `<span>${escapeHtml(it.cardBrand || "Carta")} •••• ${escapeHtml(it.cardLast4)}</span>`
        : "";

      const passwordHtml = it.password
        ? `<span class="secret-inline">
            <span class="mono" data-secret-val="${idx}" translate="no">••••••••••••</span>
            <button type="button" data-reveal-idx="${idx}" aria-label="Mostra password di ${escapeHtml(it.name)}">Mostra</button>
            <button type="button" data-copy-idx="${idx}" aria-label="Copia password di ${escapeHtml(it.name)}">Copia</button>
          </span>`
        : "";

      return `
        <div class="vault-item" data-item-index="${idx}">
          <div class="vault-item-top">
            <span class="vault-item-name">${escapeHtml(it.name)}</span>
            <div class="badges">
              ${folderBadge}
              ${totpBadge}
              <span class="badge badge-neutral">${escapeHtml(it.typeLabel)}</span>
            </div>
          </div>
          <div class="vault-item-details">
            ${it.username ? `<span class="mono" translate="no">${escapeHtml(it.username)}</span>` : ""}
            ${passwordHtml}
            ${cardText}
            ${uriText}
          </div>
        </div>
      `;
    })
    .join("");

  els.vaultItemsList._renderedItems = items;
}

/* Modali */
function openModal(id) {
  state.lastFocusedEl = document.activeElement;
  const modal = $(id);
  modal.hidden = false;
  const firstFocusable = modal.querySelector("input, button:not([data-close-modal])");
  if (firstFocusable) firstFocusable.focus();
}

function closeModal(id) {
  $(id).hidden = true;
  restoreFocus();
}

function openDeleteModal(backup) {
  state.pendingDelete = backup;
  els.deleteFilename.textContent = backup.filename;
  els.deleteChecksumNote.textContent = backup.hasChecksum
    ? " Verrà rimosso anche il relativo file .sha256."
    : "";
  openModal("delete-modal");
}

/* Event Listeners */
els.loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  els.loginError.hidden = true;
  if (!els.loginUsername.value.trim()) {
    els.loginError.textContent = "Inserisci il nome utente.";
    els.loginError.hidden = false;
    els.loginUsername.focus();
    return;
  }
  if (!els.loginPassword.value) {
    els.loginError.textContent = "Inserisci la password.";
    els.loginError.hidden = false;
    els.loginPassword.focus();
    return;
  }

  els.loginSubmit.disabled = true;
  els.loginSubmit.textContent = "Accesso in corso…";
  try {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: els.loginUsername.value,
        password: els.loginPassword.value,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Accesso non riuscito");
    state.authenticated = true;
    state.username = data.username;
    els.loginPassword.value = "";
    renderAuthGate();
    await loadBackups();
  } catch (err) {
    els.loginError.textContent = err.message;
    els.loginError.hidden = false;
    els.loginPassword.focus();
  } finally {
    els.loginSubmit.disabled = false;
    els.loginSubmit.textContent = "Accedi";
  }
});

els.btnLogout.addEventListener("click", async () => {
  await fetch("/api/auth/logout", { method: "POST" });
  state.authenticated = false;
  renderAuthGate();
});

els.btnRefresh.addEventListener("click", () => {
  loadBackups();
  showToast("Elenco backup aggiornato");
});

els.btnVerifyAll.addEventListener("click", () => verifyChecksums(null));

els.btnOpenUpload.addEventListener("click", () => {
  els.uploadForm.reset();
  els.uploadError.hidden = true;
  openModal("upload-modal");
});

els.btnEmptyUpload.addEventListener("click", () => {
  els.uploadForm.reset();
  els.uploadError.hidden = true;
  openModal("upload-modal");
});

els.searchInput.addEventListener("input", (e) => {
  state.search = e.target.value;
  syncUrlState();
  renderTable();
});

els.sortSelect.addEventListener("change", (e) => {
  state.sort = e.target.value;
  syncUrlState();
  renderTable();
});

document.querySelectorAll(".seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".seg-btn").forEach((b) => {
      b.classList.remove("active");
      b.setAttribute("aria-pressed", "false");
    });
    btn.classList.add("active");
    btn.setAttribute("aria-pressed", "true");
    state.filter = btn.dataset.filter;
    syncUrlState();
    renderTable();
  });
});

els.backupTbody.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-action]");
  if (!btn) return;
  const filename = btn.dataset.file;
  const backup = state.backupsByName.get(filename);
  if (!backup) return;

  if (btn.dataset.action === "inspect") openDrawer(backup);
  else if (btn.dataset.action === "verify") verifyChecksums(backup.filename);
  else if (btn.dataset.action === "delete") openDeleteModal(backup);
});

els.btnCloseDrawer.addEventListener("click", closeDrawer);
els.drawerBackdrop.addEventListener("click", (e) => {
  if (e.target === els.drawerBackdrop) closeDrawer();
});

els.useDefaultKey.addEventListener("change", () => {
  els.manualKeyField.hidden = els.useDefaultKey.checked;
});

els.decryptForm.addEventListener("submit", (e) => {
  e.preventDefault();
  runDecrypt("inspect");
});

els.btnDecryptDownload.addEventListener("click", () => runDecrypt("download"));

els.vaultSearch.addEventListener("input", renderVaultItems);
els.vaultTypeFilter.addEventListener("change", renderVaultItems);

els.vaultItemsList.addEventListener("click", async (e) => {
  const items = els.vaultItemsList._renderedItems || [];
  const revealBtn = e.target.closest("button[data-reveal-idx]");
  if (revealBtn) {
    const idx = Number(revealBtn.dataset.revealIdx);
    const valEl = els.vaultItemsList.querySelector(`[data-secret-val="${idx}"]`);
    const item = items[idx];
    if (!valEl || !item) return;
    const revealed = revealBtn.dataset.revealed === "true";
    if (revealed) {
      valEl.textContent = "••••••••••••";
      revealBtn.textContent = "Mostra";
      revealBtn.dataset.revealed = "false";
      revealBtn.setAttribute("aria-label", `Mostra password di ${item.name}`);
    } else {
      valEl.textContent = item.password || "";
      revealBtn.textContent = "Nascondi";
      revealBtn.dataset.revealed = "true";
      revealBtn.setAttribute("aria-label", `Nascondi password di ${item.name}`);
    }
    return;
  }

  const copyBtn = e.target.closest("button[data-copy-idx]");
  if (copyBtn) {
    const idx = Number(copyBtn.dataset.copyIdx);
    const item = items[idx];
    if (!item?.password) return;
    try {
      await navigator.clipboard.writeText(item.password);
      showToast("Password copiata negli appunti", "ok");
    } catch {
      showToast("Impossibile copiare negli appunti", "error");
    }
  }
});

els.uploadForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const file = els.uploadFile.files?.[0];
  if (!file) {
    els.uploadError.textContent = "Seleziona un file .json o .json.enc da caricare.";
    els.uploadError.hidden = false;
    els.uploadFile.focus();
    return;
  }

  els.uploadError.hidden = true;
  els.uploadSubmit.disabled = true;
  els.uploadSubmit.textContent = "Caricamento…";

  const formData = new FormData();
  formData.append("file", file);
  if (els.uploadChecksum.files?.[0]) {
    formData.append("checksum", els.uploadChecksum.files[0]);
  }
  if (els.uploadOverwrite.checked) {
    formData.append("overwrite", "true");
  }

  try {
    const res = await apiFetch("/api/backups/upload", {
      method: "POST",
      body: formData,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Caricamento fallito");
    closeModal("upload-modal");
    showToast(`Backup “${data.uploaded}” caricato`, "ok");
    await loadBackups();
  } catch (err) {
    els.uploadError.textContent = err.message;
    els.uploadError.hidden = false;
  } finally {
    els.uploadSubmit.disabled = false;
    els.uploadSubmit.textContent = "Carica nell’archivio";
  }
});

els.confirmDeleteBtn.addEventListener("click", async () => {
  if (!state.pendingDelete) return;
  const filename = state.pendingDelete.filename;
  els.confirmDeleteBtn.disabled = true;
  els.confirmDeleteBtn.textContent = "Eliminazione…";
  try {
    const res = await apiFetch(`/api/backups/${encodeURIComponent(filename)}`, {
      method: "DELETE",
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Eliminazione fallita");
    state.checksums.delete(filename);
    closeModal("delete-modal");
    showToast(`Backup “${filename}” eliminato`, "ok");
    await loadBackups();
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    els.confirmDeleteBtn.disabled = false;
    els.confirmDeleteBtn.textContent = "Elimina backup";
    state.pendingDelete = null;
  }
});

document.querySelectorAll("[data-close-modal]").forEach((btn) => {
  btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
});

[els.uploadModal, els.deleteModal].forEach((backdrop) => {
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) closeModal(backdrop.id);
  });
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!els.uploadModal.hidden) closeModal("upload-modal");
    else if (!els.deleteModal.hidden) closeModal("delete-modal");
    else if (!els.drawerBackdrop.hidden) closeDrawer();
  }
});

applyInitialControls();
checkAuth();
