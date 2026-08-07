const state = {
  videoUrl: "",
  videoId: "",
  duration: 0,
  start: 0,
  end: 0,
  format: "mp4",
  quality: {
    mp4: "balanced",
    mp3: "balanced",
  },
  player: null,
  stopWatcher: null,
  previewTimer: null,
  autoLoadTimer: null,
  loadedInputUrl: "",
  currentJobId: null,
  jobPoller: null,
  jobPollToken: 0,
  autoDownloadedJobId: null,
  settings: null,
  exportRunning: false,
  drag: null,
  markerQueue: [],
  queueRunning: false,
  queueCursor: -1,
  activeQueueMarkerId: "",
};

const STEP_ORDER = ["prepare", "download", "render", "ready"];
const MIN_CLIP_LENGTH = 1;
const POLL_INTERVAL_MS = 350;
const DEFAULT_STUDIO_SETTINGS = {
  auto_open_downloads: true,
  continue_queue_on_error: true,
  default_mp4_quality: "balanced",
  default_mp3_quality: "balanced",
};

const elements = {
  videoUrl: document.getElementById("videoUrl"),
  loadButton: document.getElementById("loadButton"),
  status: document.getElementById("status"),
  emptyState: document.getElementById("emptyState"),
  previewContent: document.getElementById("previewContent"),
  videoTitle: document.getElementById("videoTitle"),
  videoLink: document.getElementById("videoLink"),
  thumbnail: document.getElementById("thumbnail"),
  channelChip: document.getElementById("channelChip"),
  durationChip: document.getElementById("durationChip"),
  metaStrip: document.getElementById("metaStrip"),
  startInput: document.getElementById("startInput"),
  endInput: document.getElementById("endInput"),
  startDisplay: document.getElementById("startDisplay"),
  endDisplay: document.getElementById("endDisplay"),
  lengthDisplay: document.getElementById("lengthDisplay"),
  durationAnchor: document.getElementById("durationAnchor"),
  trimRail: document.getElementById("trimRail"),
  trimWindow: document.getElementById("trimWindow"),
  trimBody: document.getElementById("trimBody"),
  trimStartHint: document.getElementById("trimStartHint"),
  trimEndHint: document.getElementById("trimEndHint"),
  setStartNow: document.getElementById("setStartNow"),
  setEndNow: document.getElementById("setEndNow"),
  previewClip: document.getElementById("previewClip"),
  addMarkerButton: document.getElementById("addMarkerButton"),
  downloadButton: document.getElementById("downloadButton"),
  exportMarkerQueue: document.getElementById("exportMarkerQueue"),
  clearMarkerQueue: document.getElementById("clearMarkerQueue"),
  markerQueueList: document.getElementById("markerQueueList"),
  markerQueueEmpty: document.getElementById("markerQueueEmpty"),
  markerQueueCount: document.getElementById("markerQueueCount"),
  markerQueueStatus: document.getElementById("markerQueueStatus"),
  mp4Option: document.getElementById("mp4Option"),
  mp3Option: document.getElementById("mp3Option"),
  mp4QualityGroup: document.getElementById("mp4QualityGroup"),
  mp3QualityGroup: document.getElementById("mp3QualityGroup"),
  mp4Quality: document.getElementById("mp4Quality"),
  mp3Quality: document.getElementById("mp3Quality"),
  progressBox: document.getElementById("progressBox"),
  progressStage: document.getElementById("progressStage"),
  progressPercent: document.getElementById("progressPercent"),
  progressFill: document.getElementById("progressFill"),
  progressDetail: document.getElementById("progressDetail"),
  progressSteps: Array.from(document.querySelectorAll(".progress-step")),
  downloadReadyLink: document.getElementById("downloadReadyLink"),
};

function setStatus(message, tone = "") {
  elements.status.textContent = message;
  elements.status.className = `status-text${tone ? ` ${tone}` : ""}`;
}

function setQueueStatus(message, tone = "") {
  elements.markerQueueStatus.textContent = message;
  elements.markerQueueStatus.className = `status-text compact-status${tone ? ` ${tone}` : ""}`;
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

function parseTimeInput(value) {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }

  const parts = trimmed.split(":").map((part) => Number(part));
  if (parts.some((part) => Number.isNaN(part))) {
    return null;
  }

  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }

  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }

  return null;
}

function buildMarkerId() {
  return `marker-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

function studioSetting(key) {
  if (state.settings && key in state.settings) {
    return state.settings[key];
  }
  return DEFAULT_STUDIO_SETTINGS[key];
}

function shouldAutoOpenDownloads() {
  return studioSetting("auto_open_downloads") !== false;
}

function shouldContinueQueueOnError() {
  return studioSetting("continue_queue_on_error") !== false;
}

function applyStudioSettings(payload) {
  state.settings = payload || {};
  state.quality.mp4 = payload.default_mp4_quality || DEFAULT_STUDIO_SETTINGS.default_mp4_quality;
  state.quality.mp3 = payload.default_mp3_quality || DEFAULT_STUDIO_SETTINGS.default_mp3_quality;
  syncQualityControls();
}

async function loadStudioSettings() {
  try {
    const response = await fetch("/api/settings", { cache: "no-store" });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload.error || "Could not load studio settings.");
    }
    applyStudioSettings(payload);
  } catch {}
}

function clearJobPolling() {
  if (state.jobPoller != null) {
    window.clearTimeout(state.jobPoller);
  }
  state.jobPoller = null;
  state.jobPollToken += 1;
}

function clearPreviewTimer() {
  if (state.previewTimer) {
    window.clearTimeout(state.previewTimer);
    state.previewTimer = null;
  }
}

function clearAutoLoadTimer() {
  if (state.autoLoadTimer) {
    window.clearTimeout(state.autoLoadTimer);
    state.autoLoadTimer = null;
  }
}

function getSelectedQuality() {
  return state.quality[state.format];
}

function syncQualityControls() {
  elements.mp4QualityGroup.hidden = state.format !== "mp4";
  elements.mp3QualityGroup.hidden = state.format !== "mp3";
  elements.mp4Quality.value = state.quality.mp4;
  elements.mp3Quality.value = state.quality.mp3;
}

function currentSelectionReady() {
  return Boolean(state.videoUrl && state.duration > 0 && state.end - state.start >= MIN_CLIP_LENGTH);
}

function renderMarkerQueue() {
  elements.markerQueueList.innerHTML = "";
  elements.markerQueueCount.textContent = `${state.markerQueue.length} marker${state.markerQueue.length === 1 ? "" : "s"}`;
  elements.markerQueueEmpty.hidden = state.markerQueue.length > 0;
  elements.markerQueueList.hidden = state.markerQueue.length === 0;

  state.markerQueue.forEach((marker, index) => {
    const card = document.createElement("article");
    card.className = `marker-card${marker.id === state.activeQueueMarkerId ? " active" : ""}`;

    const info = document.createElement("div");
    info.className = "marker-card-info";

    const title = document.createElement("strong");
    title.textContent = `Clip ${String(index + 1).padStart(2, "0")}`;
    const meta = document.createElement("span");
    meta.textContent = `${formatTime(marker.start)} to ${formatTime(marker.end)}`;
    const detail = document.createElement("small");
    const statusText = marker.status === "done"
      ? "Ready"
      : marker.status === "running"
        ? "Exporting now"
        : marker.status === "error"
          ? marker.error || "Failed"
          : "Queued";
    detail.textContent = `${formatTime(marker.end - marker.start)} | ${statusText}`;
    info.append(title, meta, detail);

    const actions = document.createElement("div");
    actions.className = "marker-card-actions";

    const loadButton = document.createElement("button");
    loadButton.type = "button";
    loadButton.className = "ghost-button compact-button";
    loadButton.textContent = "Load";
    loadButton.disabled = state.exportRunning;
    loadButton.addEventListener("click", () => {
      setSelectionWindow(marker.start, marker.end);
      scheduleSelectionPreview(0);
    });

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "ghost-button danger-button compact-button";
    removeButton.textContent = "Remove";
    removeButton.disabled = state.exportRunning;
    removeButton.addEventListener("click", () => {
      state.markerQueue = state.markerQueue.filter((entry) => entry.id !== marker.id);
      renderMarkerQueue();
    });

    actions.append(loadButton, removeButton);
    card.append(info, actions);
    elements.markerQueueList.appendChild(card);
  });

  elements.exportMarkerQueue.disabled = state.markerQueue.length === 0 || state.exportRunning;
  elements.clearMarkerQueue.disabled = state.markerQueue.length === 0 || state.exportRunning;
  elements.addMarkerButton.disabled = !currentSelectionReady() || state.exportRunning;
}

function setExportRunning(isRunning) {
  state.exportRunning = isRunning;
  elements.loadButton.disabled = isRunning;
  elements.mp4Option.disabled = isRunning;
  elements.mp3Option.disabled = isRunning;
  elements.mp4Quality.disabled = isRunning;
  elements.mp3Quality.disabled = isRunning;
  renderSelection();
}

function renderSelection() {
  const ready = currentSelectionReady();
  elements.downloadButton.disabled = !ready || state.exportRunning;

  elements.startInput.value = formatTime(state.start);
  elements.endInput.value = formatTime(state.end);
  elements.startDisplay.textContent = formatTime(state.start);
  elements.endDisplay.textContent = formatTime(state.end);
  elements.lengthDisplay.textContent = formatTime(state.end - state.start);
  elements.durationAnchor.textContent = formatTime(state.duration);
  elements.trimStartHint.textContent = `Start ${formatTime(state.start)}`;
  elements.trimEndHint.textContent = `End ${formatTime(state.end)}`;

  const duration = Math.max(state.duration, MIN_CLIP_LENGTH);
  const left = state.duration ? (state.start / duration) * 100 : 0;
  const width = state.duration ? ((state.end - state.start) / duration) * 100 : 100;
  elements.trimWindow.style.left = `${left}%`;
  elements.trimWindow.style.width = `${Math.max(width, 6)}%`;
  elements.trimBody.textContent = state.duration ? `Move ${formatTime(state.end - state.start)} clip` : "Drag selection";

  renderMarkerQueue();
}

function clampStart(value) {
  return Math.max(0, Math.min(value, state.end - MIN_CLIP_LENGTH));
}

function clampEnd(value) {
  return Math.min(state.duration, Math.max(value, state.start + MIN_CLIP_LENGTH));
}

function setStart(value) {
  state.start = clampStart(Math.round(value));
  renderSelection();
}

function setEnd(value) {
  state.end = clampEnd(Math.round(value));
  renderSelection();
}

function setSelectionWindow(start, end) {
  state.start = Math.max(0, Math.round(start));
  state.end = Math.min(state.duration, Math.round(end));
  renderSelection();
}

function setFormat(format) {
  state.format = format;
  elements.mp4Option.classList.toggle("active", format === "mp4");
  elements.mp3Option.classList.toggle("active", format === "mp3");
  syncQualityControls();
}

function resetProgressUI() {
  clearJobPolling();
  state.currentJobId = null;
  state.autoDownloadedJobId = null;
  elements.progressBox.hidden = true;
  elements.downloadReadyLink.hidden = true;
  elements.downloadReadyLink.href = "#";
  elements.progressFill.style.width = "0%";
  elements.progressPercent.textContent = "0%";
  elements.progressStage.textContent = "Idle";
  elements.progressDetail.textContent = "Progress appears here while the export runs.";
  elements.progressSteps.forEach((step) => {
    step.className = "progress-step";
  });
}

function updateProgressSteps(job) {
  elements.progressSteps.forEach((step) => {
    step.className = "progress-step";
  });

  const currentIndex = STEP_ORDER.indexOf(job.stage_key);
  elements.progressSteps.forEach((step, index) => {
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

async function requestDesktopSave(url) {
  const response = await fetch(url, { cache: "no-store" });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || "Failed to open the desktop save dialog.");
  }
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

function updateProgressUI(job) {
  elements.progressBox.hidden = false;
  elements.progressStage.textContent = job.stage_label || "Working";
  elements.progressPercent.textContent = `${job.progress || 0}%`;
  elements.progressFill.style.width = `${job.progress || 0}%`;
  elements.progressDetail.textContent = job.error || job.detail || "Working on your clip...";
  updateProgressSteps(job);

  if (job.download_url) {
    elements.downloadReadyLink.hidden = false;
    elements.downloadReadyLink.href = job.download_url;
    elements.downloadReadyLink.dataset.downloadUrl = job.download_url;
  }

  if (
    shouldAutoOpenDownloads()
    && !state.queueRunning
    && job.status === "complete"
    && job.download_url
    && state.autoDownloadedJobId !== job.job_id
  ) {
    state.autoDownloadedJobId = job.job_id;
    void requestDesktopSave(job.download_url).catch((error) => {
      setStatus(error.message, "error");
    });
  }
}

function stopSelectionPreview() {
  clearPreviewTimer();
  if (state.stopWatcher) {
    window.clearInterval(state.stopWatcher);
    state.stopWatcher = null;
  }
}

function isPlayerReady() {
  return Boolean(state.player && typeof state.player.getCurrentTime === "function");
}

function previewSelection() {
  if (!isPlayerReady() || state.start >= state.end) {
    return;
  }

  stopSelectionPreview();
  state.player.seekTo(state.start, true);
  state.player.playVideo();

  state.stopWatcher = window.setInterval(() => {
    if (!isPlayerReady()) {
      stopSelectionPreview();
      return;
    }

    if (state.player.getCurrentTime() >= state.end) {
      state.player.pauseVideo();
      stopSelectionPreview();
    }
  }, 250);
}

function scheduleSelectionPreview(delay = 120) {
  if (!isPlayerReady()) {
    return;
  }

  clearPreviewTimer();
  state.previewTimer = window.setTimeout(() => {
    previewSelection();
  }, delay);
}

function mountPlayer(videoId) {
  if (!window.YT || !window.YT.Player) {
    return;
  }

  if (state.player) {
    state.player.loadVideoById(videoId);
    return;
  }

  state.player = new window.YT.Player("player", {
    videoId,
    playerVars: {
      rel: 0,
      modestbranding: 1,
      playsinline: 1,
      autoplay: 1,
    },
  });
}

window.onYouTubeIframeAPIReady = () => {
  if (state.videoId) {
    mountPlayer(state.videoId);
  }
};

function resetMarkerQueue() {
  state.markerQueue = [];
  state.queueRunning = false;
  state.queueCursor = -1;
  state.activeQueueMarkerId = "";
  setQueueStatus("");
}

function renderVideo(info) {
  stopSelectionPreview();
  clearJobPolling();
  state.videoUrl = info.webpage_url;
  state.videoId = info.id;
  state.duration = info.duration;
  state.start = 0;
  state.end = info.duration;
  state.loadedInputUrl = elements.videoUrl.value.trim();
  resetMarkerQueue();

  elements.videoTitle.textContent = info.title;
  elements.videoLink.href = info.webpage_url;
  elements.videoLink.textContent = "Open on YouTube";
  elements.thumbnail.src = info.thumbnail || "";
  elements.thumbnail.alt = `${info.title} thumbnail`;
  elements.thumbnail.hidden = !info.thumbnail;
  elements.channelChip.textContent = info.uploader;
  elements.durationChip.textContent = formatTime(info.duration);

  elements.emptyState.hidden = true;
  elements.previewContent.hidden = false;
  elements.metaStrip.hidden = false;

  resetProgressUI();
  renderSelection();
  syncQualityControls();
  mountPlayer(info.id);
}

async function loadVideo() {
  const url = elements.videoUrl.value.trim();
  if (!url) {
    setStatus("Paste a YouTube URL first.", "error");
    return;
  }

  stopSelectionPreview();
  elements.loadButton.disabled = true;
  elements.downloadButton.disabled = true;
  setStatus("Loading video details...", "");

  try {
    const response = await fetch("/api/preview", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ url }),
    });

    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "Failed to load the video.");
    }

    renderVideo(payload);
    setStatus("Video ready. Adjust the trim and the player will preview the new range automatically.", "success");
  } catch (error) {
    setStatus(error.message, "error");
  } finally {
    elements.loadButton.disabled = state.exportRunning;
    renderSelection();
  }
}

function scheduleAutoLoad() {
  clearAutoLoadTimer();
  state.autoLoadTimer = window.setTimeout(() => {
    const candidate = elements.videoUrl.value.trim();
    if (!candidate || candidate === state.loadedInputUrl || state.exportRunning) {
      return;
    }
    if (!/(youtube\.com|youtu\.be)/i.test(candidate)) {
      return;
    }
    loadVideo();
  }, 180);
}

function applyTimeInput(kind) {
  const source = kind === "start" ? elements.startInput : elements.endInput;
  const parsed = parseTimeInput(source.value);
  if (parsed == null || Number.isNaN(parsed)) {
    renderSelection();
    setStatus("Use time values like 01:25 or 00:01:25.", "error");
    return;
  }

  if (kind === "start") {
    setStart(parsed);
  } else {
    setEnd(parsed);
  }
  scheduleSelectionPreview();
}

function setFromPlayer(kind) {
  if (!isPlayerReady()) {
    setStatus("The YouTube player is not ready yet.", "error");
    return;
  }

  const current = state.player.getCurrentTime();
  if (kind === "start") {
    setStart(current);
  } else {
    setEnd(current);
  }
  scheduleSelectionPreview(0);
  setStatus("Trim point updated from the current player position.", "success");
}

function addMarker() {
  if (!currentSelectionReady()) {
    setStatus("Set a valid range before adding it to the queue.", "error");
    return;
  }

  state.markerQueue.push({
    id: buildMarkerId(),
    start: state.start,
    end: state.end,
    status: "queued",
    error: "",
  });
  renderMarkerQueue();
  setQueueStatus("Marker added to the export queue.", "success");
}

async function startSingleExport(start, end) {
  const response = await fetch("/api/download-jobs", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      url: state.videoUrl,
      start,
      end,
      format: state.format,
      quality: getSelectedQuality(),
    }),
  });

  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error || "Failed to start the export.");
  }
  return payload;
}

async function handleQueuedJobComplete(payload) {
  const marker = state.markerQueue.find((entry) => entry.id === state.activeQueueMarkerId);
  if (marker) {
    marker.status = "done";
    marker.error = "";
  }
  renderMarkerQueue();

  try {
    if (shouldAutoOpenDownloads() && payload.download_url) {
      await requestDesktopSave(payload.download_url);
    }
  } catch (error) {
    if (marker) {
      marker.status = "error";
      marker.error = error.message;
      renderMarkerQueue();
    }
  }

  await startQueuedMarkerExport(state.queueCursor + 1);
}

async function continueQueueAfterFailure(message) {
  if (shouldContinueQueueOnError()) {
    await startQueuedMarkerExport(state.queueCursor + 1);
    return;
  }

  state.queueRunning = false;
  state.queueCursor = -1;
  state.activeQueueMarkerId = "";
  setExportRunning(false);
  setQueueStatus("Queue stopped after a failed marker.", "error");
  setStatus(message || "Queue stopped because one marker failed.", "error");
  renderMarkerQueue();
}

async function handleQueuedJobError(payload) {
  const marker = state.markerQueue.find((entry) => entry.id === state.activeQueueMarkerId);
  if (marker) {
    marker.status = "error";
    marker.error = payload.error || payload.detail || "Export failed.";
  }
  renderMarkerQueue();
  await continueQueueAfterFailure(payload.error || payload.detail || "Export failed.");
}

async function pollJob(jobId) {
  try {
    const response = await fetch(`/api/jobs/${jobId}`, { cache: "no-store" });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "Failed to refresh export status.");
    }

    updateProgressUI(payload);

    if (payload.status === "complete") {
      clearJobPolling();
      if (state.queueRunning) {
        await handleQueuedJobComplete(payload);
      } else {
        setExportRunning(false);
        setStatus("Clip export finished. The save dialog should open now.", "success");
      }
      return;
    }

    if (payload.status === "error") {
      clearJobPolling();
      if (state.queueRunning) {
        await handleQueuedJobError(payload);
      } else {
        setExportRunning(false);
        setStatus(payload.error || payload.detail || "Clip export failed.", "error");
      }
    }
  } catch (error) {
    clearJobPolling();
    if (state.queueRunning) {
      const marker = state.markerQueue.find((entry) => entry.id === state.activeQueueMarkerId);
      if (marker) {
        marker.status = "error";
        marker.error = error.message;
      }
      renderMarkerQueue();
      await continueQueueAfterFailure(error.message);
      return;
    }

    setExportRunning(false);
    setStatus(error.message, "error");
  }
}

function startJobPolling(jobId) {
  clearJobPolling();
  const token = state.jobPollToken;

  const tick = async () => {
    try {
      await pollJob(jobId);
    } finally {
      if (token !== state.jobPollToken || state.currentJobId !== jobId || state.jobPoller === null) {
        return;
      }
      state.jobPoller = window.setTimeout(tick, POLL_INTERVAL_MS);
    }
  };

  state.jobPoller = 0;
  void tick();
}

async function startQueuedMarkerExport(index) {
  if (index >= state.markerQueue.length) {
    state.queueRunning = false;
    state.queueCursor = -1;
    state.activeQueueMarkerId = "";
    setExportRunning(false);

    const failedCount = state.markerQueue.filter((marker) => marker.status === "error").length;
    if (failedCount > 0) {
      setQueueStatus(`Queue finished with ${failedCount} failed marker${failedCount === 1 ? "" : "s"}.`, "error");
      setStatus("Marker queue finished with some failures. Review the queue for details.", "error");
    } else {
      setQueueStatus("All markers finished exporting.", "success");
      setStatus(
        shouldAutoOpenDownloads()
          ? "All queued markers finished. The save dialogs should have opened one by one."
          : "All queued markers finished and were saved to the export library.",
        "success",
      );
    }
    renderMarkerQueue();
    return;
  }

  const marker = state.markerQueue[index];
  state.queueCursor = index;
  state.activeQueueMarkerId = marker.id;
  marker.status = "running";
  marker.error = "";
  renderMarkerQueue();
  setQueueStatus(`Exporting marker ${index + 1} of ${state.markerQueue.length}.`, "");

  try {
    const payload = await startSingleExport(marker.start, marker.end);
    state.currentJobId = payload.job_id;
    updateProgressUI(payload);
    startJobPolling(payload.job_id);
  } catch (error) {
    marker.status = "error";
    marker.error = error.message;
    renderMarkerQueue();
    await startQueuedMarkerExport(index + 1);
  }
}

async function downloadClip() {
  if (!state.videoUrl || state.duration === 0) {
    setStatus("Load a video before exporting.", "error");
    return;
  }

  state.queueRunning = false;
  state.activeQueueMarkerId = "";
  setExportRunning(true);
  elements.progressBox.hidden = false;
  elements.downloadReadyLink.hidden = true;
  setStatus("Starting export job...", "");

  try {
    const payload = await startSingleExport(state.start, state.end);
    state.currentJobId = payload.job_id;
    state.autoDownloadedJobId = null;
    updateProgressUI(payload);
    startJobPolling(payload.job_id);
    setStatus("Export started. Watch the step-by-step progress below.", "success");
  } catch (error) {
    setExportRunning(false);
    setStatus(error.message, "error");
  }
}

async function exportMarkerQueue() {
  if (state.markerQueue.length === 0) {
    setQueueStatus("Add at least one marker first.", "error");
    return;
  }

  state.markerQueue = state.markerQueue.map((marker) => ({
    ...marker,
    status: "queued",
    error: "",
  }));
  state.queueRunning = true;
  state.autoDownloadedJobId = null;
  resetProgressUI();
  elements.progressBox.hidden = false;
  setExportRunning(true);
  setStatus("Starting queued exports...", "");
  await startQueuedMarkerExport(0);
}

function beginTrimDrag(kind, event) {
  if (!state.duration || state.exportRunning) {
    return;
  }

  state.drag = {
    kind,
    pointerId: event.pointerId,
    startX: event.clientX,
    start: state.start,
    end: state.end,
  };
  event.preventDefault();
}

function handleTrimPointerMove(event) {
  if (!state.drag || event.pointerId !== state.drag.pointerId) {
    return;
  }

  const railRect = elements.trimRail.getBoundingClientRect();
  if (!railRect.width) {
    return;
  }

  const deltaSeconds = ((event.clientX - state.drag.startX) / railRect.width) * state.duration;
  if (state.drag.kind === "start") {
    setStart(state.drag.start + deltaSeconds);
    return;
  }

  if (state.drag.kind === "end") {
    setEnd(state.drag.end + deltaSeconds);
    return;
  }

  const span = state.drag.end - state.drag.start;
  const unclampedStart = Math.round(state.drag.start + deltaSeconds);
  const maxStart = Math.max(0, state.duration - span);
  const newStart = Math.max(0, Math.min(unclampedStart, maxStart));
  setSelectionWindow(newStart, newStart + span);
}

function endTrimDrag(event) {
  if (!state.drag || event.pointerId !== state.drag.pointerId) {
    return;
  }

  state.drag = null;
  scheduleSelectionPreview(0);
}

function moveSelectionToPoint(event) {
  if (!state.duration || state.exportRunning) {
    return;
  }

  if (event.target.closest("[data-drag]")) {
    return;
  }

  const railRect = elements.trimRail.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (event.clientX - railRect.left) / railRect.width));
  const span = Math.max(MIN_CLIP_LENGTH, state.end - state.start);
  const centerPoint = ratio * state.duration;
  const maxStart = Math.max(0, state.duration - span);
  const newStart = Math.max(0, Math.min(Math.round(centerPoint - span / 2), maxStart));
  setSelectionWindow(newStart, newStart + span);
  scheduleSelectionPreview(0);
}

Array.from(document.querySelectorAll("[data-drag]")).forEach((control) => {
  control.addEventListener("pointerdown", (event) => beginTrimDrag(control.dataset.drag, event));
});

window.addEventListener("pointermove", handleTrimPointerMove);
window.addEventListener("pointerup", endTrimDrag);
window.addEventListener("pointercancel", endTrimDrag);

elements.trimRail.addEventListener("pointerdown", moveSelectionToPoint);
elements.loadButton.addEventListener("click", loadVideo);
elements.videoUrl.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    loadVideo();
  }
});
elements.videoUrl.addEventListener("paste", () => {
  window.setTimeout(scheduleAutoLoad, 0);
});
elements.videoUrl.addEventListener("change", scheduleAutoLoad);
elements.startInput.addEventListener("change", () => applyTimeInput("start"));
elements.endInput.addEventListener("change", () => applyTimeInput("end"));
elements.setStartNow.addEventListener("click", () => setFromPlayer("start"));
elements.setEndNow.addEventListener("click", () => setFromPlayer("end"));
elements.previewClip.addEventListener("click", previewSelection);
elements.addMarkerButton.addEventListener("click", addMarker);
elements.downloadButton.addEventListener("click", () => {
  void downloadClip();
});
elements.exportMarkerQueue.addEventListener("click", () => {
  void exportMarkerQueue();
});
elements.clearMarkerQueue.addEventListener("click", () => {
  if (state.exportRunning) {
    return;
  }
  resetMarkerQueue();
  renderMarkerQueue();
});
elements.mp4Option.addEventListener("click", () => setFormat("mp4"));
elements.mp3Option.addEventListener("click", () => setFormat("mp3"));
elements.mp4Quality.addEventListener("change", (event) => {
  state.quality.mp4 = event.target.value;
});
elements.mp3Quality.addEventListener("change", (event) => {
  state.quality.mp3 = event.target.value;
});
elements.downloadReadyLink.addEventListener("click", (event) => {
  event.preventDefault();
  const target = event.currentTarget.dataset.downloadUrl || event.currentTarget.getAttribute("href");
  if (!target || target === "#") {
    return;
  }
  void requestDesktopSave(target)
    .then(() => {
      setStatus("Opening the save dialog for the finished clip.", "success");
    })
    .catch((error) => {
      setStatus(error.message, "error");
    });
});

resetProgressUI();
syncQualityControls();
renderSelection();
void loadStudioSettings();
