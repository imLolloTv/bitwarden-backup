const state = {
  authEnabled: false,
  authenticated: false,
  username: null,
  hasDefaultEncryptionKey: false,
  backups: [],
  summary: null,
  checksums: new Map(),
  filter: "all",
  sort: "date-desc",
  search: "",
  activeBackup: null,
  activeInspection: null,
  pendingDelete: null,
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

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value.toLocaleString("it-IT", { maximumFractionDigits: idx === 0 ? 0 : 1 })} ${units[idx]}`;
}

function formatDateTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString("it-IT", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatRelative(iso) {
  if (!iso) return "—";
  const diffSec = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (diffSec < 60) return "Pochi secondi fa";
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin} min fa`;
  const diffHours = Math.round(diffMin / 60);
  if (diffHours < 24) return `${diffHours} ${diffHours === 1 ? "ora" : "ore"} fa`;
  const diffDays = Math.round(diffHours / 24);
  if (diffDays < 30) return `${diffDays} ${diffDays === 1 ? "giorno" : "giorni"} fa`;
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

async function apiFetch(url, options = {}) {
  const res = await fetch(url, options);
  if (res.status === 401 && !url.startsWith("/api/auth/")) {
    state.authenticated = false;
    renderAuthGate();
    throw new Error("Sessione scaduta: effettua nuovamente l'accesso");
  }
  return res;
}

function renderAuthGate() {
  if (state.authEnabled && !state.authenticated) {
    els.appView.hidden = true;
    els.loginView.hidden = false;
    els.loginPassword.focus();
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
  els.statTotal.textContent = String(s.totalCount);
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
    els.statEncryption.textContent = `${pct}% AES-256`;
    els.statEncryptionDetail.textContent = `${s.encryptedCount} crittografati · ${s.plaintextCount} in chiaro`;
  }
}

function getFilteredBackups() {
  const q = state.search.trim().toLowerCase();
  let list = state.backups.filter((b) => {
    if (state.filter === "encrypted" && !b.encrypted) return false;
    if (state.filter === "plain" && b.encrypted) return false;
    if (q && !b.filename.toLowerCase().includes(q)) return false;
    return true;
  });

  list = [...list].sort((a, b) => {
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

  return list;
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
      els.emptyDescription.textContent = "Prova a modificare la ricerca o il filtro sul formato.";
      els.btnEmptyUpload.hidden = true;
    } else {
      els.emptyTitle.textContent = "Nessun backup presente";
      els.emptyDescription.innerHTML =
        "Quando il servizio <code>bitwarden-backup</code> completa un export, i file compaiono qui automaticamente.";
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

      return `
        <tr>
          <td>
            <div class="file-cell">
              <span class="file-name">${escapeHtml(b.filename)}</span>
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
              <button type="button" class="icon-btn" data-action="inspect" data-file="${escapeHtml(b.filename)}" title="Ispeziona contenuto">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
              </button>
              ${
                b.hasChecksum
                  ? `<button type="button" class="icon-btn" data-action="verify" data-file="${escapeHtml(b.filename)}" title="Verifica integrità SHA-256">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                        <path d="m9 12 2 2 4-4" />
                      </svg>
                    </button>`
                  : ""
              }
              <a class="icon-btn" href="/api/backups/${encodedName}/download" title="Scarica file">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
              </a>
              <button type="button" class="icon-btn danger" data-action="delete" data-file="${escapeHtml(b.filename)}" title="Elimina backup">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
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

    const valid = results.filter((r) => r.status === "valid").length;
    const mismatch = results.filter((r) => r.status === "mismatch").length;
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
  }
}

/* Vault Inspector Drawer */
function openDrawer(backup) {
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
    if (!state.hasDefaultEncryptionKey) {
      els.decryptKeyInput.focus();
    }
  } else {
    els.decryptPanel.hidden = true;
    inspectPlaintext(backup.filename);
  }
}

function closeDrawer() {
  els.drawerBackdrop.hidden = true;
  state.activeBackup = null;
  state.activeInspection = null;
  els.decryptKeyInput.value = "";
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
    els.decryptError.textContent = "Inserisci la chiave di crittografia.";
    els.decryptError.hidden = false;
    return;
  }

  els.decryptError.hidden = true;
  els.btnDecryptInspect.disabled = true;
  els.btnDecryptDownload.disabled = true;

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
  } finally {
    els.btnDecryptInspect.disabled = false;
    els.btnDecryptDownload.disabled = false;
  }
}

function renderInspection() {
  const ins = state.activeInspection;
  if (!ins) return;
  els.inspectorPanel.hidden = false;

  els.vaultStats.innerHTML = `
    <span class="vault-stat-chip"><strong>${ins.itemCount}</strong> elementi</span>
    <span class="vault-stat-chip"><strong>${ins.countsByType.login}</strong> login</span>
    <span class="vault-stat-chip"><strong>${ins.countsByType.note}</strong> note</span>
    <span class="vault-stat-chip"><strong>${ins.countsByType.card}</strong> carte</span>
    <span class="vault-stat-chip"><strong>${ins.folderCount}</strong> cartelle</span>
  `;

  renderVaultItems();
}

function renderVaultItems() {
  const ins = state.activeInspection;
  if (!ins) return;

  const q = els.vaultSearch.value.trim().toLowerCase();
  const typeFilter = els.vaultTypeFilter.value;

  const items = ins.items.filter((it) => {
    if (typeFilter !== "all" && String(it.type) !== typeFilter) return false;
    if (!q) return true;
    const haystack = [it.name, it.username, it.folderName, ...(it.uris || [])].filter(Boolean).join(" ").toLowerCase();
    return haystack.includes(q);
  });

  if (items.length === 0) {
    els.vaultItemsList.innerHTML = `<div class="vault-item muted">Nessun elemento corrisponde al filtro.</div>`;
    return;
  }

  els.vaultItemsList.innerHTML = items
    .map((it, idx) => {
      const folderBadge = it.folderName ? `<span class="badge badge-neutral">${escapeHtml(it.folderName)}</span>` : "";
      const totpBadge = it.totp ? `<span class="badge badge-ok">2FA</span>` : "";
      const uriText = it.uris[0] ? `<span>${escapeHtml(it.uris[0])}</span>` : "";
      const cardText = it.cardLast4 ? `<span>${escapeHtml(it.cardBrand || "Carta")} •••• ${escapeHtml(it.cardLast4)}</span>` : "";

      const passwordHtml = it.password
        ? `<span class="secret-inline">
            <span class="mono" data-secret-val="${idx}">••••••••••••</span>
            <button type="button" data-reveal-idx="${idx}">Mostra</button>
            <button type="button" data-copy-idx="${idx}">Copia</button>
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
            ${it.username ? `<span class="mono">${escapeHtml(it.username)}</span>` : ""}
            ${passwordHtml}
            ${cardText}
            ${uriText}
          </div>
        </div>
      `;
    })
    .join("");

  // Conserva riferimento agli elementi filtrati per reveal/copy
  els.vaultItemsList._renderedItems = items;
}

/* Modali */
function openModal(id) {
  $(id).hidden = false;
}

function closeModal(id) {
  $(id).hidden = true;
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
  els.loginSubmit.disabled = true;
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
  } finally {
    els.loginSubmit.disabled = false;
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
  renderTable();
});

els.sortSelect.addEventListener("change", (e) => {
  state.sort = e.target.value;
  renderTable();
});

document.querySelectorAll(".seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.filter = btn.dataset.filter;
    renderTable();
  });
});

els.backupTbody.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-action]");
  if (!btn) return;
  const filename = btn.dataset.file;
  const backup = state.backups.find((b) => b.filename === filename);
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
    } else {
      valEl.textContent = item.password || "";
      revealBtn.textContent = "Nascondi";
      revealBtn.dataset.revealed = "true";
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
  if (!file) return;

  els.uploadError.hidden = true;
  els.uploadSubmit.disabled = true;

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
    showToast(`Backup "${data.uploaded}" caricato`, "ok");
    await loadBackups();
  } catch (err) {
    els.uploadError.textContent = err.message;
    els.uploadError.hidden = false;
  } finally {
    els.uploadSubmit.disabled = false;
  }
});

els.confirmDeleteBtn.addEventListener("click", async () => {
  if (!state.pendingDelete) return;
  const filename = state.pendingDelete.filename;
  els.confirmDeleteBtn.disabled = true;
  try {
    const res = await apiFetch(`/api/backups/${encodeURIComponent(filename)}`, {
      method: "DELETE",
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Eliminazione fallita");
    state.checksums.delete(filename);
    closeModal("delete-modal");
    showToast(`Backup "${filename}" eliminato`, "ok");
    await loadBackups();
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    els.confirmDeleteBtn.disabled = false;
    state.pendingDelete = null;
  }
});

document.querySelectorAll("[data-close-modal]").forEach((btn) => {
  btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
});

[els.uploadModal, els.deleteModal].forEach((backdrop) => {
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) backdrop.hidden = true;
  });
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!els.uploadModal.hidden) closeModal("upload-modal");
    else if (!els.deleteModal.hidden) closeModal("delete-modal");
    else if (!els.drawerBackdrop.hidden) closeDrawer();
  }
});

checkAuth();
