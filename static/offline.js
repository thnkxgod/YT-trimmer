const state = {
  library: [],
  selectedVideoId: "",
  duration: 0,
  start: 0,
  end: 0,
  format: "mp4",
  quality: {
    mp4: "balanced",
    mp3: "balanced",
  },
  sourceQuality: "balanced",
  libraryPoller: null,
  exportPoller: null,
  autoDownloadedJobId: null,
  libraryRunning: false,
  exportRunning: false,
  drag: null,
  stopWatcher: null,
  previewTimer: null,
};

const MIN_CLIP_LENGTH = 1;
const POLL_INTERVAL_MS = 350;
const LIBRARY_STEP_ORDER = ["prepare", "download", "finalize", "ready"];
const EXPORT_STEP_ORDER = ["prepare", "render", "ready"];

const elements = {
  libraryUrl: document.getElementById("libraryUrl"),
  saveToLibrary: document.getElementById("saveToLibrary"),
  libraryQuality: document.getElementById("libraryQuality"),
  refreshLibrary: document.getElementById("refreshLibrary"),
  libraryEmpty: document.getElementById("libraryEmpty"),
  libraryList: document.getElementById("libraryList"),
  previousItem: document.getElementById("previousItem"),
  nextItem: document.getElementById("nextItem"),
  deleteCurrentItem: document.getElementById("deleteCurrentItem"),
  offlineEmptyState: document.getElementById("offlineEmptyState"),
  offlineEditor: document.getElementById("offlineEditor"),
  offlinePlayer: document.getElementById("offlinePlayer"),
  offlineThumbnail: document.getElementById("offlineThumbnail"),
  offlineTitle: document.getElementById("offlineTitle"),
  offlineLink: document.getElementById("offlineLink"),
  offlineSourceMeta: document.getElementById("offlineSourceMeta"),
  jumpBack: document.getElementById("jumpBack"),
  playClip: document.getElementById("playClip"),
  pauseClip: document.getElementById("pauseClip"),
  jumpForward: document.getElementById("jumpForward"),
  markStart: document.getElementById("markStart"),
  markEnd: document.getElementById("markEnd"),
  offlineStartInput: document.getElementById("offlineStartInput"),
  offlineEndInput: document.getElementById("offlineEndInput"),
  offlineStartDisplay: document.getElementById("offlineStartDisplay"),
  offlineEndDisplay: document.getElementById("offlineEndDisplay"),
  offlineLengthDisplay: document.getElementById("offlineLengthDisplay"),
  offlineDurationAnchor: document.getElementById("offlineDurationAnchor"),
  offlineTrimRail: document.getElementById("offlineTrimRail"),
  offlineTrimWindow: document.getElementById("offlineTrimWindow"),
  offlineTrimBody: document.getElementById("offlineTrimBody"),
  offlineTrimStartHint: document.getElementById("offlineTrimStartHint"),
  offlineTrimEndHint: document.getElementById("offlineTrimEndHint"),
  previewOfflineClip: document.getElementById("previewOfflineClip"),
  offlineMp4Option: document.getElementById("offlineMp4Option"),
  offlineMp3Option: document.getElementById("offlineMp3Option"),
  offlineMp4QualityGroup: document.getElementById("offlineMp4QualityGroup"),
  offlineMp3QualityGroup: document.getElementById("offlineMp3QualityGroup"),
  offlineMp4Quality: document.getElementById("offlineMp4Quality"),
  offlineMp3Quality: document.getElementById("offlineMp3Quality"),
  exportOfflineClip: document.getElementById("exportOfflineClip"),
  offlineStatus: document.getElementById("offlineStatus"),
  libraryProgressBox: document.getElementById("libraryProgressBox"),
  libraryProgressStage: document.getElementById("libraryProgressStage"),
  libraryProgressPercent: document.getElementById("libraryProgressPercent"),
  libraryProgressFill: document.getElementById("libraryProgressFill"),
  libraryProgressDetail: document.getElementById("libraryProgressDetail"),
  libraryProgressSteps: Array.from(document.querySelectorAll("#libraryProgressSteps .progress-step")),
  offlineExportProgressBox: document.getElementById("offlineExportProgressBox"),
  offlineExportStage: document.getElementById("offlineExportStage"),
  offlineExportPercent: document.getElementById("offlineExportPercent"),
  offlineExportFill: document.getElementById("offlineExportFill"),
  offlineExportDetail: document.getElementById("offlineExportDetail"),
  offlineExportSteps: Array.from(document.querySelectorAll("#offlineExportSteps .progress-step")),
  offlineDownloadReadyLink: document.getElementById("offlineDownloadReadyLink"),
};

function setStatus(message, tone = "") {
  elements.offlineStatus.textContent = message;
  elements.offlineStatus.className = `status-text${tone ? ` ${tone}` : ""}`;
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

function clearLibraryPolling() {
  if (state.libraryPoller) {
    window.clearInterval(state.libraryPoller);
    state.libraryPoller = null;
  }
}

function clearExportPolling() {
  if (state.exportPoller) {
    window.clearInterval(state.exportPoller);
    state.exportPoller = null;
  }
}

function clearPreviewTimer() {
  if (state.previewTimer) {
    window.clearTimeout(state.previewTimer);
    state.previewTimer = null;
  }
}

function stopSelectionPreview() {
  clearPreviewTimer();
  if (state.stopWatcher) {
    window.clearInterval(state.stopWatcher);
    state.stopWatcher = null;
  }
}

function releaseCurrentPlayer(clearSource = false) {
  stopSelectionPreview();
  elements.offlinePlayer.pause();
  if (clearSource) {
    elements.offlinePlayer.removeAttribute("src");
    elements.offlinePlayer.load();
  }
}

function getSelectedQuality() {
  return state.quality[state.format];
}

function getSelectedItem() {
  return state.library.find((item) => item.video_id === state.selectedVideoId) || null;
}

function syncQualityControls() {
  elements.offlineMp4Option.classList.toggle("active", state.format === "mp4");
  elements.offlineMp3Option.classList.toggle("active", state.format === "mp3");
  elements.offlineMp4QualityGroup.hidden = state.format !== "mp4";
  elements.offlineMp3QualityGroup.hidden = state.format !== "mp3";
  elements.offlineMp4Quality.value = state.quality.mp4;
  elements.offlineMp3Quality.value = state.quality.mp3;
}

function renderProgressSteps(stepElements, stepOrder, job) {
  stepElements.forEach((step) => {
    step.className = "progress-step";
  });

  const currentIndex = stepOrder.indexOf(job.stage_key);
  stepElements.forEach((step, index) => {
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

function updateLibraryProgress(job) {
  elements.libraryProgressBox.hidden = false;
  elements.libraryProgressStage.textContent = job.stage_label || "Working";
  elements.libraryProgressPercent.textContent = `${job.progress || 0}%`;
  elements.libraryProgressFill.style.width = `${job.progress || 0}%`;
  elements.libraryProgressDetail.textContent = job.error || job.detail || "Working on your source...";
  renderProgressSteps(elements.libraryProgressSteps, LIBRARY_STEP_ORDER, job);
}

function updateExportProgress(job) {
  elements.offlineExportProgressBox.hidden = false;
  elements.offlineExportStage.textContent = job.stage_label || "Working";
  elements.offlineExportPercent.textContent = `${job.progress || 0}%`;
  elements.offlineExportFill.style.width = `${job.progress || 0}%`;
  elements.offlineExportDetail.textContent = job.error || job.detail || "Working on your clip...";
  renderProgressSteps(elements.offlineExportSteps, EXPORT_STEP_ORDER, job);

  if (job.download_url) {
    elements.offlineDownloadReadyLink.hidden = false;
    elements.offlineDownloadReadyLink.href = job.download_url;
    elements.offlineDownloadReadyLink.download = job.file_name || "";
  }

  if (job.status === "complete" && job.download_url && state.autoDownloadedJobId !== job.job_id) {
    state.autoDownloadedJobId = job.job_id;
    triggerDownload(job.download_url, job.file_name || "");
  }
}

function resetLibraryProgress() {
  clearLibraryPolling();
  elements.libraryProgressBox.hidden = true;
  elements.libraryProgressFill.style.width = "0%";
  elements.libraryProgressPercent.textContent = "0%";
  elements.libraryProgressStage.textContent = "Idle";
  elements.libraryProgressDetail.textContent = "Progress appears here while the source download runs.";
  elements.libraryProgressSteps.forEach((step) => {
    step.className = "progress-step";
  });
}

function resetExportProgress() {
  clearExportPolling();
  state.autoDownloadedJobId = null;
  elements.offlineExportProgressBox.hidden = true;
  elements.offlineDownloadReadyLink.hidden = true;
  elements.offlineDownloadReadyLink.href = "#";
  elements.offlineExportFill.style.width = "0%";
  elements.offlineExportPercent.textContent = "0%";
  elements.offlineExportStage.textContent = "Idle";
  elements.offlineExportDetail.textContent = "Progress appears here while the offline export runs.";
  elements.offlineExportSteps.forEach((step) => {
    step.className = "progress-step";
  });
}

function triggerDownload(url, fileName = "") {
  const anchor = document.createElement("a");
  anchor.href = url;
  if (fileName) {
    anchor.download = fileName;
  }
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function setLibraryRunning(isRunning) {
  state.libraryRunning = isRunning;
  elements.saveToLibrary.disabled = isRunning;
  elements.libraryQuality.disabled = isRunning;
  elements.refreshLibrary.disabled = isRunning;
  renderLibraryList();
  renderSelection();
}

function setExportRunning(isRunning) {
  state.exportRunning = isRunning;
  elements.offlineMp4Option.disabled = isRunning;
  elements.offlineMp3Option.disabled = isRunning;
  elements.offlineMp4Quality.disabled = isRunning;
  elements.offlineMp3Quality.disabled = isRunning;
  renderLibraryList();
  renderSelection();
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

function renderSelection() {
  const ready = Boolean(state.selectedVideoId && state.duration > 0 && state.end - state.start >= MIN_CLIP_LENGTH);
  const deletingLocked = state.libraryRunning || state.exportRunning || !state.selectedVideoId;

  elements.exportOfflineClip.disabled = !ready || state.exportRunning;
  elements.previewOfflineClip.disabled = !ready;
  elements.playClip.disabled = !ready;
  elements.pauseClip.disabled = !ready;
  elements.jumpBack.disabled = !ready;
  elements.jumpForward.disabled = !ready;
  elements.markStart.disabled = !ready;
  elements.markEnd.disabled = !ready;
  elements.deleteCurrentItem.disabled = deletingLocked;

  elements.offlineStartInput.value = formatTime(state.start);
  elements.offlineEndInput.value = formatTime(state.end);
  elements.offlineStartDisplay.textContent = formatTime(state.start);
  elements.offlineEndDisplay.textContent = formatTime(state.end);
  elements.offlineLengthDisplay.textContent = formatTime(state.end - state.start);
  elements.offlineDurationAnchor.textContent = formatTime(state.duration);
  elements.offlineTrimStartHint.textContent = `Start ${formatTime(state.start)}`;
  elements.offlineTrimEndHint.textContent = `End ${formatTime(state.end)}`;

  const duration = Math.max(state.duration, MIN_CLIP_LENGTH);
  const left = state.duration ? (state.start / duration) * 100 : 0;
  const width = state.duration ? ((state.end - state.start) / duration) * 100 : 100;
  elements.offlineTrimWindow.style.left = `${left}%`;
  elements.offlineTrimWindow.style.width = `${Math.max(width, 6)}%`;
  elements.offlineTrimBody.textContent = state.duration ? `Move ${formatTime(state.end - state.start)} clip` : "Drag selection";
}

function createLibraryCard(item) {
  const card = document.createElement("article");
  card.className = `library-card${item.video_id === state.selectedVideoId ? " active" : ""}`;

  const main = document.createElement("button");
  main.type = "button";
  main.className = "library-card-main";
  main.disabled = state.libraryRunning;
  main.addEventListener("click", () => selectLibraryItem(item.video_id));

  const title = document.createElement("strong");
  title.textContent = item.title || "Untitled video";
  const channel = document.createElement("span");
  channel.textContent = item.uploader || "Unknown channel";
  const meta = document.createElement("small");
  meta.textContent = `${formatTime(item.duration || 0)} | ${item.source_label || "Saved source"}`;

  main.append(title, channel, meta);

  const actions = document.createElement("div");
  actions.className = "library-card-actions";

  const openButton = document.createElement("button");
  openButton.type = "button";
  openButton.className = "ghost-button icon-control compact-button";
  openButton.disabled = state.libraryRunning;
  openButton.innerHTML = '<span class="button-icon" aria-hidden="true">&#9654;</span><span>Open</span>';
  openButton.addEventListener("click", () => selectLibraryItem(item.video_id));

  const deleteButton = document.createElement("button");
  deleteButton.type = "button";
  deleteButton.className = "ghost-button danger-button icon-control compact-button";
  deleteButton.disabled = state.libraryRunning || state.exportRunning;
  deleteButton.innerHTML = '<span class="button-icon" aria-hidden="true">&#10006;</span><span>Delete</span>';
  deleteButton.addEventListener("click", () => deleteLibraryItem(item.video_id));

  actions.append(openButton, deleteButton);
  card.append(main, actions);
  return card;
}

function renderLibraryList() {
  elements.libraryList.innerHTML = "";
  elements.libraryEmpty.hidden = state.library.length > 0;
  elements.libraryList.hidden = state.library.length === 0;

  state.library.forEach((item) => {
    elements.libraryList.appendChild(createLibraryCard(item));
  });

  const currentIndex = state.library.findIndex((item) => item.video_id === state.selectedVideoId);
  elements.previousItem.disabled = state.library.length === 0 || currentIndex <= 0;
  elements.nextItem.disabled = currentIndex === -1 || currentIndex >= state.library.length - 1;
}

function clearLibrarySelection() {
  state.selectedVideoId = "";
  state.duration = 0;
  state.start = 0;
  state.end = 0;
  elements.offlineTitle.textContent = "";
  elements.offlineLink.href = "#";
  elements.offlineThumbnail.hidden = true;
  elements.offlineThumbnail.removeAttribute("src");
  elements.offlineSourceMeta.textContent = "";
  elements.offlineEditor.hidden = true;
  elements.offlineEmptyState.hidden = false;
  releaseCurrentPlayer(true);
  renderSelection();
}

function selectLibraryItem(videoId) {
  const item = state.library.find((entry) => entry.video_id === videoId);
  if (!item) {
    return;
  }

  stopSelectionPreview();
  state.selectedVideoId = item.video_id;
  state.duration = Number(item.duration) || 0;
  state.start = 0;
  state.end = state.duration;

  elements.offlineTitle.textContent = item.title || "Untitled video";
  elements.offlineLink.href = item.webpage_url || "#";
  elements.offlineThumbnail.src = item.thumbnail || "";
  elements.offlineThumbnail.alt = item.title ? `${item.title} thumbnail` : "";
  elements.offlineThumbnail.hidden = !item.thumbnail;
  elements.offlineSourceMeta.textContent = `${item.uploader || "Unknown channel"} | ${formatTime(item.duration || 0)} | ${item.source_label || "Saved source"}`;
  elements.offlinePlayer.src = item.media_url;

  elements.offlineEmptyState.hidden = true;
  elements.offlineEditor.hidden = false;
  resetExportProgress();
  renderLibraryList();
  renderSelection();
}

async function loadLibrary(preferredVideoId = "") {
  try {
    const response = await fetch("/api/library", { cache: "no-store" });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "Failed to load the library.");
    }

    state.library = Array.isArray(payload.items) ? payload.items : [];

    if (state.library.length === 0) {
      renderLibraryList();
      clearLibrarySelection();
      return;
    }

    const preferredExists = state.library.some((item) => item.video_id === preferredVideoId);
    const currentExists = state.library.some((item) => item.video_id === state.selectedVideoId);
    const nextId = preferredExists
      ? preferredVideoId
      : currentExists
        ? state.selectedVideoId
        : state.library[0].video_id;

    renderLibraryList();
    selectLibraryItem(nextId);
  } catch (error) {
    setStatus(error.message, "error");
  }
}

async function deleteLibraryItem(videoId) {
  const item = state.library.find((entry) => entry.video_id === videoId);
  if (!item) {
    return;
  }

  if (state.libraryRunning || state.exportRunning) {
    setStatus("Wait for the current download or export to finish before deleting a saved source.", "error");
    return;
  }

  const confirmed = window.confirm(`Delete "${item.title || "this saved source"}" from the local library?`);
  if (!confirmed) {
    return;
  }

  const currentIndex = state.library.findIndex((entry) => entry.video_id === videoId);
  const remaining = state.library.filter((entry) => entry.video_id !== videoId);
  const nextSelectedId = state.selectedVideoId === videoId
    ? remaining[Math.min(currentIndex, remaining.length - 1)]?.video_id || ""
    : state.selectedVideoId;

  if (state.selectedVideoId === videoId) {
    releaseCurrentPlayer(true);
    resetExportProgress();
  }

  try {
    const response = await fetch(`/api/library/${videoId}`, {
      method: "DELETE",
    });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "Failed to delete the local source.");
    }

    await loadLibrary(nextSelectedId);
    setStatus(`Deleted "${item.title || "saved source"}" from the local library.`, "success");
  } catch (error) {
    if (state.selectedVideoId === videoId) {
      await loadLibrary(videoId);
    }
    setStatus(error.message, "error");
  }
}

function previewSelection() {
  if (!state.selectedVideoId || state.start >= state.end || elements.offlinePlayer.readyState < 1) {
    return;
  }

  stopSelectionPreview();
  elements.offlinePlayer.currentTime = state.start;
  const playPromise = elements.offlinePlayer.play();
  if (playPromise && typeof playPromise.catch === "function") {
    playPromise.catch(() => {});
  }

  state.stopWatcher = window.setInterval(() => {
    if (elements.offlinePlayer.currentTime >= state.end || elements.offlinePlayer.ended) {
      elements.offlinePlayer.pause();
      stopSelectionPreview();
    }
  }, 200);
}

function scheduleSelectionPreview(delay = 120) {
  if (!state.selectedVideoId) {
    return;
  }

  clearPreviewTimer();
  state.previewTimer = window.setTimeout(() => {
    previewSelection();
  }, delay);
}

function applyTimeInput(kind) {
  const source = kind === "start" ? elements.offlineStartInput : elements.offlineEndInput;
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

function setPointFromPlayer(kind) {
  if (!state.selectedVideoId || elements.offlinePlayer.readyState < 1) {
    setStatus("The local player is not ready yet.", "error");
    return;
  }

  const current = elements.offlinePlayer.currentTime || 0;
  if (kind === "start") {
    setStart(current);
  } else {
    setEnd(current);
  }
  scheduleSelectionPreview(0);
  setStatus("Trim point updated from the local player.", "success");
}

function jumpPlayer(delta) {
  if (elements.offlinePlayer.readyState < 1) {
    return;
  }

  const nextTime = Math.max(0, Math.min((elements.offlinePlayer.currentTime || 0) + delta, state.duration || 0));
  elements.offlinePlayer.currentTime = nextTime;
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

  const railRect = elements.offlineTrimRail.getBoundingClientRect();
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
  if (!state.duration || state.exportRunning || event.target.closest("[data-offline-drag]")) {
    return;
  }

  const railRect = elements.offlineTrimRail.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (event.clientX - railRect.left) / railRect.width));
  const span = Math.max(MIN_CLIP_LENGTH, state.end - state.start);
  const centerPoint = ratio * state.duration;
  const maxStart = Math.max(0, state.duration - span);
  const newStart = Math.max(0, Math.min(Math.round(centerPoint - span / 2), maxStart));
  setSelectionWindow(newStart, newStart + span);
  scheduleSelectionPreview(0);
}

function setFormat(format) {
  state.format = format;
  syncQualityControls();
}

async function pollLibraryJob(jobId) {
  try {
    const response = await fetch(`/api/jobs/${jobId}`, { cache: "no-store" });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "Failed to refresh source download status.");
    }

    updateLibraryProgress(payload);
    if (payload.status === "complete") {
      clearLibraryPolling();
      setLibraryRunning(false);
      const videoId = payload.result && payload.result.video_id ? payload.result.video_id : "";
      await loadLibrary(videoId);
      setStatus("Full source saved locally. The offline editor is ready.", "success");
      return;
    }

    if (payload.status === "error") {
      clearLibraryPolling();
      setLibraryRunning(false);
      setStatus(payload.error || payload.detail || "Source download failed.", "error");
    }
  } catch (error) {
    clearLibraryPolling();
    setLibraryRunning(false);
    setStatus(error.message, "error");
  }
}

function startLibraryPolling(jobId) {
  clearLibraryPolling();
  pollLibraryJob(jobId);
  state.libraryPoller = window.setInterval(() => pollLibraryJob(jobId), POLL_INTERVAL_MS);
}

async function pollExportJob(jobId) {
  try {
    const response = await fetch(`/api/jobs/${jobId}`, { cache: "no-store" });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "Failed to refresh offline export status.");
    }

    updateExportProgress(payload);
    if (payload.status === "complete") {
      clearExportPolling();
      setExportRunning(false);
      setStatus("Offline clip export finished. Downloading the file now.", "success");
      return;
    }

    if (payload.status === "error") {
      clearExportPolling();
      setExportRunning(false);
      setStatus(payload.error || payload.detail || "Offline export failed.", "error");
    }
  } catch (error) {
    clearExportPolling();
    setExportRunning(false);
    setStatus(error.message, "error");
  }
}

function startExportPolling(jobId) {
  clearExportPolling();
  pollExportJob(jobId);
  state.exportPoller = window.setInterval(() => pollExportJob(jobId), POLL_INTERVAL_MS);
}

async function saveFullSource() {
  const url = elements.libraryUrl.value.trim();
  if (!url) {
    setStatus("Paste a YouTube URL first.", "error");
    return;
  }

  setLibraryRunning(true);
  elements.libraryProgressBox.hidden = false;
  setStatus("Starting full source download...", "");

  try {
    const response = await fetch("/api/library-jobs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        url,
        quality: state.sourceQuality,
      }),
    });

    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "Failed to start the library download.");
    }

    updateLibraryProgress(payload);
    startLibraryPolling(payload.job_id);
    setStatus("Full source download started. Watch the progress below.", "success");
  } catch (error) {
    setLibraryRunning(false);
    setStatus(error.message, "error");
  }
}

async function exportOfflineClip() {
  if (!state.selectedVideoId || !state.duration) {
    setStatus("Choose a saved source before exporting.", "error");
    return;
  }

  setExportRunning(true);
  elements.offlineExportProgressBox.hidden = false;
  elements.offlineDownloadReadyLink.hidden = true;
  setStatus("Starting offline export...", "");

  try {
    const response = await fetch("/api/library-export-jobs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        video_id: state.selectedVideoId,
        start: state.start,
        end: state.end,
        format: state.format,
        quality: getSelectedQuality(),
      }),
    });

    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "Failed to start the offline export.");
    }

    state.autoDownloadedJobId = null;
    updateExportProgress(payload);
    startExportPolling(payload.job_id);
    setStatus("Offline export started. Watch the step-by-step progress below.", "success");
  } catch (error) {
    setExportRunning(false);
    setStatus(error.message, "error");
  }
}

function selectAdjacentItem(offset) {
  const currentIndex = state.library.findIndex((item) => item.video_id === state.selectedVideoId);
  if (currentIndex === -1) {
    return;
  }

  const nextIndex = currentIndex + offset;
  if (nextIndex < 0 || nextIndex >= state.library.length) {
    return;
  }

  selectLibraryItem(state.library[nextIndex].video_id);
}

Array.from(document.querySelectorAll("[data-offline-drag]")).forEach((control) => {
  control.addEventListener("pointerdown", (event) => beginTrimDrag(control.dataset.offlineDrag, event));
});

window.addEventListener("pointermove", handleTrimPointerMove);
window.addEventListener("pointerup", endTrimDrag);
window.addEventListener("pointercancel", endTrimDrag);

elements.offlineTrimRail.addEventListener("pointerdown", moveSelectionToPoint);
elements.saveToLibrary.addEventListener("click", saveFullSource);
elements.refreshLibrary.addEventListener("click", () => loadLibrary(state.selectedVideoId));
elements.previousItem.addEventListener("click", () => selectAdjacentItem(-1));
elements.nextItem.addEventListener("click", () => selectAdjacentItem(1));
elements.deleteCurrentItem.addEventListener("click", () => deleteLibraryItem(state.selectedVideoId));
elements.previewOfflineClip.addEventListener("click", previewSelection);
elements.playClip.addEventListener("click", previewSelection);
elements.pauseClip.addEventListener("click", () => {
  elements.offlinePlayer.pause();
  stopSelectionPreview();
});
elements.jumpBack.addEventListener("click", () => jumpPlayer(-5));
elements.jumpForward.addEventListener("click", () => jumpPlayer(5));
elements.markStart.addEventListener("click", () => setPointFromPlayer("start"));
elements.markEnd.addEventListener("click", () => setPointFromPlayer("end"));
elements.exportOfflineClip.addEventListener("click", exportOfflineClip);
elements.offlineMp4Option.addEventListener("click", () => setFormat("mp4"));
elements.offlineMp3Option.addEventListener("click", () => setFormat("mp3"));
elements.offlineMp4Quality.addEventListener("change", (event) => {
  state.quality.mp4 = event.target.value;
});
elements.offlineMp3Quality.addEventListener("change", (event) => {
  state.quality.mp3 = event.target.value;
});
elements.libraryQuality.addEventListener("change", (event) => {
  state.sourceQuality = event.target.value;
});
elements.offlineStartInput.addEventListener("change", () => applyTimeInput("start"));
elements.offlineEndInput.addEventListener("change", () => applyTimeInput("end"));
elements.libraryUrl.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    saveFullSource();
  }
});
elements.offlineDownloadReadyLink.addEventListener("click", () => {
  setStatus("Downloading the finished clip...", "success");
});
elements.offlinePlayer.addEventListener("loadedmetadata", () => {
  if (Number.isFinite(elements.offlinePlayer.duration) && elements.offlinePlayer.duration > 0) {
    state.duration = Math.round(elements.offlinePlayer.duration);
    state.end = Math.min(Math.max(state.end, MIN_CLIP_LENGTH), state.duration);
    if (state.end <= state.start) {
      state.start = 0;
      state.end = state.duration;
    }
    renderSelection();
  }
});

resetLibraryProgress();
resetExportProgress();
syncQualityControls();
renderSelection();

const presetUrl = new URLSearchParams(window.location.search).get("url");
if (presetUrl) {
  elements.libraryUrl.value = presetUrl;
}

loadLibrary();
