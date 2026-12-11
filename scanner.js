"use strict";

const byId = (id) => document.getElementById(id);
const screen = byId("screen");
const camera = byId("camera");
const video = byId("video");
const status = byId("status");
const retry = byId("retry");
const player = byId("player");
const playerMount = byId("player-mount");
const playerOverlay = byId("player-overlay");
const playButton = byId("play-video");
const nextCard = byId("next-card");
const playStatus = byId("play-status");
const clipView = byId("clip");
const clipStatus = byId("clip-status");
const clipBack = byId("clip-back");
const cardIdPattern = /^[a-zA-Z0-9_-]+$/;
const canvas = document.createElement("canvas");
const context = canvas.getContext("2d", { willReadFrequently: true });

let stream;
let timer;
let revision = 0;
let catalogRequest;
let youtubeRequest;
let disposeVideo;

function stopCamera() {
  revision++;
  clearTimeout(timer);
  stream?.getTracks().forEach((track) => track.stop());
  stream = undefined;
  video.srcObject = null;
  camera.classList.remove("live");
  byId("camera-label").hidden = false;
}

function readCode(source, width, height, limit, aspectRatio) {
  const inputWidth = Math.min(width, height * aspectRatio);
  const inputHeight = Math.min(height, width / aspectRatio);
  const scale = Math.min(1, limit / Math.max(inputWidth, inputHeight));
  canvas.width = Math.max(1, Math.round(inputWidth * scale));
  canvas.height = Math.max(1, Math.round(inputHeight * scale));
  context.drawImage(source, (width - inputWidth) / 2, (height - inputHeight) / 2,
    inputWidth, inputHeight, 0, 0, canvas.width, canvas.height);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  return window.jsQR(pixels.data, pixels.width, pixels.height);
}

function scanFrame(run) {
  if (run !== revision) return;
  if (video.readyState >= 2 && video.videoWidth && video.videoHeight && video.clientWidth && video.clientHeight) {
    const aspectRatio = video.clientWidth / video.clientHeight;
    const code = readCode(video, video.videoWidth, video.videoHeight, 800, aspectRatio);
    if (code) {
      openCard(code.data, true);
      return;
    }
  }
  timer = setTimeout(() => scanFrame(run), 150);
}

function prepareScan() {
  stopCamera();
  camera.hidden = false;
  retry.hidden = true;
  retry.textContent = "Starta kameran";
  return revision;
}

async function startCamera() {
  const run = prepareScan();
  status.textContent = "Startar kameran…";
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera unavailable");
    const opened = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 960 } }
    });
    if (run !== revision) {
      opened.getTracks().forEach((track) => track.stop());
      return;
    }
    stream = opened;
    opened.getVideoTracks()[0]?.addEventListener("ended", () => {
      if (run !== revision) return;
      stopCamera();
      retry.hidden = false;
      status.textContent = "Kameran har stängts av. Starta kameran igen.";
    });
    video.srcObject = stream;
    await video.play();
    if (run !== revision) return;
    camera.classList.add("live");
    byId("camera-label").hidden = true;
    status.textContent = "";
    scanFrame(run);
  } catch (error) {
    if (run !== revision) return;
    stopCamera();
    retry.hidden = false;
    status.textContent = error.name === "NotAllowedError"
      ? "Tillåt kameraåtkomst i webbläsaren och försök igen."
      : "Kameran kunde inte startas. Försök igen.";
  }
}

function readCardId(payload, allowedSite) {
  let address;
  try {
    address = new URL(payload.trim());
  } catch {
    return null;
  }
  const { pathname, searchParams } = address;
  const basePath = allowedSite.pathname.replace(/\/index\.html$/, "/").replace(/\/+$/, "");
  const matchesPath = pathname === basePath || pathname.startsWith(basePath + "/");
  if (address.origin !== allowedSite.origin || address.username || address.password || !matchesPath) {
    return null;
  }
  const ids = searchParams.getAll("id");
  return ids.length === 1 ? ids[0] : null;
}

async function fetchCatalog() {
  const response = await fetch("./clips.json", { cache: "no-cache" });
  if (!response.ok) throw new Error("Missing clip list");
  const data = await response.json();
  if (!Array.isArray(data?.clips) || typeof data.allowedCardSite !== "string" || !data.allowedCardSite.trim()) {
    throw new Error("Invalid clip list");
  }
  const allowedSite = new URL(data.allowedCardSite, window.location.href);
  if (!["https:", "http:"].includes(allowedSite.protocol) || allowedSite.username || allowedSite.password
      || allowedSite.search || allowedSite.hash) {
    throw new Error("Invalid card site");
  }

  const clips = new Map();
  for (const clip of data.clips) {
    const ratio = typeof clip?.aspectRatio === "string"
      && /^([1-9]\d{0,3}):([1-9]\d{0,3})$/.exec(clip.aspectRatio);
    const valid = typeof clip?.id === "string" && cardIdPattern.test(clip.id)
      && !clips.has(clip.id) && typeof clip.active === "boolean"
      && typeof clip.youtubeId === "string" && /^[A-Za-z0-9_-]{11}$/.test(clip.youtubeId)
      && Number.isSafeInteger(clip.start) && clip.start >= 0
      && Number.isSafeInteger(clip.stop) && clip.stop > clip.start && ratio;
    if (!valid) throw new Error("Invalid clip entry");
    clips.set(clip.id, { ...clip, ratio: Number(ratio[1]) / Number(ratio[2]) });
  }
  return { allowedSite, clips };
}

function getCatalog() {
  catalogRequest ??= fetchCatalog().catch((error) => {
    catalogRequest = undefined;
    throw error;
  });
  return catalogRequest;
}

function showClipView() {
  screen.classList.remove("scanning");
  screen.classList.add("watching");
  byId("instruction").hidden = true;
  byId("launch").hidden = true;
  byId("scanner").hidden = true;
  clipView.hidden = false;
  byId("clip-title").focus();
}

function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  youtubeRequest ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    const timeout = setTimeout(fail, 15000);
    function fail() {
      clearTimeout(timeout);
      script.remove();
      reject(new Error("YouTube API unavailable"));
    }
    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timeout);
      resolve(window.YT);
    };
    script.src = "https://www.youtube.com/iframe_api";
    script.onerror = fail;
    document.head.append(script);
  }).catch((error) => {
    youtubeRequest = undefined;
    throw error;
  });
  return youtubeRequest;
}

function clearVideo() {
  disposeVideo?.();
  disposeVideo = undefined;
  playerMount.replaceChildren();
  player.hidden = true;
}

async function mountVideo(clip) {
  let videoPlayer;
  let readyTimeout;
  let disposed = false;
  let completedViewings = 0;
  let playback = "idle";
  const maxViewings = 2;

  function showError(text) {
    clearTimeout(readyTimeout);
    playerOverlay.hidden = false;
    playButton.hidden = true;
    playStatus.textContent = text;
  }

  disposeVideo = () => {
    disposed = true;
    clearTimeout(readyTimeout);
    playButton.onclick = null;
    videoPlayer?.destroy();
  };

  player.style.setProperty("--clip-ratio", clip.ratio);
  playerOverlay.hidden = false;
  playButton.hidden = false;
  nextCard.hidden = true;
  playButton.disabled = true;
  playButton.textContent = "Spela klippet";
  playStatus.textContent = "Laddar klippet…";
  player.hidden = false;

  try {
    const youtube = await loadYouTubeApi();
    if (disposed) return;
    const mount = document.createElement("div");
    playerMount.append(mount);
    readyTimeout = setTimeout(() => {
      showError("YouTube-spelaren kunde inte laddas.");
    }, 15000);
    videoPlayer = new youtube.Player(mount, {
      host: "https://www.youtube-nocookie.com",
      width: "100%",
      height: "100%",
      videoId: clip.youtubeId,
      playerVars: {
        start: clip.start,
        end: clip.stop,
        autoplay: 0,
        controls: 0,
        disablekb: 1,
        playsinline: 1,
        rel: 0,
        origin: window.location.origin
      },
      events: {
        onReady(event) {
          if (disposed) return;
          clearTimeout(readyTimeout);
          const frame = event.target.getIframe();
          frame.title = "Filmklipp från YouTube";
          frame.tabIndex = -1;
          playStatus.textContent = "";
          playButton.hidden = false;
          playButton.disabled = false;
          playButton.onclick = () => {
            if (playback !== "idle" || completedViewings >= maxViewings) return;
            playback = "starting";
            playButton.disabled = true;
            playStatus.textContent = "Startar klippet…";
            videoPlayer.playVideo();
          };
        },
        onStateChange(event) {
          if (disposed) return;
          if (event.data === youtube.PlayerState.CUED && playback === "cueing") {
            playback = "idle";
            playStatus.textContent = "";
            playButton.disabled = false;
            playButton.focus();
          }
          if (event.data === youtube.PlayerState.PLAYING && playback === "starting") {
            playback = "playing";
            playStatus.textContent = "";
            playerOverlay.hidden = true;
          }
          if (event.data === youtube.PlayerState.ENDED && playback === "playing") {
            completedViewings++;
            playerOverlay.hidden = false;
            if (completedViewings < maxViewings) {
              playback = "cueing";
              playButton.textContent = "Spela igen";
              playStatus.textContent = "Förbereder omspelning…";
              videoPlayer.cueVideoById({
                videoId: clip.youtubeId,
                startSeconds: clip.start,
                endSeconds: clip.stop
              });
            } else {
              playback = "idle";
              playButton.hidden = true;
              playStatus.textContent = "";
              nextCard.hidden = false;
              nextCard.focus();
            }
          }
        },
        onAutoplayBlocked() {
          if (disposed || playback !== "starting") return;
          playback = "idle";
          playerOverlay.hidden = false;
          playStatus.textContent = "Uppspelningen blockerades. Tryck på knappen för att försöka igen.";
          playButton.disabled = false;
        },
        onError() {
          if (disposed) return;
          playback = "idle";
          showError("Klippet kunde inte spelas upp.");
        }
      }
    });
  } catch {
    if (!disposed) showError("YouTube-spelaren kunde inte laddas.");
  }
}

async function openCard(value, fromScan = false) {
  stopCamera();
  const run = revision;
  const message = fromScan ? status : clipStatus;
  if (!fromScan) showClipView();

  retry.hidden = true;
  clipBack.hidden = true;
  clearVideo();
  message.textContent = "Hämtar filmklippet…";

  let error;
  let clip;
  try {
    const { allowedSite, clips } = await getCatalog();
    const id = fromScan ? readCardId(value, allowedSite) : value;
    clip = clips.get(id);
    if (!clip) error = "Kortet hittades inte";
    else if (!clip.active) error = "Filmklippet för kortet är inaktivt.";
  } catch {
    error = "Listan med filmklipp kunde inte läsas.";
  }

  if (run !== revision) return;
  if (error) {
    message.textContent = error;
    if (fromScan) {
      retry.textContent = "Skanna igen";
      retry.hidden = false;
      retry.focus();
    } else {
      clipBack.hidden = false;
    }
    return;
  }
  if (fromScan) {
    const address = new URL(window.location.href);
    address.searchParams.set("id", clip.id);
    window.history.pushState(null, "", address);
    showClipView();
  }
  clipStatus.textContent = "";
  mountVideo(clip);
}

function showLaunch() {
  stopCamera();
  clearVideo();
  screen.classList.remove("scanning", "watching");
  byId("scanner").hidden = true;
  byId("instruction").hidden = true;
  clipView.hidden = true;
  byId("launch").hidden = false;
  byId("scan").focus();
}

function restoreRoute() {
  const id = new URLSearchParams(window.location.search).get("id");
  if (id === null) showLaunch();
  else openCard(id);
}

function showScanner() {
  clearVideo();
  screen.classList.remove("watching");
  screen.classList.add("scanning");
  clipView.hidden = true;
  byId("launch").hidden = true;
  byId("instruction").hidden = false;
  byId("scanner").hidden = false;
  byId("back").focus();
  startCamera();
}

byId("scan").addEventListener("click", showScanner);
nextCard.addEventListener("click", () => {
  const address = new URL(window.location.href);
  address.searchParams.delete("id");
  window.history.replaceState(null, "", address);
  showScanner();
});
byId("back").addEventListener("click", showLaunch);
retry.addEventListener("click", () => {
  byId("back").focus();
  startCamera();
});
window.addEventListener("popstate", restoreRoute);
window.addEventListener("pagehide", stopCamera);
window.addEventListener("pageshow", (event) => {
  if (event.persisted && (clipView.hidden || player.hidden)) restoreRoute();
});
if (new URLSearchParams(window.location.search).has("id")) restoreRoute();
