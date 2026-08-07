const manageState = {
  settings: null,
  settingsInitialized: false,
  exports: [],
  selectedExportId: "",
  playlists: [],
  uploadQueue: [],
  queueRunning: false,
  queueCursor: -1,
  activeQueueId: "",
  currentJobId: "",
  jobPoller: null,
  oauthPoller: null,
  jobPollToken: 0,
  oauthPollToken: 0,
};

const POLL_INTERVAL_MS = 500;
const OAUTH_POLL_INTERVAL_MS = 3000;
const UPLOAD_STEP_ORDER = ["prepare", "upload", "finalize", "ready"];

const elements = {
  connectionBadge: document.getElementById("connectionBadge"),
  geminiApiKey: document.getElementById("geminiApiKey"),
  geminiModel: document.getElementById("geminiModel"),
  youtubeApiKey: document.getElementById("youtubeApiKey"),
  googleClientId: document.getElementById("googleClientId"),
  googleClientSecret: document.getElementById("googleClientSecret"),
  saveCredentials: document.getElementById("saveCredentials"),
  connectGoogle: document.getElementById("connectGoogle"),
  disconnectGoogle: document.getElementById("disconnectGoogle"),
  refreshPlaylists: document.getElementById("refreshPlaylists"),
  channelTitle: document.getElementById("channelTitle"),
  channelMeta: document.getElementById("channelMeta"),
  refreshExports: document.getElementById("refreshExports"),
  exportsEmpty: document.getElementById("exportsEmpty"),
  exportsList: document.getElementById("exportsList"),
  selectedExportChip: document.getElementById("selectedExportChip"),
  selectedExportTitle: document.getElementById("selectedExportTitle"),
  selectedExportRange: document.getElementById("selectedExportRange"),
  selectedExportFormat: document.getElementById("selectedExportFormat"),
  selectedExportOrientation: document.getElementById("selectedExportOrientation"),
  geminiBrief: document.getElementById("geminiBrief"),
  generateMetadata: document.getElementById("generateMetadata"),
  uploadTitle: document.getElementById("uploadTitle"),
  uploadDescription: document.getElementById("uploadDescription"),
  uploadTags: document.getElementById("uploadTags"),
  privacyStatus: document.getElementById("privacyStatus"),
  categoryId: document.getElementById("categoryId"),
  playlistId: document.getElementById("playlistId"),
  defaultLanguage: document.getElementById("defaultLanguage"),
  publishAt: document.getElementById("publishAt"),
  recordingDate: document.getElementById("recordingDate"),
  licenseValue: document.getElementById("licenseValue"),
  notifySubscribers: document.getElementById("notifySubscribers"),
  embeddable: document.getElementById("embeddable"),
  publicStatsViewable: document.getElementById("publicStatsViewable"),
  madeForKids: document.getElementById("madeForKids"),
  containsSyntheticMedia: document.getElementById("containsSyntheticMedia"),
  autoOpenDownloads: document.getElementById("autoOpenDownloads"),
  continueQueueOnError: document.getElementById("continueQueueOnError"),
  defaultLibraryQuality: document.getElementById("defaultLibraryQuality"),
  defaultMp4Quality: document.getElementById("defaultMp4Quality"),
  defaultMp3Quality: document.getElementById("defaultMp3Quality"),
  defaultCanvasPreset: document.getElementById("defaultCanvasPreset"),
  defaultUploadPrivacy: document.getElementById("defaultUploadPrivacy"),
  defaultUploadLanguage: document.getElementById("defaultUploadLanguage"),
  saveStudioDefaults: document.getElementById("saveStudioDefaults"),
  addUploadQueue: document.getElementById("addUploadQueue"),
  uploadQueueCount: document.getElementById("uploadQueueCount"),
  uploadQueueEmpty: document.getElementById("uploadQueueEmpty"),
  uploadQueueList: document.getElementById("uploadQueueList"),
  startUploadQueue: document.getElementById("startUploadQueue"),
  clearUploadQueue: document.getElementById("clearUploadQueue"),
  uploadQueueStatus: document.getElementById("uploadQueueStatus"),
  uploadProgressBox: document.getElementById("uploadProgressBox"),
  uploadProgressStage: document.getElementById("uploadProgressStage"),
  uploadProgressPercent: document.getElementById("uploadProgressPercent"),
  uploadProgressFill: document.getElementById("uploadProgressFill"),
  uploadProgressDetail: document.getElementById("uploadProgressDetail"),
  uploadProgressSteps: Array.from(document.querySelectorAll("#uploadProgressSteps .progress-step")),
  uploadedVideoLink: document.getElementById("uploadedVideoLink"),
  manageStatus: document.getElementById("manageStatus"),
};

function setStatus(message, tone = "") {
  elements.manageStatus.textContent = message;
  elements.manageStatus.className = `status-text${tone ? ` ${tone}` : ""}`;
}

function setQueueStatus(message, tone = "") {
  elements.uploadQueueStatus.textContent = message;
  elements.uploadQueueStatus.className = `status-text compact-status${tone ? ` ${tone}` : ""}`;
}

function formatTime(totalSeconds) {
  const safe = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function formatBytes(bytes) {
  const safe = Number(bytes) || 0;
  if (safe < 1024 * 1024) {
    return `${Math.max(1, Math.round(safe / 1024))} KB`;
  }
  if (safe < 1024 * 1024 * 1024) {
    return `${(safe / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(safe / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDateTime(timestamp) {
  if (!timestamp) {
    return "Unknown date";
  }
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(Number(timestamp) * 1000));
}

function buildQueueId() {
  return `upload-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

function shouldContinueQueueOnError() {
  return !manageState.settings || manageState.settings.continue_queue_on_error !== false;
}

function requestedExportId() {
  const params = new URLSearchParams(window.location.search);
  return params.get("export") || "";
}

function normalizeDateTimeLocalInput(value) {
  if (!value) {
    return "";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return date.toISOString();
}

function toDateTimeLocalValue(value) {
  if (!value) {
    return "";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    cache: "no-store",
    ...options,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || "The request could not be completed.");
  }
  return payload;
}

async function requestDesktopSave(url) {
  const payload = await fetchJson(url);
  if (payload.download_url) {
    triggerBrowserDownload(payload.download_url, payload.file_name);
  }
  return payload;
}

function triggerBrowserDownload(url, fileName = "") {
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noreferrer";
  link.hidden = true;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function clearJobPolling() {
  if (manageState.jobPoller != null) {
    window.clearTimeout(manageState.jobPoller);
  }
  manageState.jobPoller = null;
  manageState.jobPollToken += 1;
}

function clearOauthPolling() {
  if (manageState.oauthPoller != null) {
    window.clearTimeout(manageState.oauthPoller);
  }
  manageState.oauthPoller = null;
  manageState.oauthPollToken += 1;
}

function updateProgressSteps(job) {
  elements.uploadProgressSteps.forEach((step) => {
    step.className = "progress-step";
  });

  const currentIndex = UPLOAD_STEP_ORDER.indexOf(job.stage_key);
  elements.uploadProgressSteps.forEach((step, index) => {
    const stepKey = step.dataset.step;
    if (job.status === "complete") {
      step.classList.add("done");
      return;
    }

    if (job.status === "error") {
      if (stepKey === job.stage_key) {
        step.classList.add("error");
      } else if (currentIndex > -1 && index < currentIndex) {
        step.classList.add("done");
      }
      return;
    }

    if (currentIndex > -1 && index < currentIndex) {
      step.classList.add("done");
    } else if (stepKey === job.stage_key) {
      step.classList.add("active");
    }
  });
}

function resetUploadProgressUI() {
  clearJobPolling();
  manageState.currentJobId = "";
  elements.uploadProgressBox.hidden = true;
  elements.uploadProgressStage.textContent = "Idle";
  elements.uploadProgressPercent.textContent = "0%";
  elements.uploadProgressFill.style.width = "0%";
  elements.uploadProgressDetail.textContent = "Progress appears here while the YouTube upload runs.";
  elements.uploadedVideoLink.hidden = true;
  elements.uploadedVideoLink.href = "#";
  elements.uploadProgressSteps.forEach((step) => {
    step.className = "progress-step";
  });
}

function updateUploadProgressUI(job) {
  elements.uploadProgressBox.hidden = false;
  elements.uploadProgressStage.textContent = job.stage_label || "Working";
  elements.uploadProgressPercent.textContent = `${job.progress || 0}%`;
  elements.uploadProgressFill.style.width = `${job.progress || 0}%`;
  elements.uploadProgressDetail.textContent = job.error || job.detail || "Working on the upload...";
  updateProgressSteps(job);

  if (job.result && job.result.url) {
    elements.uploadedVideoLink.hidden = false;
    elements.uploadedVideoLink.href = job.result.url;
  }
}

function renderSettings(payload) {
  manageState.settings = payload;
  elements.geminiApiKey.value = payload.gemini_api_key || "";
  elements.geminiModel.value = payload.gemini_model || "";
  elements.youtubeApiKey.value = payload.youtube_api_key || "";
  elements.googleClientId.value = payload.google_oauth_client_id || "";
  elements.googleClientSecret.value = payload.google_oauth_client_secret || "";
  elements.autoOpenDownloads.checked = payload.auto_open_downloads !== false;
  elements.continueQueueOnError.checked = payload.continue_queue_on_error !== false;
  elements.defaultLibraryQuality.value = payload.default_library_quality || "balanced";
  elements.defaultMp4Quality.value = payload.default_mp4_quality || "balanced";
  elements.defaultMp3Quality.value = payload.default_mp3_quality || "balanced";
  elements.defaultCanvasPreset.value = payload.default_canvas_preset || "source";
  elements.defaultUploadPrivacy.value = payload.default_upload_privacy_status || "private";
  elements.defaultUploadLanguage.value = payload.default_upload_language || "";

  if (!manageState.settingsInitialized) {
    elements.privacyStatus.value = payload.default_upload_privacy_status || "private";
    elements.defaultLanguage.value = payload.default_upload_language || "";
    manageState.settingsInitialized = true;
  }

  const channel = payload.google_channel || {};
  if (payload.google_connected) {
    elements.connectionBadge.textContent = channel.channel_title || "YouTube connected";
    elements.channelTitle.textContent = channel.channel_title || "YouTube account connected";
    const details = [];
    if (channel.channel_id) {
      details.push(`Channel ID ${channel.channel_id}`);
    }
    if (channel.uploads_playlist_id) {
      details.push(`Uploads playlist ${channel.uploads_playlist_id}`);
    }
    elements.channelMeta.textContent = details.join(" | ") || "Google account connected and ready for uploads.";
  } else {
    elements.connectionBadge.textContent = "YouTube not connected";
    elements.channelTitle.textContent = "No YouTube account connected";
    elements.channelMeta.textContent = "Save your OAuth credentials, then connect the app to your channel.";
  }

  elements.disconnectGoogle.disabled = !payload.google_connected;
  elements.refreshPlaylists.disabled = !payload.google_connected;
}

function renderPlaylistOptions(selectedValue = elements.playlistId.value) {
  const current = new Set((manageState.playlists || []).map((item) => item.id));
  elements.playlistId.innerHTML = "";

  const noneOption = document.createElement("option");
  noneOption.value = "";
  noneOption.textContent = "Do not add to playlist";
  elements.playlistId.appendChild(noneOption);

  manageState.playlists.forEach((playlist) => {
    const option = document.createElement("option");
    option.value = playlist.id;
    option.textContent = `${playlist.title} (${playlist.video_count})`;
    elements.playlistId.appendChild(option);
  });

  elements.playlistId.value = current.has(selectedValue) ? selectedValue : "";
}

function getSelectedExport() {
  return manageState.exports.find((item) => item.export_id === manageState.selectedExportId) || null;
}

function suggestTitle(item) {
  const base = `${item.source_title || "Untitled clip"} (${formatTime(item.start || 0)}-${formatTime(item.end || 0)})`;
  return base.slice(0, 100);
}

function suggestDescription(item) {
  const lines = [
    item.source_title ? `Source: ${item.source_title}` : "",
    item.source_uploader ? `Channel: ${item.source_uploader}` : "",
    `Clip range: ${formatTime(item.start || 0)} to ${formatTime(item.end || 0)}`,
    item.source_url ? `Original video: ${item.source_url}` : "",
  ].filter(Boolean);
  return lines.join("\n");
}

function selectExport(exportId) {
  manageState.selectedExportId = exportId;
  const item = getSelectedExport();

  if (!item) {
    elements.selectedExportChip.textContent = "No clip selected";
    elements.selectedExportTitle.textContent = "Select an exported clip";
    elements.selectedExportRange.textContent = "00:00 to 00:00";
    elements.selectedExportFormat.textContent = "-";
    elements.selectedExportOrientation.textContent = "Upload type depends on the final rendered aspect ratio and duration.";
    renderExports();
    renderUploadQueue();
    return;
  }

  const renderProfile = item.render_profile || {};
  elements.selectedExportChip.textContent = item.mode === "offline" ? "Offline export selected" : "Quick cut export selected";
  elements.selectedExportTitle.textContent = item.source_title || item.file_name || "Selected clip";
  elements.selectedExportRange.textContent = `${formatTime(item.start || 0)} to ${formatTime(item.end || 0)}`;
  elements.selectedExportFormat.textContent = `${String(item.format || "").toUpperCase()} | ${item.quality_label || item.quality || ""}`.trim();
  if (renderProfile.shorts_candidate === true) {
    elements.selectedExportOrientation.textContent = `${renderProfile.canvas_label || "Portrait export"} | Shorts candidate`;
  } else if (renderProfile.shorts_candidate === false) {
    elements.selectedExportOrientation.textContent = `${renderProfile.canvas_label || "Rendered export"} | Standard video because the clip is too long for Shorts`;
  } else if (renderProfile.canvas_label) {
    elements.selectedExportOrientation.textContent = `${renderProfile.canvas_label} | YouTube decides from the final rendered aspect ratio`;
  } else {
    elements.selectedExportOrientation.textContent = "Original aspect export | YouTube decides from the final rendered aspect ratio";
  }

  if (!elements.uploadTitle.value.trim()) {
    elements.uploadTitle.value = suggestTitle(item);
  }
  if (!elements.uploadDescription.value.trim()) {
    elements.uploadDescription.value = suggestDescription(item);
  }

  renderExports();
  renderUploadQueue();
}

function renderExports() {
  elements.exportsList.innerHTML = "";
  elements.exportsEmpty.hidden = manageState.exports.length > 0;
  elements.exportsList.hidden = manageState.exports.length === 0;

  manageState.exports.forEach((item) => {
    const card = document.createElement("article");
    card.className = `library-card${manageState.selectedExportId === item.export_id ? " active" : ""}`;

    const mainButton = document.createElement("button");
    mainButton.type = "button";
    mainButton.className = "library-card-main";
    mainButton.disabled = manageState.queueRunning;
    mainButton.addEventListener("click", () => {
      selectExport(item.export_id);
    });

    const title = document.createElement("strong");
    title.textContent = item.source_title || item.file_name || "Untitled clip";
    const subtitle = document.createElement("span");
    subtitle.textContent = `${formatTime(item.start || 0)} to ${formatTime(item.end || 0)} | ${String(item.format || "").toUpperCase()} | ${item.quality_label || item.quality || ""}`;
    const meta = document.createElement("small");
    meta.textContent = `${item.source_uploader || "Unknown channel"} | ${formatBytes(item.file_size || 0)} | ${formatDateTime(item.created_at)}`;
    mainButton.append(title, subtitle, meta);

    if (item.last_upload) {
      const uploadMeta = document.createElement("small");
      uploadMeta.textContent = `Last upload: ${item.last_upload.privacy_status || "private"} | ${formatDateTime(item.last_upload.uploaded_at)}`;
      mainButton.append(uploadMeta);
    }

    const actions = document.createElement("div");
    actions.className = "library-card-actions";

    const selectButton = document.createElement("button");
    selectButton.type = "button";
    selectButton.className = "ghost-button compact-button";
    selectButton.textContent = "Select";
    selectButton.disabled = manageState.queueRunning;
    selectButton.addEventListener("click", () => {
      selectExport(item.export_id);
    });

    const downloadButton = document.createElement("button");
    downloadButton.type = "button";
    downloadButton.className = "ghost-button compact-button";
    downloadButton.textContent = "Download";
    downloadButton.disabled = manageState.queueRunning;
    downloadButton.addEventListener("click", () => {
      void requestDesktopSave(`/api/exports/${item.export_id}/download`)
        .then((payload) => {
          setStatus(payload.download_url ? "Download started for the selected export." : "Opening the save dialog for the selected export.", "success");
        })
        .catch((error) => {
          setStatus(error.message, "error");
        });
    });

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "ghost-button danger-button compact-button";
    deleteButton.textContent = "Delete";
    deleteButton.disabled = manageState.queueRunning;
    deleteButton.addEventListener("click", () => {
      void deleteExport(item.export_id);
    });

    actions.append(selectButton, downloadButton, deleteButton);
    card.append(mainButton, actions);
    elements.exportsList.appendChild(card);
  });
}

function readUploadForm() {
  return {
    export_id: manageState.selectedExportId,
    title: elements.uploadTitle.value.trim(),
    description: elements.uploadDescription.value.trim(),
    tags: elements.uploadTags.value.trim(),
    privacy_status: elements.privacyStatus.value,
    category_id: elements.categoryId.value,
    playlist_id: elements.playlistId.value,
    default_language: elements.defaultLanguage.value.trim(),
    publish_at: normalizeDateTimeLocalInput(elements.publishAt.value),
    recording_date: elements.recordingDate.value,
    license: elements.licenseValue.value,
    notify_subscribers: elements.notifySubscribers.checked,
    embeddable: elements.embeddable.checked,
    public_stats_viewable: elements.publicStatsViewable.checked,
    made_for_kids: elements.madeForKids.checked,
    contains_synthetic_media: elements.containsSyntheticMedia.checked,
  };
}

function populateUploadForm(payload) {
  elements.uploadTitle.value = payload.title || "";
  elements.uploadDescription.value = payload.description || "";
  elements.uploadTags.value = Array.isArray(payload.tags) ? payload.tags.join(", ") : (payload.tags || "");
  elements.privacyStatus.value = payload.privacy_status || "private";
  elements.categoryId.value = payload.category_id || "22";
  elements.playlistId.value = payload.playlist_id || "";
  elements.defaultLanguage.value = payload.default_language || "";
  elements.publishAt.value = toDateTimeLocalValue(payload.publish_at || "");
  elements.recordingDate.value = payload.recording_date || "";
  elements.licenseValue.value = payload.license || "youtube";
  elements.notifySubscribers.checked = Boolean(payload.notify_subscribers);
  elements.embeddable.checked = Boolean(payload.embeddable);
  elements.publicStatsViewable.checked = Boolean(payload.public_stats_viewable);
  elements.madeForKids.checked = Boolean(payload.made_for_kids);
  elements.containsSyntheticMedia.checked = Boolean(payload.contains_synthetic_media);
}

function renderUploadQueue() {
  elements.uploadQueueList.innerHTML = "";
  elements.uploadQueueCount.textContent = `${manageState.uploadQueue.length} queued`;
  elements.uploadQueueEmpty.hidden = manageState.uploadQueue.length > 0;
  elements.uploadQueueList.hidden = manageState.uploadQueue.length === 0;

  manageState.uploadQueue.forEach((item, index) => {
    const card = document.createElement("article");
    card.className = `marker-card${item.id === manageState.activeQueueId ? " active" : ""}`;

    const info = document.createElement("div");
    info.className = "marker-card-info";

    const title = document.createElement("strong");
    title.textContent = item.payload.title || `Upload ${index + 1}`;
    const meta = document.createElement("span");
    meta.textContent = `${item.exportTitle} | ${item.exportRange}`;
    const detail = document.createElement("small");
    const statusText = item.status === "done"
      ? "Uploaded"
      : item.status === "running"
        ? "Uploading now"
        : item.status === "error"
          ? item.error || "Failed"
          : "Queued";
    detail.textContent = `${item.payload.privacy_status || "private"} | ${statusText}`;
    info.append(title, meta, detail);

    const actions = document.createElement("div");
    actions.className = "marker-card-actions";

    const loadButton = document.createElement("button");
    loadButton.type = "button";
    loadButton.className = "ghost-button compact-button";
    loadButton.textContent = "Load";
    loadButton.disabled = manageState.queueRunning;
    loadButton.addEventListener("click", () => {
      selectExport(item.exportId);
      populateUploadForm(item.payload);
    });

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "ghost-button danger-button compact-button";
    removeButton.textContent = "Remove";
    removeButton.disabled = manageState.queueRunning;
    removeButton.addEventListener("click", () => {
      manageState.uploadQueue = manageState.uploadQueue.filter((entry) => entry.id !== item.id);
      renderUploadQueue();
    });

    actions.append(loadButton, removeButton);

    if (item.result && item.result.url) {
      const openButton = document.createElement("a");
      openButton.className = "ghost-button compact-button";
      openButton.href = item.result.url;
      openButton.target = "_blank";
      openButton.rel = "noreferrer";
      openButton.textContent = "Open";
      actions.append(openButton);
    }

    card.append(info, actions);
    elements.uploadQueueList.appendChild(card);
  });

  elements.startUploadQueue.disabled = manageState.uploadQueue.length === 0 || manageState.queueRunning;
  elements.clearUploadQueue.disabled = manageState.uploadQueue.length === 0 || manageState.queueRunning;
  elements.addUploadQueue.disabled = !manageState.selectedExportId || manageState.queueRunning;
}

async function deleteExport(exportId) {
  try {
    await fetchJson(`/api/exports/${exportId}`, { method: "DELETE" });
    manageState.uploadQueue = manageState.uploadQueue.filter((item) => item.exportId !== exportId);
    if (manageState.selectedExportId === exportId) {
      manageState.selectedExportId = "";
    }
    setStatus("Export deleted from the local library.", "success");
    await loadExports();
    renderUploadQueue();
  } catch (error) {
    setStatus(error.message, "error");
  }
}

async function loadSettings() {
  try {
    const payload = await fetchJson("/api/settings");
    renderSettings(payload);
    if (payload.google_connected) {
      await refreshPlaylists();
    } else {
      manageState.playlists = [];
      renderPlaylistOptions("");
    }
  } catch (error) {
    setStatus(error.message, "error");
  }
}

async function saveCredentials(silent = false) {
  const payload = {
    gemini_api_key: elements.geminiApiKey.value.trim(),
    gemini_model: elements.geminiModel.value.trim(),
    youtube_api_key: elements.youtubeApiKey.value.trim(),
    google_oauth_client_id: elements.googleClientId.value.trim(),
    google_oauth_client_secret: elements.googleClientSecret.value.trim(),
  };

  const response = await fetchJson("/api/settings", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  renderSettings(response);
  if (!silent) {
    setStatus("Credentials saved locally.", "success");
  }
  return response;
}

async function saveStudioDefaults() {
  const payload = {
    auto_open_downloads: elements.autoOpenDownloads.checked,
    continue_queue_on_error: elements.continueQueueOnError.checked,
    default_library_quality: elements.defaultLibraryQuality.value,
    default_mp4_quality: elements.defaultMp4Quality.value,
    default_mp3_quality: elements.defaultMp3Quality.value,
    default_canvas_preset: elements.defaultCanvasPreset.value,
    default_upload_privacy_status: elements.defaultUploadPrivacy.value,
    default_upload_language: elements.defaultUploadLanguage.value.trim(),
  };

  const response = await fetchJson("/api/settings", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  renderSettings(response);
  setStatus("Studio defaults saved locally.", "success");
}

async function startOauthPolling() {
  clearOauthPolling();
  const token = manageState.oauthPollToken;

  const tick = async () => {
    try {
      const payload = await fetchJson("/api/oauth/google/status");
      renderSettings(payload);
      if (payload.google_connected) {
        clearOauthPolling();
        setStatus("Google account connected. Refreshing playlists...", "success");
        await refreshPlaylists();
        return;
      }
    } catch {
      return;
    } finally {
      if (token !== manageState.oauthPollToken || manageState.oauthPoller === null) {
        return;
      }
      manageState.oauthPoller = window.setTimeout(tick, OAUTH_POLL_INTERVAL_MS);
    }
  };

  manageState.oauthPoller = 0;
  void tick();
}

async function connectGoogle() {
  try {
    await saveCredentials(true);
    await fetchJson("/api/oauth/google/start", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    setStatus("Google sign-in opened in your browser. Finish the flow, then the app will refresh automatically.", "success");
    await startOauthPolling();
  } catch (error) {
    setStatus(error.message, "error");
  }
}

async function disconnectGoogle() {
  try {
    const payload = await fetchJson("/api/oauth/google/disconnect", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    manageState.playlists = [];
    renderSettings(payload);
    renderPlaylistOptions("");
    setStatus("Google account disconnected from the app.", "success");
  } catch (error) {
    setStatus(error.message, "error");
  }
}

async function refreshPlaylists() {
  try {
    const payload = await fetchJson("/api/youtube/playlists");
    manageState.playlists = payload.items || [];
    renderPlaylistOptions(elements.playlistId.value);
    if (payload.channel) {
      renderSettings({
        ...(manageState.settings || {}),
        google_connected: true,
        google_channel: payload.channel,
      });
    }
    setStatus("Playlists refreshed from YouTube.", "success");
  } catch (error) {
    manageState.playlists = [];
    renderPlaylistOptions("");
    setStatus(error.message, "error");
  }
}

async function loadExports() {
  try {
    const payload = await fetchJson("/api/exports");
    manageState.exports = payload.items || [];
    renderExports();

    if (manageState.exports.length === 0) {
      selectExport("");
      return;
    }

    const queryExportId = requestedExportId();
    const preferredExportId = manageState.exports.some((item) => item.export_id === queryExportId)
      ? queryExportId
      : manageState.selectedExportId;
    const stillExists = manageState.exports.some((item) => item.export_id === preferredExportId);
    selectExport(stillExists ? preferredExportId : manageState.exports[0].export_id);
  } catch (error) {
    setStatus(error.message, "error");
  }
}

async function generateMetadata() {
  if (!manageState.selectedExportId) {
    setStatus("Select an exported clip first.", "error");
    return;
  }

  const brief = elements.geminiBrief.value.trim();
  if (!brief) {
    setStatus("Tell Gemini what the clip is about first.", "error");
    return;
  }

  elements.generateMetadata.disabled = true;
  try {
    const payload = await fetchJson("/api/gemini/metadata", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        export_id: manageState.selectedExportId,
        brief,
      }),
    });
    elements.uploadTitle.value = payload.title || "";
    elements.uploadDescription.value = payload.description || "";
    elements.uploadTags.value = (payload.tags || []).join(", ");
    setStatus(`Metadata generated with ${payload.model || "Gemini"}.`, "success");
  } catch (error) {
    setStatus(error.message, "error");
  } finally {
    elements.generateMetadata.disabled = false;
  }
}

function addUploadQueueItem() {
  const item = getSelectedExport();
  if (!item) {
    setStatus("Select an exported clip first.", "error");
    return;
  }

  const payload = readUploadForm();
  if (!payload.title) {
    setStatus("Add a YouTube title before queueing the upload.", "error");
    return;
  }

  manageState.uploadQueue.push({
    id: buildQueueId(),
    exportId: item.export_id,
    exportTitle: item.source_title || item.file_name || "Selected clip",
    exportRange: `${formatTime(item.start || 0)} to ${formatTime(item.end || 0)}`,
    payload,
    status: "queued",
    error: "",
    result: null,
  });
  renderUploadQueue();
  setQueueStatus("Upload added to the queue.", "success");
}

async function startUploadJob(payload) {
  return fetchJson("/api/upload-jobs", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
}

async function handleQueuedUploadComplete(payload) {
  const item = manageState.uploadQueue.find((entry) => entry.id === manageState.activeQueueId);
  if (item) {
    item.status = "done";
    item.error = "";
    item.result = payload.result || null;
  }
  renderUploadQueue();
  await loadExports();
  await startQueuedUpload(manageState.queueCursor + 1);
}

async function handleQueuedUploadError(payload) {
  const item = manageState.uploadQueue.find((entry) => entry.id === manageState.activeQueueId);
  if (item) {
    item.status = "error";
    item.error = payload.error || payload.detail || "Upload failed.";
  }
  renderUploadQueue();
  if (shouldContinueQueueOnError()) {
    await startQueuedUpload(manageState.queueCursor + 1);
    return;
  }

  manageState.queueRunning = false;
  manageState.queueCursor = -1;
  manageState.activeQueueId = "";
  setQueueStatus("Upload queue stopped after a failed item.", "error");
  setStatus(payload.error || payload.detail || "Upload queue stopped because one item failed.", "error");
  renderUploadQueue();
}

async function pollUploadJob(jobId) {
  try {
    const payload = await fetchJson(`/api/jobs/${jobId}`);
    updateUploadProgressUI(payload);

    if (payload.status === "complete") {
      clearJobPolling();
      if (manageState.queueRunning) {
        await handleQueuedUploadComplete(payload);
      } else {
        setStatus("Upload finished successfully.", "success");
        await loadExports();
      }
      return;
    }

    if (payload.status === "error") {
      clearJobPolling();
      if (manageState.queueRunning) {
        await handleQueuedUploadError(payload);
      } else {
        setStatus(payload.error || payload.detail || "Upload failed.", "error");
      }
    }
  } catch (error) {
    clearJobPolling();
    if (manageState.queueRunning) {
      const item = manageState.uploadQueue.find((entry) => entry.id === manageState.activeQueueId);
      if (item) {
        item.status = "error";
        item.error = error.message;
      }
      renderUploadQueue();
      if (shouldContinueQueueOnError()) {
        await startQueuedUpload(manageState.queueCursor + 1);
      } else {
        manageState.queueRunning = false;
        manageState.queueCursor = -1;
        manageState.activeQueueId = "";
        setQueueStatus("Upload queue stopped after a failed item.", "error");
        setStatus(error.message, "error");
        renderUploadQueue();
      }
      return;
    }

    setStatus(error.message, "error");
  }
}

function startJobPolling(jobId) {
  clearJobPolling();
  const token = manageState.jobPollToken;

  const tick = async () => {
    try {
      await pollUploadJob(jobId);
    } finally {
      if (token !== manageState.jobPollToken || manageState.currentJobId !== jobId || manageState.jobPoller === null) {
        return;
      }
      manageState.jobPoller = window.setTimeout(tick, POLL_INTERVAL_MS);
    }
  };

  manageState.jobPoller = 0;
  void tick();
}

async function startQueuedUpload(index) {
  if (index >= manageState.uploadQueue.length) {
    manageState.queueRunning = false;
    manageState.queueCursor = -1;
    manageState.activeQueueId = "";

    const failedCount = manageState.uploadQueue.filter((item) => item.status === "error").length;
    if (failedCount > 0) {
      setQueueStatus(`Queue finished with ${failedCount} failed upload${failedCount === 1 ? "" : "s"}.`, "error");
      setStatus("Upload queue finished with some failures. Review the queue for details.", "error");
    } else {
      setQueueStatus("All queued uploads finished.", "success");
      setStatus("Queued uploads finished one by one.", "success");
    }
    renderUploadQueue();
    return;
  }

  const item = manageState.uploadQueue[index];
  manageState.queueCursor = index;
  manageState.activeQueueId = item.id;
  item.status = "running";
  item.error = "";
  renderUploadQueue();
  setQueueStatus(`Uploading item ${index + 1} of ${manageState.uploadQueue.length}.`, "");

  try {
    const payload = await startUploadJob(item.payload);
    manageState.currentJobId = payload.job_id;
    updateUploadProgressUI(payload);
    startJobPolling(payload.job_id);
  } catch (error) {
    item.status = "error";
    item.error = error.message;
    renderUploadQueue();
    await startQueuedUpload(index + 1);
  }
}

async function startUploadQueue() {
  if (manageState.uploadQueue.length === 0) {
    setQueueStatus("Add at least one upload first.", "error");
    return;
  }

  manageState.uploadQueue = manageState.uploadQueue.map((item) => ({
    ...item,
    status: "queued",
    error: "",
    result: item.status === "done" ? item.result : null,
  }));
  manageState.queueRunning = true;
  resetUploadProgressUI();
  elements.uploadProgressBox.hidden = false;
  setStatus("Starting the upload queue...", "");
  await startQueuedUpload(0);
}

elements.saveCredentials.addEventListener("click", () => {
  void saveCredentials();
});
elements.saveStudioDefaults.addEventListener("click", () => {
  void saveStudioDefaults();
});
elements.connectGoogle.addEventListener("click", () => {
  void connectGoogle();
});
elements.disconnectGoogle.addEventListener("click", () => {
  void disconnectGoogle();
});
elements.refreshPlaylists.addEventListener("click", () => {
  void refreshPlaylists();
});
elements.refreshExports.addEventListener("click", () => {
  void loadExports();
});
elements.generateMetadata.addEventListener("click", () => {
  void generateMetadata();
});
elements.addUploadQueue.addEventListener("click", addUploadQueueItem);
elements.startUploadQueue.addEventListener("click", () => {
  void startUploadQueue();
});
elements.clearUploadQueue.addEventListener("click", () => {
  if (manageState.queueRunning) {
    return;
  }
  manageState.uploadQueue = [];
  manageState.activeQueueId = "";
  manageState.queueCursor = -1;
  setQueueStatus("");
  renderUploadQueue();
});
window.addEventListener("beforeunload", () => {
  clearJobPolling();
  clearOauthPolling();
});

resetUploadProgressUI();
renderPlaylistOptions("");
renderExports();
renderUploadQueue();
void loadSettings();
void loadExports();
