const DEFAULTS = { ...YqnControls.defaults };

// Fields that are text/number/select inputs rather than checkboxes.
const VALUE_FIELDS = {
  cutPreset: "string",
  tldrDepth: "string",
  prepareBatchSize: "number",
  aiDailyBudget: "number",
  aiVideoBudget: "number",
  jevInputPrice: "number",
  aiProvider: "string",
  anthropicKey: "string",
  typesafeKey: "string",
  ollamaModel: "string",
  ollamaUrl: "string",
  normalSpeed: "number",
  speedRate: "number",
  aiModel: "string",
  minCutMinutes: "number",
  volumeBoost: "number",
};

// Reset the per-video ignore + music/short override lists (stored locally).
const clearBtn = document.getElementById("clearIgnores");
if (clearBtn) {
  clearBtn.addEventListener("click", () => {
    chrome.storage.local.remove(["cutIgnoreV1", "cutAllowV1"], () => {
      clearBtn.textContent = "Cleared ✓";
      setTimeout(() => (clearBtn.textContent = "Reset list"), 1500);
    });
  });
}

const forgetBtn = document.getElementById("clearChannelMemory");
forgetBtn?.addEventListener("click", () => {
  chrome.storage.local.remove("yqnChannelMemoryV1", () => {
    forgetBtn.textContent = "Forgotten ✓";
    setTimeout(() => (forgetBtn.textContent = "Forget"), 1500);
  });
});

let applyPopupSettings = null;

const formatCents = (usd) => `${+(usd * 100).toPrecision(2)}¢`;

function renderCostWarning(settings) {
  const box = document.getElementById("aiCostWarning");
  const text = document.getElementById("aiCostWarningText");
  const select = document.getElementById("aiModel");
  if (!box || !text) return;
  const w = YqnToolsModel.modelCostWarning(settings);
  box.hidden = !w;
  if (!w) return;
  const cheaper = document.getElementById("useCheapModel");
  if (cheaper) cheaper.hidden = !w.cheaperModel;
  const name = (select?.selectedOptions[0]?.textContent || settings.aiModel).split(" —")[0];
  text.textContent =
    (w.thorough
      ? `⚠ Thorough analysis on ${name} costs about ${formatCents(w.perVideo)} per 30-minute video — ` +
        `it reviews every section twice (~30 requests), ${w.ratio}× a standard Haiku 5.5 analysis (~${formatCents(w.cheapPerVideo)}). `
      : `⚠ ${name} costs about ${formatCents(w.perVideo)} per 30-minute video — ` +
        `${w.ratio}× Haiku 5.5 (~${formatCents(w.cheapPerVideo)}). `) +
    (w.everyVideo
      ? "Auto-Cut analyses every video you open, so this adds up fast."
      : "Every AI analysis and Watch Later preparation is billed at this rate.") +
    (w.noDailyLimit ? " No daily limit is set." : "");
}

function syncProviderVisibility(provider) {
  const isOllama = provider === "ollama";
  document.querySelectorAll('[data-ai-provider="anthropic"]').forEach((el) => { el.hidden = isOllama; });
  document.querySelectorAll('[data-ai-provider="ollama"]').forEach((el) => { el.hidden = !isOllama; });
}

async function loadOllamaModels({ showStatus = false } = {}) {
  const select = document.getElementById("ollamaModel");
  const urlInput = document.getElementById("ollamaUrl");
  const status = document.getElementById("ollamaStatus");
  if (!select) return [];
  const baseUrl = YqnToolsModel.normalizeOllamaUrl(urlInput?.value);
  if (urlInput && urlInput.value.trim() && urlInput.value.trim() !== baseUrl) urlInput.value = baseUrl;
  const currentVal = select.value || DEFAULTS.ollamaModel;
  try {
    const res = await chrome.runtime.sendMessage({
      type: "yqn-proxy-fetch",
      url: `${baseUrl}/api/tags`,
      options: { method: "GET" },
    });
    if (!res?.ok) {
      if (showStatus && status) {
        status.textContent = res?.status === 403
          ? "✗ 403 — set OLLAMA_ORIGINS=chrome-extension://* & restart Ollama"
          : `✗ ${res?.errorText || res?.error || `HTTP ${res?.status || "unreachable"}`}`;
        status.className = "keystatus err";
      }
      return [];
    }
    const models = Array.isArray(res.body?.models)
      ? res.body.models
          .filter((m) => m && typeof m.name === "string" && m.name.trim())
          .map((m) => ({
            name: m.name.trim(),
            sizeLabel: typeof m.details?.parameter_size === "string" ? m.details.parameter_size.trim() : "",
          }))
      : [];
    if (models.length) {
      select.replaceChildren();
      for (const m of models) {
        const opt = document.createElement("option");
        opt.value = m.name;
        opt.textContent = m.sizeLabel ? `${m.name} (${m.sizeLabel})` : m.name;
        select.appendChild(opt);
      }
      let nextVal = currentVal;
      if (!models.some((m) => m.name === currentVal)) {
        nextVal = models[0].name;
        await chrome.storage.sync.set({ ollamaModel: nextVal });
      }
      select.value = nextVal;
      if (showStatus && status) {
        status.textContent = `✓ ${models.length} local model${models.length === 1 ? "" : "s"} found`;
        status.className = "keystatus ok";
      }
    } else if (showStatus && status) {
      status.textContent = "✗ No models installed (run: ollama pull qwen2.5:14b)";
      status.className = "keystatus err";
    }
    return models;
  } catch (e) {
    if (showStatus && status) {
      status.textContent = "✗ " + ((e && e.message) || "Cannot reach Ollama");
      status.className = "keystatus err";
    }
    return [];
  }
}

chrome.storage.sync.get(DEFAULTS, (settings) => {
  const hint = document.getElementById("presetHint");
  const showPreset = (id) => {
    if (hint) hint.textContent = (YqnControls.presets[id]?.description || "") +
      " Defaults apply unless a channel has saved settings. Presets keep your AI switches unchanged.";
  };
  const syncSelectValue = (input, val) => {
    if (input.tagName === "SELECT" && val !== "" && val != null && ![...input.options].some((o) => o.value === String(val))) {
      const opt = document.createElement("option");
      opt.value = String(val);
      opt.textContent = input.id === "normalSpeed" || input.id === "speedRate" ? `${val}×` : String(val);
      input.appendChild(opt);
    }
    input.value = val;
  };
  applyPopupSettings = (patch) => {
    for (const [k, v] of Object.entries(patch)) {
      settings[k] = v;
      const input = document.getElementById(k);
      if (input) { if (VALUE_FIELDS[k]) syncSelectValue(input, v); else input.checked = !!v; }
    }
    syncProviderVisibility(settings.aiProvider);
    showPreset(settings.cutPreset);
    renderCostWarning(settings);
  };
  syncProviderVisibility(settings.aiProvider);
  if (settings.aiProvider === "ollama") void loadOllamaModels({ showStatus: false });
  showPreset(settings.cutPreset);
  const save = (key, value) => {
    const patch = key === "cutPreset" ? YqnControls.presetPatch(value) :
      { [key]: value, ...(YqnControls.presetKeys.includes(key) ? {cutPreset:"custom"} : {}) };
    applyPopupSettings(patch);
    chrome.storage.sync.set(patch);
  };
  for (const key of Object.keys(DEFAULTS)) {
    const el = document.getElementById(key);
    if (!el) continue;

    if (VALUE_FIELDS[key]) {
      syncSelectValue(el, settings[key]);
      el.addEventListener("change", () => {
        // Zero is a legitimate value (e.g. minCutMinutes 0 = disabled), so
        // only fall back to the default on empty/invalid input.
        let val =
          VALUE_FIELDS[key] === "number"
            ? el.value === "" || isNaN(+el.value)
              ? DEFAULTS[key]
              : +el.value
            : el.value.trim();
        if (VALUE_FIELDS[key] === "number") {
          if (el.min !== "" && el.min != null) val = Math.max(Number(el.min), val);
          if (el.max !== "" && el.max != null) val = Math.min(Number(el.max), val);
          el.value = val;
        }
        if (key === "ollamaUrl") {
          val = YqnToolsModel.normalizeOllamaUrl(val);
          el.value = val;
        }
        save(key, val);
        if (key === "aiProvider" && val === "ollama") void loadOllamaModels({ showStatus: false });
        if (key === "ollamaUrl") void loadOllamaModels({ showStatus: true });
      });
    } else {
      el.checked = !!settings[key];
      el.addEventListener("change", () => {
        save(key, el.checked);
      });
    }
  }
  renderCostWarning(settings);
  document.getElementById("useCheapModel")?.addEventListener("click", () => save("aiModel", "claude-haiku-5-5"));
});

/* ---------- API key tests ----------
 * One minimal real call per service — the cheapest request that still
 * exercises auth. 401 means the key itself is bad; getting past auth (even
 * to a rate limit or validation error) proves the key is real. Runs from
 * the popup, where host_permissions allow these calls directly.
 */
function setupKeyTest(testId, inputId, statusId, call) {
  const btn = document.getElementById(testId);
  const input = document.getElementById(inputId);
  const status = document.getElementById(statusId);
  if (!btn || !input || !status) return;
  btn.addEventListener("click", async () => {
    const key = input.value.trim();
    if (!key) {
      status.textContent = "Enter a key first";
      status.className = "keystatus err";
      return;
    }
    status.textContent = "Testing…";
    status.className = "keystatus";
    btn.disabled = true;
    try {
      status.textContent = await call(key);
      status.className = "keystatus ok";
    } catch (e) {
      status.textContent = "✗ " + (e && e.message ? e.message : "request failed");
      status.className = "keystatus err";
    } finally {
      btn.disabled = false;
    }
  });
}

setupKeyTest("testAnthropicKey", "anthropicKey", "anthropicKeyStatus", async (key) => {
  const res = await YqnAI.request("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({
      model: document.getElementById("aiModel").value || DEFAULTS.aiModel,
      max_tokens: 1,
      messages: [{ role: "user", content: "hi" }],
    }),
  }, "key-test");
  refreshUsage();
  if (res.ok) return "✓ Key works";
  if (res.status === 401) throw new Error("Invalid key (401)");
  throw new Error(`Test did not succeed (HTTP ${res.status}); check the selected model and account, then retry`);
});

setupKeyTest("testTypesafeKey", "typesafeKey", "typesafeKeyStatus", async (key) => {
  const res = await YqnAI.request("https://api.typesafe.ai/v1/systemone", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + key,
    },
    body: JSON.stringify({
      state: "The sky is blue.",
      model: "jev-latest",
      questions: { ok: { type: "noul", instructions: "The sky is blue" } },
    }),
  }, "key-test");
  refreshUsage();
  if (res.ok) return "✓ Key works";
  if (res.status === 401) throw new Error("Invalid key (401)");
  throw new Error(`Test did not succeed (HTTP ${res.status}); retry when the service is available`);
});

document.getElementById("refreshOllamaModels")?.addEventListener("click", () => {
  void loadOllamaModels({ showStatus: true });
});

document.getElementById("testOllama")?.addEventListener("click", async () => {
  const btn = document.getElementById("testOllama");
  const status = document.getElementById("ollamaStatus");
  if (!btn || !status) return;
  status.textContent = "Testing…";
  status.className = "keystatus";
  btn.disabled = true;
  try {
    await loadOllamaModels({ showStatus: false });
    const baseUrl = YqnToolsModel.normalizeOllamaUrl(document.getElementById("ollamaUrl")?.value);
    const modelName = document.getElementById("ollamaModel")?.value || DEFAULTS.ollamaModel;
    const chatUrl = `${baseUrl}/api/chat`;
    const res = await YqnAI.request(
      chatUrl,
      {
        method: "POST",
        body: JSON.stringify({ model: `ollama:${modelName}`, max_tokens: 16 }),
      },
      "key-test",
      async () => {
        const r = await chrome.runtime.sendMessage({
          type: "yqn-ollama-chat",
          url: chatUrl,
          timeoutMs: 30000,
          body: {
            model: modelName,
            stream: true,
            format: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false },
            options: { num_ctx: 2048, num_predict: 16, temperature: 0 },
            messages: [{ role: "user", content: 'Return {"ok":true}' }],
          },
        });
        return { ok: !!r?.ok, status: Number(r?.status) || 0, body: r?.body || null, error: r?.error || "", errorText: r?.errorText || "" };
      }
    );
    refreshUsage();
    if (res.ok) {
      status.textContent = `✓ Ollama ready (${modelName})`;
      status.className = "keystatus ok";
    } else if (res.status === 403) {
      throw new Error("403 — set OLLAMA_ORIGINS=chrome-extension://* & restart Ollama");
    } else if (res.status === 404) {
      throw new Error(`Model "${modelName}" not found (ollama pull ${modelName})`);
    } else {
      throw new Error(res.errorText || res.error || `HTTP ${res.status || "unreachable"}`);
    }
  } catch (e) {
    status.textContent = "✗ " + ((e && e.message) || "Cannot reach Ollama");
    status.className = "keystatus err";
  } finally {
    btn.disabled = false;
  }
});

async function refreshUsage() {
  const target=document.getElementById('aiUsage');
  try {const u=await YqnAI.usage('key-test');target.textContent='Today: $'+u.today.usd.toFixed(4)+(u.today.unpriced?' + unpriced calls':'')+' · '+u.today.calls+' calls · '+u.today.uncertain+' estimated/pending. Usage shown for this extension only.';}
  catch {target.textContent='Usage unavailable. Reopen the popup to retry.';}
}
document.getElementById('refreshUsage').addEventListener('click',refreshUsage);
refreshUsage();

async function refreshPreparation(){
  const target=document.getElementById('preparationStatus');
  try{const r=await chrome.runtime.sendMessage({type:'yqn-prepare-status'});target.textContent=r.message||'Not started';}catch{target.textContent='Preparation unavailable; reload the extension.';}
}
for(const [id,type] of [['prepareNow','yqn-prepare-start'],['prepareStop','yqn-prepare-stop']]){
  document.getElementById(id).addEventListener('click',async()=>{
    try{const r=await chrome.runtime.sendMessage({type});if(!r?.ok){document.getElementById('preparationStatus').textContent=r?.error||'Preparation unavailable';return;}await refreshPreparation();}catch{document.getElementById('preparationStatus').textContent='Preparation unavailable';}
  });
}
function formatSavedDuration(sec) {
  const s = Math.max(0, Math.round(+sec || 0));
  if (s < 60) return `${s}s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return rem > 0 && m < 10 ? `${m}m ${rem}s` : `${m}m`;
}

async function refreshTimeSaved() {
  const todayEl = document.getElementById("savedToday");
  const weekEl = document.getElementById("savedWeek");
  const totalEl = document.getElementById("savedTotal");
  const breakdownEl = document.getElementById("savedBreakdown");
  if (!todayEl || !weekEl || !totalEl || !breakdownEl) return;
  try {
    const store = await chrome.storage.local.get("yqnLifetimeSavingsV1");
    const s = YqnControls.summarizeLifetimeSavings(store?.yqnLifetimeSavingsV1);
    todayEl.textContent = formatSavedDuration(s.todaySec);
    weekEl.textContent = formatSavedDuration(s.weekSec);
    totalEl.textContent = formatSavedDuration(s.allTimeSec);
    if (s.allTimeSec >= 1) {
      const parts = [];
      if (s.breakdown.skip >= 1) parts.push(`Skips ${formatSavedDuration(s.breakdown.skip)}`);
      if (s.breakdown.speed >= 1) parts.push(`Speed-ups ${formatSavedDuration(s.breakdown.speed)}`);
      if (s.breakdown.pace >= 1) parts.push(`Normal speed ${formatSavedDuration(s.breakdown.pace)}`);
      if (s.breakdown.silence >= 1) parts.push(`Dead air ${formatSavedDuration(s.breakdown.silence)}`);
      if (s.breakdown.reel >= 1) parts.push(`TL;DR ${formatSavedDuration(s.breakdown.reel)}`);
      if (s.videosCount > 0) parts.push(`${s.videosCount} video${s.videosCount === 1 ? "" : "s"}`);
      breakdownEl.textContent = parts.join(" · ");
    } else {
      breakdownEl.textContent = "Watch videos with Auto-Cut, faster normal speed, or TL;DR to track time saved.";
    }
  } catch {
    breakdownEl.textContent = "Time saved unavailable.";
  }
}

const resetSavedBtn = document.getElementById("resetTimeSaved");
resetSavedBtn?.addEventListener("click", () => {
  chrome.storage.local.remove("yqnLifetimeSavingsV1", () => {
    void refreshTimeSaved();
    resetSavedBtn.textContent = "Cleared ✓";
    setTimeout(() => { resetSavedBtn.textContent = "Reset"; }, 1400);
  });
});

chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==='local'&&changes.yqnPreparationV1)void refreshPreparation();
  if(area==='local'&&('yqnLifetimeSavingsV1' in changes))void refreshTimeSaved();
});
void refreshPreparation();
void refreshTimeSaved();

const UPDATE_STORAGE_KEY = "yqnUpdateStatusV1";
const UPDATE_TTL_MS = 12 * 60 * 60 * 1000;
const currentExtVersion = chrome.runtime?.getManifest?.()?.version || "1.52.0";
const extVersionEl = document.getElementById("extVersion");
if (extVersionEl) extVersionEl.textContent = `v${currentExtVersion}`;

function renderUpdateBanner(info) {
  const banner = document.getElementById("updateBanner");
  const titleEl = document.getElementById("updateTitle");
  const summaryEl = document.getElementById("updateSummary");
  const dlLink = document.getElementById("updateDownloadLink");
  const notesLink = document.getElementById("updateNotesLink");
  if (!banner || !titleEl || !dlLink || !notesLink) return;
  const active = !!(
    info &&
    info.latestVersion &&
    YqnToolsModel.compareSemver(info.latestVersion, currentExtVersion) > 0
  );
  banner.hidden = !active;
  try {
    chrome.action?.setBadgeText?.({ text: active ? "↑" : "" });
    if (active) chrome.action?.setBadgeBackgroundColor?.({ color: "#0a8f3c" });
  } catch {}
  if (!active) return;
  titleEl.textContent = `⬆ Update v${info.latestVersion} available`;
  if (summaryEl) {
    summaryEl.textContent = info.summary || "";
    summaryEl.hidden = !info.summary;
  }
  dlLink.href = info.zipUrl || `https://github.com/${YqnToolsModel.GITHUB_REPO}/releases/latest`;
  notesLink.href = info.releaseUrl || `https://github.com/${YqnToolsModel.GITHUB_REPO}/releases/latest`;
}

async function checkExtensionUpdate({ force = false } = {}) {
  try {
    const stored = await chrome.storage.local.get(UPDATE_STORAGE_KEY);
    const cached = stored?.[UPDATE_STORAGE_KEY];
    if (cached && typeof cached === "object") {
      renderUpdateBanner(cached);
      if (!force && Number.isFinite(cached.checkedAt) && Date.now() - cached.checkedAt < UPDATE_TTL_MS) {
        return cached;
      }
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(`https://api.github.com/repos/${YqnToolsModel.GITHUB_REPO}/releases/latest`, {
        headers: { accept: "application/vnd.github+json" },
        signal: controller.signal,
      });
      if (res.status === 404) {
        const empty = { valid: false, hasUpdate: false, currentVersion: currentExtVersion, latestVersion: "", checkedAt: Date.now() };
        await chrome.storage.local.set({ [UPDATE_STORAGE_KEY]: empty });
        renderUpdateBanner(empty);
        return empty;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const parsed = YqnToolsModel.parseReleaseUpdate(json, currentExtVersion, YqnToolsModel.GITHUB_REPO);
      const next = { ...parsed, checkedAt: Date.now() };
      await chrome.storage.local.set({ [UPDATE_STORAGE_KEY]: next });
      renderUpdateBanner(next);
      return next;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

const checkUpdatesBtn = document.getElementById("checkUpdatesBtn");
checkUpdatesBtn?.addEventListener("click", async () => {
  checkUpdatesBtn.disabled = true;
  checkUpdatesBtn.textContent = "Checking…";
  const info = await checkExtensionUpdate({ force: true });
  checkUpdatesBtn.disabled = false;
  if (!info) {
    checkUpdatesBtn.textContent = "Offline";
  } else if (info.latestVersion && YqnToolsModel.compareSemver(info.latestVersion, currentExtVersion) > 0) {
    checkUpdatesBtn.textContent = `v${info.latestVersion} ready`;
  } else {
    checkUpdatesBtn.textContent = "Up to date ✓";
  }
  setTimeout(() => {
    if (checkUpdatesBtn) checkUpdatesBtn.textContent = "Check updates";
  }, 2200);
});
void checkExtensionUpdate({ force: false });

document.getElementById("openExtensionsBtn")?.addEventListener("click", () => {
  try {
    chrome.tabs.create({ url: "chrome://extensions" });
  } catch {}
});

document.getElementById("openShortcuts")?.addEventListener("click", () => {
  try {
    chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
  } catch {}
});

document.getElementById("exportBackup")?.addEventListener("click", async () => {
  const status = document.getElementById("backupStatus");
  try {
    const [syncStore, localStore] = await Promise.all([
      chrome.storage.sync.get(DEFAULTS),
      chrome.storage.local.get(null),
    ]);
    const backup = YqnToolsModel.buildBackup(syncStore, localStore, DEFAULTS);
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `youtube-quick-nav-backup-${YqnToolsModel.day()}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    if (status) status.textContent = "Backup exported (API keys excluded).";
  } catch (e) {
    if (status) status.textContent = (e && e.message) || "Could not export backup.";
  }
});

const importBtn = document.getElementById("importBackup");
const importFile = document.getElementById("importBackupFile");
importBtn?.addEventListener("click", () => importFile?.click());
importFile?.addEventListener("change", async () => {
  const file = importFile.files && importFile.files[0];
  importFile.value = "";
  if (!file) return;
  const status = document.getElementById("backupStatus");
  try {
    const raw = await file.text();
    const parsed = YqnToolsModel.parseBackup(raw, DEFAULTS);
    if (Object.keys(parsed.syncPatch).length) await chrome.storage.sync.set(parsed.syncPatch);
    if (Object.keys(parsed.localPatch).length) await chrome.storage.local.set(parsed.localPatch);
    applyPopupSettings?.(parsed.syncPatch);
    void refreshTimeSaved();
    const s = parsed.summary;
    if (status) {
      status.textContent = `Restored ${s.settingsCount} settings, ${s.channelsCount} channels, ${s.videosEditedCount} video overrides and ${s.notesCount} notes.`;
    }
  } catch (e) {
    if (status) status.textContent = (e && e.message) || "Could not import backup.";
  }
});
