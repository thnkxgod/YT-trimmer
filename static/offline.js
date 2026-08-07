const offlineState = {
  library: [],
  currentItem: null,
  currentIndex: -1,
  duration: 0,
  start: 0,
  end: 0,
  format: "mp4",
  quality: {
    mp4: "balanced",
    mp3: "balanced",
  },
  libraryRunning: false,
  exportRunning: false,
  libraryJobId: "",
  exportJobId: "",
  libraryJobPoller: null,
  exportJobPoller: null,
  libraryJobPollToken: 0,
  exportJobPollToken: 0,
  autoDownloadedJobId: "",
  settings: null,
  drag: null,
  previewTimer: null,
  previewWatcher: null,
  markerQueue: [],
  queueRunning: false,
  queueCursor: -1,
  activeQueueMarkerId: "",
  overlayImageData: "",
  overlayImageName: "",
  videoPositionX: 0.5,
  videoPositionY: 0.5,
  textPositionX: 0.5,
  textPositionY: 0.92,
  imagePositionX: 0.96,
  imagePositionY: 0.96,
  editorDrag: null,
  afterExportTarget: "",
};

const MIN_CLIP_LENGTH = 1;
const POLL_INTERVAL_MS = 350;
const LIBRARY_STEP_ORDER = ["prepare", "download", "finalize", "ready"];
const EXPORT_STEP_ORDER = ["prepare", "render", "ready"];
const DEFAULT_STUDIO_SETTINGS = {
  auto_open_downloads: true,
  continue_queue_on_error: true,
  default_library_quality: "balanced",
  default_mp4_quality: "balanced",
  default_mp3_quality: "balanced",
  default_canvas_preset: "source",
};

const elements = {
  libraryUrl: document.getElementById("libraryUrl"),
  saveToLibrary: document.getElementById("saveToLibrary"),
  libraryQuality: document.getElementById("libraryQuality"),
  libraryProgressBox: document.getElementById("libraryProgressBox"),
  libraryProgressStage: document.getElementById("libraryProgressStage"),
  libraryProgressPercent: document.getElementById("libraryProgressPercent"),
  libraryProgressFill: document.getElementById("libraryProgressFill"),
  libraryProgressDetail: document.getElementById("libraryProgressDetail"),
  libraryProgressSteps: Array.from(document.querySelectorAll("#libraryProgressSteps .progress-step")),
  refreshLibrary: document.getElementById("refreshLibrary"),
  libraryEmpty: document.getElementById("libraryEmpty"),
  libraryList: document.getElementById("libraryList"),
  previousItem: document.getElementById("previousItem"),
  nextItem: document.getElementById("nextItem"),
  deleteCurrentItem: document.getElementById("deleteCurrentItem"),
  offlineEmptyState: document.getElementById("offlineEmptyState"),
  offlineEditor: document.getElementById("offlineEditor"),
  offlinePlayer: document.getElementById("offlinePlayer"),
  editorCanvas: document.getElementById("editorCanvas"),
  editorBackdrop: document.getElementById("editorBackdrop"),
  editorVideoLayer: document.getElementById("editorVideoLayer"),
  editorImageOverlay: document.getElementById("editorImageOverlay"),
  editorTextOverlay: document.getElementById("editorTextOverlay"),
  editorCropShade: document.getElementById("editorCropShade"),
  editorCropBox: document.getElementById("editorCropBox"),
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
  offlineStartDisplay: document.getElementById("offlineStartDisplay"),
  offlineEndDisplay: document.getElementById("offlineEndDisplay"),
  offlineLengthDisplay: document.getElementById("offlineLengthDisplay"),
  offlineDurationAnchor: document.getElementById("offlineDurationAnchor"),
  offlineTrimRail: document.getElementById("offlineTrimRail"),
  offlineTrimWindow: document.getElementById("offlineTrimWindow"),
  offlineTrimBody: document.getElementById("offlineTrimBody"),
  offlineTrimStartHint: document.getElementById("offlineTrimStartHint"),
  offlineTrimEndHint: document.getElementById("offlineTrimEndHint"),
  offlineStartInput: document.getElementById("offlineStartInput"),
  offlineEndInput: document.getElementById("offlineEndInput"),
  previewOfflineClip: document.getElementById("previewOfflineClip"),
  addOfflineMarker: document.getElementById("addOfflineMarker"),
  orientationHint: document.getElementById("orientationHint"),
  canvasPreset: document.getElementById("canvasPreset"),
  fitMode: document.getElementById("fitMode"),
  backgroundStyle: document.getElementById("backgroundStyle"),
  backgroundColor: document.getElementById("backgroundColor"),
  scalePercent: document.getElementById("scalePercent"),
  textSize: document.getElementById("textSize"),
  overlayText: document.getElementById("overlayText"),
  textPosition: document.getElementById("textPosition"),
  textColor: document.getElementById("textColor"),
  overlayImageFile: document.getElementById("overlayImageFile"),
  overlayImageMeta: document.getElementById("overlayImageMeta"),
  imageScalePercent: document.getElementById("imageScalePercent"),
  imagePosition: document.getElementById("imagePosition"),
  cropEnabled: document.getElementById("cropEnabled"),
  cropLeft: document.getElementById("cropLeft"),
  cropTop: document.getElementById("cropTop"),
  cropWidth: document.getElementById("cropWidth"),
  cropHeight: document.getElementById("cropHeight"),
  resetEditorSettings: document.getElementById("resetEditorSettings"),
  clearOverlayImage: document.getElementById("clearOverlayImage"),
  offlineMp4Option: document.getElementById("offlineMp4Option"),
  offlineMp3Option: document.getElementById("offlineMp3Option"),
  offlineMp4QualityGroup: document.getElementById("offlineMp4QualityGroup"),
  offlineMp3QualityGroup: document.getElementById("offlineMp3QualityGroup"),
  offlineMp4Quality: document.getElementById("offlineMp4Quality"),
  offlineMp3Quality: document.getElementById("offlineMp3Quality"),
  exportOfflineClip: document.getElementById("exportOfflineClip"),
  submitOfflineToUpload: document.getElementById("submitOfflineToUpload"),
  offlineMarkerQueueCount: document.getElementById("offlineMarkerQueueCount"),
  offlineMarkerQueueEmpty: document.getElementById("offlineMarkerQueueEmpty"),
  offlineMarkerQueueList: document.getElementById("offlineMarkerQueueList"),
  exportOfflineQueue: document.getElementById("exportOfflineQueue"),
  clearOfflineQueue: document.getElementById("clearOfflineQueue"),
  offlineQueueStatus: document.getElementById("offlineQueueStatus"),
  offlineExportProgressBox: document.getElementById("offlineExportProgressBox"),
  offlineExportStage: document.getElementById("offlineExportStage"),
  offlineExportPercent: document.getElementById("offlineExportPercent"),
  offlineExportFill: document.getElementById("offlineExportFill"),
  offlineExportDetail: document.getElementById("offlineExportDetail"),
  offlineExportSteps: Array.from(document.querySelectorAll("#offlineExportSteps .progress-step")),
  offlineDownloadReadyLink: document.getElementById("offlineDownloadReadyLink"),
  offlineStatus: document.getElementById("offlineStatus"),
};

function setStatus(message, tone = "") {
  elements.offlineStatus.textContent = message;
  elements.offlineStatus.className = `status-text${tone ? ` ${tone}` : ""}`;
}

function setQueueStatus(message, tone = "") {
  elements.offlineQueueStatus.textContent = message;
  elements.offlineQueueStatus.className = `status-text compact-status${tone ? ` ${tone}` : ""}`;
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

function studioSetting(key) {
  if (offlineState.settings && key in offlineState.settings) {
    return offlineState.settings[key];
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
  offlineState.settings = payload || {};
  offlineState.quality.mp4 = payload.default_mp4_quality || DEFAULT_STUDIO_SETTINGS.default_mp4_quality;
  offlineState.quality.mp3 = payload.default_mp3_quality || DEFAULT_STUDIO_SETTINGS.default_mp3_quality;
  elements.libraryQuality.value = payload.default_library_quality || DEFAULT_STUDIO_SETTINGS.default_library_quality;
  syncQualityControls();
  resetEditorSettings();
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

function defaultEditorSettings() {
  return {
    canvasPreset: studioSetting("default_canvas_preset") || "source",
    fitMode: "contain",
    backgroundStyle: "solid",
    backgroundColor: "#101820",
    scalePercent: 100,
    overlayText: "",
    textSize: 56,
    textPosition: "bottom",
    textColor: "#ffffff",
    imageScalePercent: 100,
    imagePosition: "bottom-right",
    cropEnabled: false,
    cropLeft: 0,
    cropTop: 0,
    cropWidth: 1,
    cropHeight: 1,
    videoPositionX: 0.5,
    videoPositionY: 0.5,
    textPositionX: 0.5,
    textPositionY: 0.92,
    imagePositionX: 0.96,
    imagePositionY: 0.96,
  };
}

function clampUnit(value, fallback = 0.5) {
  const numeric = Number(value);
  if (Number.isNaN(numeric)) {
    return fallback;
  }
  return Math.max(0, Math.min(1, numeric));
}

function defaultTextAnchor(position) {
  if (position === "top") {
    return { x: 0.5, y: 0.08 };
  }
  if (position === "center") {
    return { x: 0.5, y: 0.5 };
  }
  return { x: 0.5, y: 0.92 };
}

function defaultImageAnchor(position) {
  if (position === "top-left") {
    return { x: 0.04, y: 0.04 };
  }
  if (position === "top-right") {
    return { x: 0.96, y: 0.04 };
  }
  if (position === "bottom-left") {
    return { x: 0.04, y: 0.96 };
  }
  if (position === "center") {
    return { x: 0.5, y: 0.5 };
  }
  return { x: 0.96, y: 0.96 };
}

function centeredOffset(containerSize, itemSize, unitValue) {
  const unclamped = containerSize * unitValue - itemSize / 2;
  if (itemSize <= containerSize) {
    return Math.max(0, Math.min(unclamped, containerSize - itemSize));
  }
  return Math.max(containerSize - itemSize, Math.min(unclamped, 0));
}

function editorCanvasAspectRatio() {
  const preset = elements.canvasPreset.value;
  if (preset === "landscape") {
    return 16 / 9;
  }
  if (preset === "shorts") {
    return 9 / 16;
  }
  if (preset === "square") {
    return 1;
  }
  const videoWidth = Number(elements.offlinePlayer.videoWidth) || 16;
  const videoHeight = Number(elements.offlinePlayer.videoHeight) || 9;
  return videoHeight ? videoWidth / videoHeight : 16 / 9;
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
  return `offline-marker-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

function updateOverlayImageMeta() {
  elements.overlayImageMeta.textContent = offlineState.overlayImageName
    ? `Selected image: ${offlineState.overlayImageName}`
    : "Optional logo or image overlay for MP4 exports.";
}

function updateOrientationHint() {
  const preset = elements.canvasPreset.value;
  const clipLength = Math.max(0, offlineState.end - offlineState.start);
  if (offlineState.format === "mp3") {
    elements.orientationHint.textContent = "Audio export";
    return;
  }

  if (preset === "shorts") {
    elements.orientationHint.textContent = clipLength <= 180
      ? "Portrait export, Shorts candidate"
      : "Portrait export, too long for Shorts";
    return;
  }

  if (preset === "square") {
    elements.orientationHint.textContent = clipLength <= 180
      ? "Square export, Shorts candidate"
      : "Square export, standard video";
    return;
  }

  if (preset === "landscape") {
    elements.orientationHint.textContent = "Landscape export, standard video";
    return;
  }

  elements.orientationHint.textContent = "Original aspect output";
}

function updateEditorAvailability() {
  const isMp4 = offlineState.format === "mp4";
  const preset = elements.canvasPreset.value;
  const coverMode = elements.fitMode.value === "cover";
  const disableBackdrop = !isMp4 || preset === "source" || coverMode;
  const disableCropFields = !elements.cropEnabled.checked || !isMp4;

  [
    elements.canvasPreset,
    elements.fitMode,
    elements.backgroundStyle,
    elements.backgroundColor,
    elements.scalePercent,
    elements.textSize,
    elements.overlayText,
    elements.textPosition,
    elements.textColor,
    elements.overlayImageFile,
    elements.imageScalePercent,
    elements.imagePosition,
    elements.cropEnabled,
    elements.cropLeft,
    elements.cropTop,
    elements.cropWidth,
    elements.cropHeight,
    elements.resetEditorSettings,
    elements.clearOverlayImage,
  ].forEach((control) => {
    control.disabled = !isMp4 || offlineState.exportRunning || offlineState.libraryRunning;
  });

  elements.backgroundStyle.disabled = disableBackdrop || offlineState.exportRunning || offlineState.libraryRunning;
  elements.backgroundColor.disabled = disableBackdrop || offlineState.exportRunning || offlineState.libraryRunning;
  elements.cropLeft.disabled = disableCropFields || offlineState.exportRunning || offlineState.libraryRunning;
  elements.cropTop.disabled = disableCropFields || offlineState.exportRunning || offlineState.libraryRunning;
  elements.cropWidth.disabled = disableCropFields || offlineState.exportRunning || offlineState.libraryRunning;
  elements.cropHeight.disabled = disableCropFields || offlineState.exportRunning || offlineState.libraryRunning;

  updateOrientationHint();
  updateEditorPreview();
}

function syncTextAnchorFromControl() {
  const defaults = defaultTextAnchor(elements.textPosition.value);
  offlineState.textPositionX = defaults.x;
  offlineState.textPositionY = defaults.y;
}

function syncImageAnchorFromControl() {
  const defaults = defaultImageAnchor(elements.imagePosition.value);
  offlineState.imagePositionX = defaults.x;
  offlineState.imagePositionY = defaults.y;
}

function updateEditorPreview() {
  const ratio = editorCanvasAspectRatio();
  elements.editorCanvas.style.aspectRatio = `${ratio}`;

  const isMp4 = offlineState.format === "mp4" && Boolean(offlineState.currentItem);
  const cropEnabled = isMp4 && elements.cropEnabled.checked;
  const scale = Number(elements.scalePercent.value || 100) / 100;
  const stageRect = elements.editorCanvas.getBoundingClientRect();
  const stageWidth = stageRect.width || 1;
  const stageHeight = stageRect.height || Math.max(1, stageWidth / ratio);
  const videoWidth = Number(elements.offlinePlayer.videoWidth) || 16;
  const videoHeight = Number(elements.offlinePlayer.videoHeight) || 9;
  const sourceAspect = videoWidth / videoHeight;

  elements.editorBackdrop.style.backgroundColor = elements.backgroundColor.value;
  if (elements.backgroundStyle.value === "blur" && offlineState.currentItem?.thumbnail) {
    elements.editorBackdrop.style.backgroundImage = `url("${offlineState.currentItem.thumbnail}")`;
    elements.editorBackdrop.style.backgroundPosition = "center";
    elements.editorBackdrop.style.backgroundSize = "cover";
    elements.editorBackdrop.style.filter = "blur(24px)";
    elements.editorBackdrop.style.transform = "scale(1.1)";
  } else {
    elements.editorBackdrop.style.backgroundImage = "none";
    elements.editorBackdrop.style.filter = "none";
    elements.editorBackdrop.style.transform = "none";
  }

  let baseWidth = stageWidth;
  let baseHeight = stageHeight;
  if (elements.canvasPreset.value !== "source") {
    const coverMode = elements.fitMode.value === "cover";
    if (coverMode ? sourceAspect > stageWidth / stageHeight : sourceAspect < stageWidth / stageHeight) {
      baseHeight = stageHeight;
      baseWidth = baseHeight * sourceAspect;
    } else {
      baseWidth = stageWidth;
      baseHeight = baseWidth / sourceAspect;
    }
  }
  const layerWidth = baseWidth * scale;
  const layerHeight = baseHeight * scale;
  const layerLeft = centeredOffset(stageWidth, layerWidth, clampUnit(offlineState.videoPositionX, 0.5));
  const layerTop = centeredOffset(stageHeight, layerHeight, clampUnit(offlineState.videoPositionY, 0.5));

  elements.editorVideoLayer.style.left = `${layerLeft}px`;
  elements.editorVideoLayer.style.top = `${layerTop}px`;
  elements.editorVideoLayer.style.width = `${layerWidth}px`;
  elements.editorVideoLayer.style.height = `${layerHeight}px`;
  elements.editorVideoLayer.style.display = offlineState.currentItem ? "flex" : "none";
  elements.offlinePlayer.style.objectFit = elements.fitMode.value === "cover" ? "cover" : "contain";
  elements.offlinePlayer.style.clipPath = cropEnabled
    ? `inset(${Number(elements.cropTop.value || 0) * 100}% ${(1 - Number(elements.cropLeft.value || 0) - Number(elements.cropWidth.value || 1)) * 100}% ${(1 - Number(elements.cropTop.value || 0) - Number(elements.cropHeight.value || 1)) * 100}% ${Number(elements.cropLeft.value || 0) * 100}%)`
    : "none";

  const textValue = elements.overlayText.value.trim();
  elements.editorTextOverlay.hidden = !isMp4 || !textValue;
  if (textValue) {
    elements.editorTextOverlay.textContent = textValue;
    elements.editorTextOverlay.style.fontSize = `${Number(elements.textSize.value || 56)}px`;
    elements.editorTextOverlay.style.color = elements.textColor.value;
    elements.editorTextOverlay.style.left = `${clampUnit(offlineState.textPositionX, 0.5) * stageWidth}px`;
    elements.editorTextOverlay.style.top = `${clampUnit(offlineState.textPositionY, 0.92) * stageHeight}px`;
  }

  elements.editorImageOverlay.hidden = !isMp4 || !offlineState.overlayImageData;
  if (offlineState.overlayImageData) {
    const imageScale = Number(elements.imageScalePercent.value || 100) / 100;
    const imageWidth = Math.max(80, stageWidth * 0.22 * imageScale);
    elements.editorImageOverlay.src = offlineState.overlayImageData;
    elements.editorImageOverlay.style.width = `${imageWidth}px`;
    elements.editorImageOverlay.style.left = `${clampUnit(offlineState.imagePositionX, 0.96) * stageWidth}px`;
    elements.editorImageOverlay.style.top = `${clampUnit(offlineState.imagePositionY, 0.96) * stageHeight}px`;
    elements.editorImageOverlay.style.transform = "translate(-50%, -50%)";
  } else {
    elements.editorImageOverlay.removeAttribute("src");
  }

  elements.editorCropShade.hidden = !cropEnabled || !offlineState.currentItem;
  if (cropEnabled) {
    const cropLeft = Number(elements.cropLeft.value || 0);
    const cropTop = Number(elements.cropTop.value || 0);
    const cropWidth = Number(elements.cropWidth.value || 1);
    const cropHeight = Number(elements.cropHeight.value || 1);
    elements.editorCropBox.style.left = `${layerLeft + layerWidth * cropLeft}px`;
    elements.editorCropBox.style.top = `${layerTop + layerHeight * cropTop}px`;
    elements.editorCropBox.style.width = `${layerWidth * cropWidth}px`;
    elements.editorCropBox.style.height = `${layerHeight * cropHeight}px`;
  }
}

function beginEditorDrag(kind, event) {
  if (!offlineState.currentItem || offlineState.exportRunning || offlineState.libraryRunning || offlineState.format !== "mp4") {
    return;
  }

  const stageRect = elements.editorCanvas.getBoundingClientRect();
  if (!stageRect.width || !stageRect.height) {
    return;
  }

  const cropLeft = Number(elements.cropLeft.value || 0);
  const cropTop = Number(elements.cropTop.value || 0);
  const cropWidth = Number(elements.cropWidth.value || 1);
  const cropHeight = Number(elements.cropHeight.value || 1);
  offlineState.editorDrag = {
    kind,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    stageWidth: stageRect.width,
    stageHeight: stageRect.height,
    videoPositionX: offlineState.videoPositionX,
    videoPositionY: offlineState.videoPositionY,
    textPositionX: offlineState.textPositionX,
    textPositionY: offlineState.textPositionY,
    imagePositionX: offlineState.imagePositionX,
    imagePositionY: offlineState.imagePositionY,
    cropLeft,
    cropTop,
    cropWidth,
    cropHeight,
  };
  event.preventDefault();
}

function handleEditorPointerMove(event) {
  if (!offlineState.editorDrag || event.pointerId !== offlineState.editorDrag.pointerId) {
    return;
  }

  const drag = offlineState.editorDrag;
  const deltaX = (event.clientX - drag.startX) / drag.stageWidth;
  const deltaY = (event.clientY - drag.startY) / drag.stageHeight;

  if (drag.kind === "video") {
    offlineState.videoPositionX = clampUnit(drag.videoPositionX + deltaX, 0.5);
    offlineState.videoPositionY = clampUnit(drag.videoPositionY + deltaY, 0.5);
    elements.editorVideoLayer.classList.add("dragging");
    updateEditorPreview();
    return;
  }

  if (drag.kind === "text") {
    offlineState.textPositionX = clampUnit(drag.textPositionX + deltaX, 0.5);
    offlineState.textPositionY = clampUnit(drag.textPositionY + deltaY, 0.92);
    elements.editorTextOverlay.classList.add("dragging");
    updateEditorPreview();
    return;
  }

  if (drag.kind === "image") {
    offlineState.imagePositionX = clampUnit(drag.imagePositionX + deltaX, 0.96);
    offlineState.imagePositionY = clampUnit(drag.imagePositionY + deltaY, 0.96);
    elements.editorImageOverlay.classList.add("dragging");
    updateEditorPreview();
    return;
  }

  if (!elements.cropEnabled.checked) {
    return;
  }

  let left = drag.cropLeft;
  let top = drag.cropTop;
  let width = drag.cropWidth;
  let height = drag.cropHeight;

  if (drag.kind === "crop-move") {
    left = clampUnit(drag.cropLeft + deltaX, drag.cropLeft);
    top = clampUnit(drag.cropTop + deltaY, drag.cropTop);
    left = Math.min(left, 1 - width);
    top = Math.min(top, 1 - height);
  } else {
    if (drag.kind.includes("w")) {
      left = clampUnit(drag.cropLeft + deltaX, drag.cropLeft);
      width = Math.max(0.1, drag.cropWidth - (left - drag.cropLeft));
    }
    if (drag.kind.includes("e")) {
      width = Math.max(0.1, Math.min(1 - drag.cropLeft, drag.cropWidth + deltaX));
    }
    if (drag.kind.includes("n")) {
      top = clampUnit(drag.cropTop + deltaY, drag.cropTop);
      height = Math.max(0.1, drag.cropHeight - (top - drag.cropTop));
    }
    if (drag.kind.includes("s")) {
      height = Math.max(0.1, Math.min(1 - drag.cropTop, drag.cropHeight + deltaY));
    }
    if (left + width > 1) {
      width = 1 - left;
    }
    if (top + height > 1) {
      height = 1 - top;
    }
  }

  elements.cropLeft.value = String(Math.max(0, left).toFixed(4));
  elements.cropTop.value = String(Math.max(0, top).toFixed(4));
  elements.cropWidth.value = String(Math.max(0.1, width).toFixed(4));
  elements.cropHeight.value = String(Math.max(0.1, height).toFixed(4));
  elements.editorCropBox.classList.add("dragging");
  updateEditorPreview();
}

function endEditorDrag(event) {
  if (!offlineState.editorDrag || event.pointerId !== offlineState.editorDrag.pointerId) {
    return;
  }

  offlineState.editorDrag = null;
  elements.editorVideoLayer.classList.remove("dragging");
  elements.editorTextOverlay.classList.remove("dragging");
  elements.editorImageOverlay.classList.remove("dragging");
  elements.editorCropBox.classList.remove("dragging");
}

function resetEditorSettings() {
  const defaults = defaultEditorSettings();
  elements.canvasPreset.value = defaults.canvasPreset;
  elements.fitMode.value = defaults.fitMode;
  elements.backgroundStyle.value = defaults.backgroundStyle;
  elements.backgroundColor.value = defaults.backgroundColor;
  elements.scalePercent.value = String(defaults.scalePercent);
  elements.overlayText.value = defaults.overlayText;
  elements.textSize.value = String(defaults.textSize);
  elements.textPosition.value = defaults.textPosition;
  elements.textColor.value = defaults.textColor;
  elements.imageScalePercent.value = String(defaults.imageScalePercent);
  elements.imagePosition.value = defaults.imagePosition;
  elements.cropEnabled.checked = defaults.cropEnabled;
  elements.cropLeft.value = String(defaults.cropLeft);
  elements.cropTop.value = String(defaults.cropTop);
  elements.cropWidth.value = String(defaults.cropWidth);
  elements.cropHeight.value = String(defaults.cropHeight);
  offlineState.videoPositionX = defaults.videoPositionX;
  offlineState.videoPositionY = defaults.videoPositionY;
  offlineState.textPositionX = defaults.textPositionX;
  offlineState.textPositionY = defaults.textPositionY;
  offlineState.imagePositionX = defaults.imagePositionX;
  offlineState.imagePositionY = defaults.imagePositionY;
  offlineState.overlayImageData = "";
  offlineState.overlayImageName = "";
  elements.overlayImageFile.value = "";
  updateOverlayImageMeta();
  updateEditorAvailability();
}

function readRenderOptions() {
  return {
    canvas_preset: elements.canvasPreset.value,
    fit_mode: elements.fitMode.value,
    background_style: elements.backgroundStyle.value,
    background_color: elements.backgroundColor.value,
    scale_percent: Number(elements.scalePercent.value || 100),
    overlay_text: elements.overlayText.value.trim(),
    text_size: Number(elements.textSize.value || 56),
    text_position: elements.textPosition.value,
    text_position_x: clampUnit(offlineState.textPositionX, 0.5),
    text_position_y: clampUnit(offlineState.textPositionY, 0.92),
    text_color: elements.textColor.value,
    overlay_image_data: offlineState.overlayImageData,
    overlay_image_name: offlineState.overlayImageName,
    image_scale_percent: Number(elements.imageScalePercent.value || 100),
    image_position: elements.imagePosition.value,
    image_position_x: clampUnit(offlineState.imagePositionX, 0.96),
    image_position_y: clampUnit(offlineState.imagePositionY, 0.96),
    crop_enabled: elements.cropEnabled.checked,
    crop_left: Number(elements.cropLeft.value || 0),
    crop_top: Number(elements.cropTop.value || 0),
    crop_width: Number(elements.cropWidth.value || 1),
    crop_height: Number(elements.cropHeight.value || 1),
    video_position_x: clampUnit(offlineState.videoPositionX, 0.5),
    video_position_y: clampUnit(offlineState.videoPositionY, 0.5),
  };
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

function clearLibraryPolling() {
  if (offlineState.libraryJobPoller != null) {
    window.clearTimeout(offlineState.libraryJobPoller);
  }
  offlineState.libraryJobPoller = null;
  offlineState.libraryJobPollToken += 1;
}

function clearExportPolling() {
  if (offlineState.exportJobPoller != null) {
    window.clearTimeout(offlineState.exportJobPoller);
  }
  offlineState.exportJobPoller = null;
  offlineState.exportJobPollToken += 1;
}

function clearPreviewTimer() {
  if (offlineState.previewTimer) {
    window.clearTimeout(offlineState.previewTimer);
    offlineState.previewTimer = null;
  }
}

function stopPreviewWatcher() {
  clearPreviewTimer();
  if (offlineState.previewWatcher) {
    window.clearInterval(offlineState.previewWatcher);
    offlineState.previewWatcher = null;
  }
}

function clearCurrentItem() {
  stopPreviewWatcher();
  offlineState.currentItem = null;
  offlineState.currentIndex = -1;
  offlineState.duration = 0;
  offlineState.start = 0;
  offlineState.end = 0;
  resetMarkerQueue();
  elements.offlinePlayer.pause();
  elements.offlinePlayer.removeAttribute("src");
  elements.offlinePlayer.load();
  elements.offlineEmptyState.hidden = false;
  elements.offlineEditor.hidden = true;
  elements.offlineThumbnail.hidden = true;
  elements.offlineThumbnail.removeAttribute("src");
  elements.offlineTitle.textContent = "";
  elements.offlineLink.removeAttribute("href");
  elements.offlineSourceMeta.textContent = "";
  renderSelection();
  renderLibraryList();
}

function getSelectedQuality() {
  return offlineState.quality[offlineState.format];
}

function syncQualityControls() {
  elements.offlineMp4QualityGroup.hidden = offlineState.format !== "mp4";
  elements.offlineMp3QualityGroup.hidden = offlineState.format !== "mp3";
  elements.offlineMp4Quality.value = offlineState.quality.mp4;
  elements.offlineMp3Quality.value = offlineState.quality.mp3;
  elements.offlineMp4Option.classList.toggle("active", offlineState.format === "mp4");
  elements.offlineMp3Option.classList.toggle("active", offlineState.format === "mp3");
}

function currentSelectionReady() {
  return Boolean(offlineState.currentItem && offlineState.duration > 0 && offlineState.end - offlineState.start >= MIN_CLIP_LENGTH);
}

function clampStart(value) {
  return Math.max(0, Math.min(value, offlineState.end - MIN_CLIP_LENGTH));
}

function clampEnd(value) {
  return Math.min(offlineState.duration, Math.max(value, offlineState.start + MIN_CLIP_LENGTH));
}

function setStart(value) {
  offlineState.start = clampStart(Math.round(value));
  renderSelection();
}

function setEnd(value) {
  offlineState.end = clampEnd(Math.round(value));
  renderSelection();
}

function setSelectionWindow(start, end) {
  offlineState.start = Math.max(0, Math.round(start));
  offlineState.end = Math.min(offlineState.duration, Math.max(Math.round(end), offlineState.start + MIN_CLIP_LENGTH));
  renderSelection();
}

function setFormat(format) {
  offlineState.format = format;
  syncQualityControls();
  renderSelection();
}

function setLibraryRunning(isRunning) {
  offlineState.libraryRunning = isRunning;
  elements.libraryUrl.disabled = isRunning || offlineState.exportRunning;
  elements.libraryQuality.disabled = isRunning || offlineState.exportRunning;
  elements.saveToLibrary.disabled = isRunning || offlineState.exportRunning;
  elements.refreshLibrary.disabled = isRunning || offlineState.exportRunning;
  renderLibraryList();
}

function setExportRunning(isRunning) {
  offlineState.exportRunning = isRunning;
  elements.libraryUrl.disabled = isRunning || offlineState.libraryRunning;
  elements.libraryQuality.disabled = isRunning || offlineState.libraryRunning;
  elements.saveToLibrary.disabled = isRunning || offlineState.libraryRunning;
  elements.refreshLibrary.disabled = isRunning || offlineState.libraryRunning;
  elements.exportOfflineClip.disabled = !currentSelectionReady() || isRunning || offlineState.libraryRunning;
  elements.addOfflineMarker.disabled = !currentSelectionReady() || isRunning || offlineState.libraryRunning;
  elements.previewOfflineClip.disabled = !currentSelectionReady() || isRunning;
  elements.markStart.disabled = !offlineState.currentItem || isRunning;
  elements.markEnd.disabled = !offlineState.currentItem || isRunning;
  elements.offlineMp4Option.disabled = isRunning || offlineState.libraryRunning;
  elements.offlineMp3Option.disabled = isRunning || offlineState.libraryRunning;
  elements.offlineMp4Quality.disabled = isRunning || offlineState.libraryRunning;
  elements.offlineMp3Quality.disabled = isRunning || offlineState.libraryRunning;
  elements.submitOfflineToUpload.disabled = !currentSelectionReady() || isRunning || offlineState.libraryRunning;
  renderSelection();
  renderLibraryList();
  updateEditorAvailability();
}

function renderLibraryList() {
  elements.libraryList.innerHTML = "";
  elements.libraryEmpty.hidden = offlineState.library.length > 0;
  elements.libraryList.hidden = offlineState.library.length === 0;

  offlineState.library.forEach((item, index) => {
    const card = document.createElement("article");
    card.className = `library-card${offlineState.currentItem && offlineState.currentItem.video_id === item.video_id ? " active" : ""}`;

    const mainButton = document.createElement("button");
    mainButton.type = "button";
    mainButton.className = "library-card-main";
    mainButton.disabled = offlineState.exportRunning || offlineState.libraryRunning;
    mainButton.addEventListener("click", () => {
      openLibraryItem(index);
    });

    const title = document.createElement("strong");
    title.textContent = item.title || "Untitled video";
    const uploader = document.createElement("span");
    uploader.textContent = item.uploader || "Unknown channel";
    const meta = document.createElement("small");
    meta.textContent = `${formatTime(item.duration || 0)} | ${item.source_label || "Saved source"} | ${formatBytes(item.source_size || 0)} | ${formatDateTime(item.downloaded_at)}`;
    mainButton.append(title, uploader, meta);

    const actions = document.createElement("div");
    actions.className = "library-card-actions";

    const openButton = document.createElement("button");
    openButton.type = "button";
    openButton.className = "ghost-button compact-button";
    openButton.textContent = "Open";
    openButton.disabled = offlineState.exportRunning || offlineState.libraryRunning;
    openButton.addEventListener("click", () => {
      openLibraryItem(index);
    });

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "ghost-button danger-button compact-button";
    deleteButton.textContent = "Delete";
    deleteButton.disabled = offlineState.exportRunning || offlineState.libraryRunning;
    deleteButton.addEventListener("click", () => {
      void deleteLibraryItem(item.video_id);
    });

    actions.append(openButton, deleteButton);
    card.append(mainButton, actions);
    elements.libraryList.appendChild(card);
  });

  const hasCurrent = Boolean(offlineState.currentItem);
  elements.previousItem.disabled = !hasCurrent || offlineState.currentIndex <= 0 || offlineState.exportRunning || offlineState.libraryRunning;
  elements.nextItem.disabled = !hasCurrent || offlineState.currentIndex >= offlineState.library.length - 1 || offlineState.exportRunning || offlineState.libraryRunning;
  elements.deleteCurrentItem.disabled = !hasCurrent || offlineState.exportRunning || offlineState.libraryRunning;
}

function renderMarkerQueue() {
  elements.offlineMarkerQueueList.innerHTML = "";
  elements.offlineMarkerQueueCount.textContent = `${offlineState.markerQueue.length} marker${offlineState.markerQueue.length === 1 ? "" : "s"}`;
  elements.offlineMarkerQueueEmpty.hidden = offlineState.markerQueue.length > 0;
  elements.offlineMarkerQueueList.hidden = offlineState.markerQueue.length === 0;

  offlineState.markerQueue.forEach((marker, index) => {
    const card = document.createElement("article");
    card.className = `marker-card${marker.id === offlineState.activeQueueMarkerId ? " active" : ""}`;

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
    loadButton.disabled = offlineState.exportRunning || offlineState.libraryRunning;
    loadButton.addEventListener("click", () => {
      setSelectionWindow(marker.start, marker.end);
      scheduleSelectionPreview(0);
    });

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "ghost-button danger-button compact-button";
    removeButton.textContent = "Remove";
    removeButton.disabled = offlineState.exportRunning || offlineState.libraryRunning;
    removeButton.addEventListener("click", () => {
      offlineState.markerQueue = offlineState.markerQueue.filter((entry) => entry.id !== marker.id);
      renderMarkerQueue();
    });

    actions.append(loadButton, removeButton);
    card.append(info, actions);
    elements.offlineMarkerQueueList.appendChild(card);
  });

  elements.exportOfflineQueue.disabled = offlineState.markerQueue.length === 0 || offlineState.exportRunning || offlineState.libraryRunning;
  elements.clearOfflineQueue.disabled = offlineState.markerQueue.length === 0 || offlineState.exportRunning || offlineState.libraryRunning;
}

function renderSelection() {
  const ready = currentSelectionReady();
  elements.exportOfflineClip.disabled = !ready || offlineState.exportRunning || offlineState.libraryRunning;
  elements.submitOfflineToUpload.disabled = !ready || offlineState.exportRunning || offlineState.libraryRunning;
  elements.addOfflineMarker.disabled = !ready || offlineState.exportRunning || offlineState.libraryRunning;
  elements.previewOfflineClip.disabled = !ready || offlineState.exportRunning;

  elements.offlineStartDisplay.textContent = formatTime(offlineState.start);
  elements.offlineEndDisplay.textContent = formatTime(offlineState.end);
  elements.offlineLengthDisplay.textContent = formatTime(Math.max(0, offlineState.end - offlineState.start));
  elements.offlineDurationAnchor.textContent = formatTime(offlineState.duration);
  elements.offlineTrimStartHint.textContent = `Start ${formatTime(offlineState.start)}`;
  elements.offlineTrimEndHint.textContent = `End ${formatTime(offlineState.end)}`;
  elements.offlineStartInput.value = formatTime(offlineState.start);
  elements.offlineEndInput.value = formatTime(offlineState.end);

  const duration = Math.max(offlineState.duration, MIN_CLIP_LENGTH);
  const left = offlineState.duration ? (offlineState.start / duration) * 100 : 0;
  const width = offlineState.duration ? ((offlineState.end - offlineState.start) / duration) * 100 : 100;
  elements.offlineTrimWindow.style.left = `${left}%`;
  elements.offlineTrimWindow.style.width = `${Math.max(width, 6)}%`;
  elements.offlineTrimBody.textContent = offlineState.duration ? `Move ${formatTime(offlineState.end - offlineState.start)} clip` : "Drag selection";

  renderMarkerQueue();
  updateEditorAvailability();
  updateEditorPreview();
}

function updateProgressSteps(stepElements, order, job) {
  stepElements.forEach((step) => {
    step.className = "progress-step";
  });

  const currentIndex = order.indexOf(job.stage_key);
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

function resetLibraryProgressUI() {
  clearLibraryPolling();
  offlineState.libraryJobId = "";
  elements.libraryProgressBox.hidden = true;
  elements.libraryProgressStage.textContent = "Idle";
  elements.libraryProgressPercent.textContent = "0%";
  elements.libraryProgressFill.style.width = "0%";
  elements.libraryProgressDetail.textContent = "Progress appears here while the source download runs.";
  elements.libraryProgressSteps.forEach((step) => {
    step.className = "progress-step";
  });
}

function resetExportProgressUI() {
  clearExportPolling();
  offlineState.exportJobId = "";
  offlineState.autoDownloadedJobId = "";
  offlineState.afterExportTarget = "";
  elements.offlineExportProgressBox.hidden = true;
  elements.offlineExportStage.textContent = "Idle";
  elements.offlineExportPercent.textContent = "0%";
  elements.offlineExportFill.style.width = "0%";
  elements.offlineExportDetail.textContent = "Progress appears here while the offline export runs.";
  elements.offlineDownloadReadyLink.hidden = true;
  elements.offlineDownloadReadyLink.href = "#";
  elements.offlineDownloadReadyLink.dataset.downloadUrl = "";
  elements.offlineExportSteps.forEach((step) => {
    step.className = "progress-step";
  });
}

function updateLibraryProgressUI(job) {
  elements.libraryProgressBox.hidden = false;
  elements.libraryProgressStage.textContent = job.stage_label || "Working";
  elements.libraryProgressPercent.textContent = `${job.progress || 0}%`;
  elements.libraryProgressFill.style.width = `${job.progress || 0}%`;
  elements.libraryProgressDetail.textContent = job.error || job.detail || "Working on the source video...";
  updateProgressSteps(elements.libraryProgressSteps, LIBRARY_STEP_ORDER, job);
}

function updateExportProgressUI(job) {
  elements.offlineExportProgressBox.hidden = false;
  elements.offlineExportStage.textContent = job.stage_label || "Working";
  elements.offlineExportPercent.textContent = `${job.progress || 0}%`;
  elements.offlineExportFill.style.width = `${job.progress || 0}%`;
  elements.offlineExportDetail.textContent = job.error || job.detail || "Working on the export...";
  updateProgressSteps(elements.offlineExportSteps, EXPORT_STEP_ORDER, job);

  if (job.download_url) {
    elements.offlineDownloadReadyLink.hidden = false;
    elements.offlineDownloadReadyLink.href = job.download_url;
    elements.offlineDownloadReadyLink.dataset.downloadUrl = job.download_url;
  }

  if (
    shouldAutoOpenDownloads()
    && !offlineState.queueRunning
    && offlineState.afterExportTarget !== "upload"
    && job.status === "complete"
    && job.download_url
    && offlineState.autoDownloadedJobId !== job.job_id
  ) {
    offlineState.autoDownloadedJobId = job.job_id;
    void requestDesktopSave(job.download_url).catch((error) => {
      setStatus(error.message, "error");
    });
  }
}

function playerReady() {
  return Boolean(offlineState.currentItem && Number.isFinite(elements.offlinePlayer.duration));
}

function previewSelection() {
  if (!playerReady() || !currentSelectionReady()) {
    return;
  }

  stopPreviewWatcher();
  elements.offlinePlayer.currentTime = offlineState.start;
  const playPromise = elements.offlinePlayer.play();
  if (playPromise && typeof playPromise.catch === "function") {
    playPromise.catch(() => {});
  }

  offlineState.previewWatcher = window.setInterval(() => {
    if (elements.offlinePlayer.currentTime >= offlineState.end) {
      elements.offlinePlayer.pause();
      stopPreviewWatcher();
    }
  }, 200);
}

function scheduleSelectionPreview(delay = 120) {
  if (!playerReady()) {
    return;
  }

  clearPreviewTimer();
  offlineState.previewTimer = window.setTimeout(() => {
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

function setFromPlayer(kind) {
  if (!playerReady()) {
    setStatus("The offline player is not ready yet.", "error");
    return;
  }

  const current = elements.offlinePlayer.currentTime;
  if (kind === "start") {
    setStart(current);
  } else {
    setEnd(current);
  }
  scheduleSelectionPreview(0);
  setStatus("Trim point updated from the current player position.", "success");
}

function resetMarkerQueue() {
  offlineState.markerQueue = [];
  offlineState.queueRunning = false;
  offlineState.queueCursor = -1;
  offlineState.activeQueueMarkerId = "";
  setQueueStatus("");
}

function openLibraryItem(index) {
  const item = offlineState.library[index];
  if (!item) {
    return;
  }

  stopPreviewWatcher();
  offlineState.currentItem = item;
  offlineState.currentIndex = index;
  offlineState.duration = Math.max(MIN_CLIP_LENGTH, Math.round(Number(item.duration) || 0));
  offlineState.start = 0;
  offlineState.end = offlineState.duration;
  resetMarkerQueue();

  elements.offlineEmptyState.hidden = true;
  elements.offlineEditor.hidden = false;
  elements.offlineTitle.textContent = item.title || "Untitled video";
  elements.offlineLink.href = item.webpage_url || "#";
  elements.offlineSourceMeta.textContent = `${item.uploader || "Unknown channel"} | ${item.source_label || "Saved source"} | ${formatBytes(item.source_size || 0)}`;
  elements.offlineThumbnail.hidden = !item.thumbnail;
  if (item.thumbnail) {
    elements.offlineThumbnail.src = item.thumbnail;
    elements.offlineThumbnail.alt = `${item.title || "Video"} thumbnail`;
  } else {
    elements.offlineThumbnail.removeAttribute("src");
  }

  elements.offlinePlayer.src = `${item.media_url}?v=${Date.now()}`;
  elements.offlinePlayer.load();
  syncQualityControls();
  renderSelection();
  renderLibraryList();
}

async function loadLibrary(preferredVideoId = "") {
  try {
    const payload = await fetchJson("/api/library");
    offlineState.library = payload.items || [];
    renderLibraryList();

    if (offlineState.library.length === 0) {
      clearCurrentItem();
      return;
    }

    const targetVideoId = preferredVideoId || offlineState.currentItem?.video_id || offlineState.library[0].video_id;
    const targetIndex = offlineState.library.findIndex((item) => item.video_id === targetVideoId);
    openLibraryItem(targetIndex > -1 ? targetIndex : 0);
  } catch (error) {
    setStatus(error.message, "error");
  }
}

async function deleteLibraryItem(videoId) {
  try {
    await fetchJson(`/api/library/${videoId}`, { method: "DELETE" });
    setStatus("Offline source deleted from the library.", "success");
    const nextSelection = offlineState.currentItem && offlineState.currentItem.video_id === videoId
      ? ""
      : offlineState.currentItem?.video_id || "";
    await loadLibrary(nextSelection);
  } catch (error) {
    setStatus(error.message, "error");
  }
}

async function pollLibraryJob(jobId) {
  try {
    const payload = await fetchJson(`/api/jobs/${jobId}`);
    updateLibraryProgressUI(payload);

    if (payload.status === "complete") {
      clearLibraryPolling();
      setLibraryRunning(false);
      setStatus("Full source saved to the offline library.", "success");
      await loadLibrary(payload.result?.video_id || "");
      return;
    }

    if (payload.status === "error") {
      clearLibraryPolling();
      setLibraryRunning(false);
      setStatus(payload.error || payload.detail || "Library download failed.", "error");
    }
  } catch (error) {
    clearLibraryPolling();
    setLibraryRunning(false);
    setStatus(error.message, "error");
  }
}

function startLibraryPolling(jobId) {
  clearLibraryPolling();
  const token = offlineState.libraryJobPollToken;

  const tick = async () => {
    try {
      await pollLibraryJob(jobId);
    } finally {
      if (token !== offlineState.libraryJobPollToken || offlineState.libraryJobId !== jobId || offlineState.libraryJobPoller === null) {
        return;
      }
      offlineState.libraryJobPoller = window.setTimeout(tick, POLL_INTERVAL_MS);
    }
  };

  offlineState.libraryJobPoller = 0;
  void tick();
}

async function saveToLibrary() {
  const url = elements.libraryUrl.value.trim();
  if (!url) {
    setStatus("Paste a YouTube URL first.", "error");
    return;
  }

  setLibraryRunning(true);
  resetLibraryProgressUI();
  elements.libraryProgressBox.hidden = false;
  setStatus("Starting the full source download...", "");

  try {
    const payload = await fetchJson("/api/library-jobs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        url,
        quality: elements.libraryQuality.value,
      }),
    });
    offlineState.libraryJobId = payload.job_id;
    updateLibraryProgressUI(payload);
    startLibraryPolling(payload.job_id);
    setStatus("Library download started. Watch the progress below.", "success");
  } catch (error) {
    setLibraryRunning(false);
    setStatus(error.message, "error");
  }
}

async function startSingleExport(start, end) {
  return fetchJson("/api/library-export-jobs", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      video_id: offlineState.currentItem.video_id,
      start,
      end,
      format: offlineState.format,
      quality: getSelectedQuality(),
      render_options: readRenderOptions(),
    }),
  });
}

function openUploadPageForExport(payload) {
  const exportId = payload?.result?.export?.export_id;
  if (!exportId) {
    return false;
  }
  const target = `/upload?export=${encodeURIComponent(exportId)}`;
  window.location.href = target;
  return true;
}

async function handleQueuedExportComplete(payload) {
  const marker = offlineState.markerQueue.find((entry) => entry.id === offlineState.activeQueueMarkerId);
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
    }
    renderMarkerQueue();
  }

  await startQueuedExport(offlineState.queueCursor + 1);
}

async function continueQueueAfterFailure(message) {
  if (shouldContinueQueueOnError()) {
    await startQueuedExport(offlineState.queueCursor + 1);
    return;
  }

  offlineState.queueRunning = false;
  offlineState.queueCursor = -1;
  offlineState.activeQueueMarkerId = "";
  setExportRunning(false);
  setQueueStatus("Offline queue stopped after a failed marker.", "error");
  setStatus(message || "Offline queue stopped because one marker failed.", "error");
  renderMarkerQueue();
}

async function handleQueuedExportError(payload) {
  const marker = offlineState.markerQueue.find((entry) => entry.id === offlineState.activeQueueMarkerId);
  if (marker) {
    marker.status = "error";
    marker.error = payload.error || payload.detail || "Export failed.";
  }
  renderMarkerQueue();
  await continueQueueAfterFailure(payload.error || payload.detail || "Export failed.");
}

async function pollExportJob(jobId) {
  try {
    const payload = await fetchJson(`/api/jobs/${jobId}`);
    updateExportProgressUI(payload);

    if (payload.status === "complete") {
      clearExportPolling();
      if (offlineState.queueRunning) {
        await handleQueuedExportComplete(payload);
      } else {
        setExportRunning(false);
        if (offlineState.afterExportTarget === "upload") {
          offlineState.afterExportTarget = "";
          setStatus("Edited export finished. Opening the upload page...", "success");
          if (openUploadPageForExport(payload)) {
            return;
          }
        }
        setStatus("Offline export finished. The save dialog should open now.", "success");
      }
      return;
    }

    if (payload.status === "error") {
      clearExportPolling();
      if (offlineState.queueRunning) {
        await handleQueuedExportError(payload);
      } else {
        setExportRunning(false);
        setStatus(payload.error || payload.detail || "Offline export failed.", "error");
      }
    }
  } catch (error) {
    clearExportPolling();
    if (offlineState.queueRunning) {
      const marker = offlineState.markerQueue.find((entry) => entry.id === offlineState.activeQueueMarkerId);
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

function startExportPolling(jobId) {
  clearExportPolling();
  const token = offlineState.exportJobPollToken;

  const tick = async () => {
    try {
      await pollExportJob(jobId);
    } finally {
      if (token !== offlineState.exportJobPollToken || offlineState.exportJobId !== jobId || offlineState.exportJobPoller === null) {
        return;
      }
      offlineState.exportJobPoller = window.setTimeout(tick, POLL_INTERVAL_MS);
    }
  };

  offlineState.exportJobPoller = 0;
  void tick();
}

async function startQueuedExport(index) {
  if (index >= offlineState.markerQueue.length) {
    offlineState.queueRunning = false;
    offlineState.queueCursor = -1;
    offlineState.activeQueueMarkerId = "";
    setExportRunning(false);

    const failedCount = offlineState.markerQueue.filter((marker) => marker.status === "error").length;
    if (failedCount > 0) {
      setQueueStatus(`Queue finished with ${failedCount} failed marker${failedCount === 1 ? "" : "s"}.`, "error");
      setStatus("Offline queue finished with some failures. Review the queue for details.", "error");
    } else {
      setQueueStatus("All offline markers finished exporting.", "success");
      setStatus(
        shouldAutoOpenDownloads()
          ? "All queued offline clips finished. The save dialogs should have opened one by one."
          : "All queued offline clips finished and were saved to the export library.",
        "success",
      );
    }
    renderMarkerQueue();
    return;
  }

  const marker = offlineState.markerQueue[index];
  offlineState.queueCursor = index;
  offlineState.activeQueueMarkerId = marker.id;
  marker.status = "running";
  marker.error = "";
  renderMarkerQueue();
  setQueueStatus(`Exporting marker ${index + 1} of ${offlineState.markerQueue.length}.`, "");

  try {
    const payload = await startSingleExport(marker.start, marker.end);
    offlineState.exportJobId = payload.job_id;
    offlineState.autoDownloadedJobId = "";
    updateExportProgressUI(payload);
    startExportPolling(payload.job_id);
  } catch (error) {
    marker.status = "error";
    marker.error = error.message;
    renderMarkerQueue();
    await startQueuedExport(index + 1);
  }
}

function addMarker() {
  if (!currentSelectionReady()) {
    setStatus("Set a valid range before adding it to the queue.", "error");
    return;
  }

  offlineState.markerQueue.push({
    id: buildMarkerId(),
    start: offlineState.start,
    end: offlineState.end,
    status: "queued",
    error: "",
  });
  renderMarkerQueue();
  setQueueStatus("Marker added to the offline export queue.", "success");
}

async function exportCurrentClip() {
  return exportCurrentClipWithTarget("");
}

async function exportCurrentClipWithTarget(target) {
  if (!currentSelectionReady()) {
    setStatus("Open a saved source and choose a valid clip first.", "error");
    return;
  }

  offlineState.queueRunning = false;
  offlineState.activeQueueMarkerId = "";
  setExportRunning(true);
  resetExportProgressUI();
  offlineState.afterExportTarget = target;
  elements.offlineExportProgressBox.hidden = false;
  setStatus("Starting offline export...", "");

  try {
    const payload = await startSingleExport(offlineState.start, offlineState.end);
    offlineState.exportJobId = payload.job_id;
    offlineState.autoDownloadedJobId = "";
    updateExportProgressUI(payload);
    startExportPolling(payload.job_id);
    setStatus(
      target === "upload"
        ? "Rendering the edited clip, then opening the upload page."
        : "Offline export started. Watch the progress below.",
      "success",
    );
  } catch (error) {
    offlineState.afterExportTarget = "";
    setExportRunning(false);
    setStatus(error.message, "error");
  }
}

async function exportMarkerQueue() {
  if (offlineState.markerQueue.length === 0) {
    setQueueStatus("Add at least one marker first.", "error");
    return;
  }

  offlineState.markerQueue = offlineState.markerQueue.map((marker) => ({
    ...marker,
    status: "queued",
    error: "",
  }));
  offlineState.queueRunning = true;
  offlineState.autoDownloadedJobId = "";
  resetExportProgressUI();
  elements.offlineExportProgressBox.hidden = false;
  setExportRunning(true);
  setStatus("Starting queued offline exports...", "");
  await startQueuedExport(0);
}

function beginTrimDrag(kind, event) {
  if (!offlineState.duration || offlineState.exportRunning || offlineState.libraryRunning) {
    return;
  }

  offlineState.drag = {
    kind,
    pointerId: event.pointerId,
    startX: event.clientX,
    start: offlineState.start,
    end: offlineState.end,
  };
  event.preventDefault();
}

function handleTrimPointerMove(event) {
  if (!offlineState.drag || event.pointerId !== offlineState.drag.pointerId) {
    return;
  }

  const railRect = elements.offlineTrimRail.getBoundingClientRect();
  if (!railRect.width) {
    return;
  }

  const deltaSeconds = ((event.clientX - offlineState.drag.startX) / railRect.width) * offlineState.duration;
  if (offlineState.drag.kind === "start") {
    setStart(offlineState.drag.start + deltaSeconds);
    return;
  }

  if (offlineState.drag.kind === "end") {
    setEnd(offlineState.drag.end + deltaSeconds);
    return;
  }

  const span = offlineState.drag.end - offlineState.drag.start;
  const unclampedStart = Math.round(offlineState.drag.start + deltaSeconds);
  const maxStart = Math.max(0, offlineState.duration - span);
  const newStart = Math.max(0, Math.min(unclampedStart, maxStart));
  setSelectionWindow(newStart, newStart + span);
}

function endTrimDrag(event) {
  if (!offlineState.drag || event.pointerId !== offlineState.drag.pointerId) {
    return;
  }

  offlineState.drag = null;
  scheduleSelectionPreview(0);
}

function moveSelectionToPoint(event) {
  if (!offlineState.duration || offlineState.exportRunning || offlineState.libraryRunning) {
    return;
  }

  if (event.target.closest("[data-offline-drag]")) {
    return;
  }

  const railRect = elements.offlineTrimRail.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (event.clientX - railRect.left) / railRect.width));
  const span = Math.max(MIN_CLIP_LENGTH, offlineState.end - offlineState.start);
  const centerPoint = ratio * offlineState.duration;
  const maxStart = Math.max(0, offlineState.duration - span);
  const newStart = Math.max(0, Math.min(Math.round(centerPoint - span / 2), maxStart));
  setSelectionWindow(newStart, newStart + span);
  scheduleSelectionPreview(0);
}

async function loadOverlayImageFile(file) {
  if (!file) {
    offlineState.overlayImageData = "";
    offlineState.overlayImageName = "";
    updateOverlayImageMeta();
    updateEditorPreview();
    return;
  }

  if (file.size > 2 * 1024 * 1024) {
    throw new Error("Overlay image must stay under 2 MB.");
  }

  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Failed to read the selected image."));
    reader.readAsDataURL(file);
  });

  offlineState.overlayImageData = dataUrl;
  offlineState.overlayImageName = file.name || "overlay-image";
  const defaultAnchor = defaultImageAnchor(elements.imagePosition.value);
  offlineState.imagePositionX = defaultAnchor.x;
  offlineState.imagePositionY = defaultAnchor.y;
  updateOverlayImageMeta();
  updateEditorPreview();
}

Array.from(document.querySelectorAll("[data-offline-drag]")).forEach((control) => {
  control.addEventListener("pointerdown", (event) => beginTrimDrag(control.dataset.offlineDrag, event));
});

window.addEventListener("pointermove", handleTrimPointerMove);
window.addEventListener("pointerup", endTrimDrag);
window.addEventListener("pointercancel", endTrimDrag);
window.addEventListener("pointermove", handleEditorPointerMove);
window.addEventListener("pointerup", endEditorDrag);
window.addEventListener("pointercancel", endEditorDrag);
elements.offlineTrimRail.addEventListener("pointerdown", moveSelectionToPoint);
Array.from(document.querySelectorAll("[data-editor-drag]")).forEach((control) => {
  control.addEventListener("pointerdown", (event) => beginEditorDrag(control.dataset.editorDrag, event));
});

elements.saveToLibrary.addEventListener("click", () => {
  void saveToLibrary();
});
elements.libraryUrl.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    void saveToLibrary();
  }
});
elements.refreshLibrary.addEventListener("click", () => {
  void loadLibrary(offlineState.currentItem?.video_id || "");
});
elements.previousItem.addEventListener("click", () => {
  if (offlineState.currentIndex > 0) {
    openLibraryItem(offlineState.currentIndex - 1);
  }
});
elements.nextItem.addEventListener("click", () => {
  if (offlineState.currentIndex < offlineState.library.length - 1) {
    openLibraryItem(offlineState.currentIndex + 1);
  }
});
elements.deleteCurrentItem.addEventListener("click", () => {
  if (offlineState.currentItem) {
    void deleteLibraryItem(offlineState.currentItem.video_id);
  }
});
elements.jumpBack.addEventListener("click", () => {
  elements.offlinePlayer.currentTime = Math.max(0, (elements.offlinePlayer.currentTime || 0) - 5);
});
elements.jumpForward.addEventListener("click", () => {
  elements.offlinePlayer.currentTime = Math.min(offlineState.duration, (elements.offlinePlayer.currentTime || 0) + 5);
});
elements.playClip.addEventListener("click", previewSelection);
elements.pauseClip.addEventListener("click", () => {
  elements.offlinePlayer.pause();
  stopPreviewWatcher();
});
elements.markStart.addEventListener("click", () => setFromPlayer("start"));
elements.markEnd.addEventListener("click", () => setFromPlayer("end"));
elements.offlineStartInput.addEventListener("change", () => applyTimeInput("start"));
elements.offlineEndInput.addEventListener("change", () => applyTimeInput("end"));
elements.previewOfflineClip.addEventListener("click", previewSelection);
elements.addOfflineMarker.addEventListener("click", addMarker);
[
  elements.canvasPreset,
  elements.fitMode,
  elements.backgroundStyle,
  elements.backgroundColor,
  elements.scalePercent,
  elements.textSize,
  elements.overlayText,
  elements.textPosition,
  elements.textColor,
  elements.imageScalePercent,
  elements.imagePosition,
  elements.cropEnabled,
  elements.cropLeft,
  elements.cropTop,
  elements.cropWidth,
  elements.cropHeight,
].forEach((control) => {
  control.addEventListener("change", updateEditorAvailability);
  control.addEventListener("input", updateEditorAvailability);
});
elements.textPosition.addEventListener("change", () => {
  syncTextAnchorFromControl();
  updateEditorPreview();
});
elements.imagePosition.addEventListener("change", () => {
  syncImageAnchorFromControl();
  updateEditorPreview();
});
elements.overlayImageFile.addEventListener("change", (event) => {
  const [file] = Array.from(event.target.files || []);
  void loadOverlayImageFile(file).catch((error) => {
    setStatus(error.message, "error");
    elements.overlayImageFile.value = "";
  });
});
elements.resetEditorSettings.addEventListener("click", () => {
  resetEditorSettings();
  setStatus("Editor settings reset to defaults.", "success");
});
elements.clearOverlayImage.addEventListener("click", () => {
  offlineState.overlayImageData = "";
  offlineState.overlayImageName = "";
  elements.overlayImageFile.value = "";
  updateOverlayImageMeta();
  updateEditorPreview();
});
elements.offlineMp4Option.addEventListener("click", () => setFormat("mp4"));
elements.offlineMp3Option.addEventListener("click", () => setFormat("mp3"));
elements.offlineMp4Quality.addEventListener("change", (event) => {
  offlineState.quality.mp4 = event.target.value;
});
elements.offlineMp3Quality.addEventListener("change", (event) => {
  offlineState.quality.mp3 = event.target.value;
});
elements.exportOfflineClip.addEventListener("click", () => {
  void exportCurrentClip();
});
elements.submitOfflineToUpload.addEventListener("click", () => {
  void exportCurrentClipWithTarget("upload");
});
elements.exportOfflineQueue.addEventListener("click", () => {
  void exportMarkerQueue();
});
elements.clearOfflineQueue.addEventListener("click", () => {
  if (offlineState.exportRunning || offlineState.libraryRunning) {
    return;
  }
  resetMarkerQueue();
  renderMarkerQueue();
});
elements.offlineDownloadReadyLink.addEventListener("click", (event) => {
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
elements.offlinePlayer.addEventListener("loadedmetadata", () => {
  const measuredDuration = Number.isFinite(elements.offlinePlayer.duration)
    ? Math.round(elements.offlinePlayer.duration)
    : offlineState.duration;
  if (measuredDuration > 0 && (!offlineState.currentItem || measuredDuration !== offlineState.duration)) {
    offlineState.duration = measuredDuration;
    offlineState.start = 0;
    offlineState.end = measuredDuration;
    renderSelection();
  }
  updateEditorPreview();
});
window.addEventListener("beforeunload", () => {
  clearLibraryPolling();
  clearExportPolling();
  stopPreviewWatcher();
});

resetLibraryProgressUI();
resetExportProgressUI();
syncQualityControls();
resetEditorSettings();
renderSelection();
renderLibraryList();
void loadStudioSettings();
void loadLibrary();
