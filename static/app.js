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
  autoDownloadedJobId: null,
  exportRunning: false,
  drag: null,
};

const STEP_ORDER = ["prepare", "download", "render", "ready"];
const MIN_CLIP_LENGTH = 1;
const POLL_INTERVAL_MS = 350;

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
  downloadButton: document.getElementById("downloadButton"),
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

function clearJobPolling() {
  if (state.jobPoller) {
    window.clearInterval(state.jobPoller);
    state.jobPoller = null;
  }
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
  const ready = Boolean(state.videoUrl && state.duration > 0 && state.end - state.start >= MIN_CLIP_LENGTH);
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
  elements.progressSteps.forEach((step) => step.className = "progress-step");
}

function updateProgressSteps(job) {
  elements.progressSteps.forEach((step) => step.className = "progress-step");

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
    elements.downloadReadyLink.download = job.file_name || "";
  }

  if (job.status === "complete" && job.download_url && state.autoDownloadedJobId !== job.job_id) {
    state.autoDownloadedJobId = job.job_id;
    triggerDownload(job.download_url, job.file_name || "");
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

function renderVideo(info) {
  stopSelectionPreview();
  clearJobPolling();
  state.videoUrl = info.webpage_url;
  state.videoId = info.id;
  state.duration = info.duration;
  state.start = 0;
  state.end = info.duration;
  state.loadedInputUrl = elements.videoUrl.value.trim();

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
      setExportRunning(false);
      setStatus("Clip export finished. Downloading the file now.", "success");
      return;
    }

    if (payload.status === "error") {
      clearJobPolling();
      setExportRunning(false);
      setStatus(payload.error || payload.detail || "Clip export failed.", "error");
    }
  } catch (error) {
    clearJobPolling();
    setExportRunning(false);
    setStatus(error.message, "error");
  }
}

function startJobPolling(jobId) {
  clearJobPolling();
  pollJob(jobId);
  state.jobPoller = window.setInterval(() => pollJob(jobId), POLL_INTERVAL_MS);
}

async function downloadClip() {
  if (!state.videoUrl || state.duration === 0) {
    setStatus("Load a video before exporting.", "error");
    return;
  }

  setExportRunning(true);
  elements.progressBox.hidden = false;
  elements.downloadReadyLink.hidden = true;
  setStatus("Starting export job...", "");

  try {
    const response = await fetch("/api/download-jobs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        url: state.videoUrl,
        start: state.start,
        end: state.end,
        format: state.format,
        quality: getSelectedQuality(),
      }),
    });

    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "Failed to start the export.");
    }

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

elements.downloadButton.addEventListener("click", downloadClip);

elements.mp4Option.addEventListener("click", () => setFormat("mp4"));

elements.mp3Option.addEventListener("click", () => setFormat("mp3"));

elements.mp4Quality.addEventListener("change", (event) => {
  state.quality.mp4 = event.target.value;
});

elements.mp3Quality.addEventListener("change", (event) => {
  state.quality.mp3 = event.target.value;
});

elements.downloadReadyLink.addEventListener("click", () => {
  setStatus("Downloading the finished clip...", "success");
});

resetProgressUI();
syncQualityControls();
renderSelection();
