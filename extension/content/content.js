// Configuration
let userId = "guest_user";
let currentVideoId = null;
let currentVideoTitle = "";
let currentChannelName = "";
let watchStartTime = null;
let totalWatchDuration = 0;
let lastProgress = 0;
let progressInterval = null;
let homepageInjected = false;
const VEIN_LOGO_URL = typeof chrome !== 'undefined' && chrome.runtime ? chrome.runtime.getURL('icons/icon16.png') : '';

// Inject Google Font (Roboto for YouTube consistency)
const fontLink = document.createElement("link");
fontLink.rel = "stylesheet";
fontLink.href = "https://fonts.googleapis.com/css2?family=Roboto:wght@300;400;500;700&display=swap";
document.head.appendChild(fontLink);

// Retrieve User ID on startup
try {
  chrome.runtime.sendMessage({ action: "getUserId" }, (response) => {
    if (response && response.userId) {
      userId = response.userId;
    } else {
      userId = "guest_user";
    }
    console.log("[Vein] Loaded userId:", userId);
    initExtension();
  });
} catch (err) {
  console.warn("[Vein] Messaging error during initialization, falling back to guest.", err);
  userId = "guest_user";
  initExtension();
}

// Initialize extension script
function initExtension() {
  window.addEventListener("yt-navigate-finish", handlePageChange);
  handlePageChange();
}

function handlePageChange() {
  const url = window.location.href;
  console.log("[Vein] Page changed:", url);

  if (progressInterval) {
    clearInterval(progressInterval);
    progressInterval = null;
  }

  if (currentVideoId && watchStartTime) {
    syncWatchHistory();
  }

  if (url.includes("/watch?v=")) {
    homepageInjected = false;
    setupVideoTracker();
  } else if (url === "https://www.youtube.com/" || url === "https://www.youtube.com" || url.match(/youtube\.com\/\?/)) {
    setupHomepageReplacement();
  } else if (url.includes("/feed/history")) {
    homepageInjected = false;
    setupHistoryPageScraper();
  } else {
    homepageInjected = false;
  }
}

/* ==========================================================================
   VIDEO WATCH HISTORY TRACKER
   ========================================================================== */

function setupVideoTracker() {
  const urlParams = new URLSearchParams(window.location.search);
  currentVideoId = urlParams.get("v");
  watchStartTime = Date.now();
  totalWatchDuration = 0;
  lastProgress = 0;

  console.log("[Vein] Tracking video:", currentVideoId);

  let attempts = 0;
  const detailsInterval = setInterval(() => {
    attempts++;
    const titleEl = document.querySelector("h1.ytd-watch-metadata, h1.title yt-formatted-string");
    const channelEl = document.querySelector("ytd-channel-name a, #owner-name a");

    if ((titleEl && titleEl.innerText) || attempts > 10) {
      currentVideoTitle = titleEl ? titleEl.innerText.trim() : "Unknown Title";
      currentChannelName = channelEl ? channelEl.innerText.trim() : "Unknown Channel";
      clearInterval(detailsInterval);

      console.log("[Vein] Video Title:", currentVideoTitle, "| Channel:", currentChannelName);

      setupProgressTracker();
    }
  }, 500);
}

function setupProgressTracker() {
  progressInterval = setInterval(() => {
    const video = document.querySelector("video");
    if (video && !isNaN(video.duration) && video.duration > 0) {
      totalWatchDuration = Math.round(video.currentTime);
      lastProgress = Math.min(1, video.currentTime / video.duration);
    }
  }, 5000);
}

function syncWatchHistory() {
  const watchEndTime = Date.now();

  if (totalWatchDuration >= 8) {
    const historyItem = {
      video_id: currentVideoId,
      title: currentVideoTitle,
      channel: currentChannelName,
      category: "Education",
      description: "",
      watch_time: totalWatchDuration,
      completion_ratio: lastProgress,
      timestamp: new Date().toISOString()
    };

    console.log("[Vein] Syncing watch log:", historyItem);
    chrome.runtime.sendMessage({
      action: "syncHistory",
      payload: { user_id: userId, history: [historyItem] }
    }, (response) => {
      if (response && response.success) {
        console.log("[Vein] Successfully synced watch data.");
      } else {
        console.warn("[Vein] Failed to sync watch data:", response?.error);
      }
    });
  }

  currentVideoId = null;
  watchStartTime = null;
  totalWatchDuration = 0;
  lastProgress = 0;
}

window.addEventListener("beforeunload", () => {
  if (currentVideoId && watchStartTime) {
    syncWatchHistory();
  }
});


/* ==========================================================================
   HOMEPAGE CUSTOM FEED INJECTION
   ========================================================================== */

function setupHomepageReplacement() {
  if (homepageInjected) return;

  console.log("[Vein] Setting up custom homepage feed...");
  injectStyles();

  let attempts = 0;
  const checkGridInterval = setInterval(() => {
    attempts++;
    const defaultGrid = document.querySelector("ytd-rich-grid-renderer");

    if (defaultGrid || attempts > 20) {
      clearInterval(checkGridInterval);
      if (defaultGrid) {
        scrapeAndReplaceFeed(defaultGrid);
      } else {
        console.error("[Vein] Could not find YouTube grid after 20 attempts.");
      }
    }
  }, 500);
}

function scrapeAndReplaceFeed(defaultGrid) {
  defaultGrid.style.display = "none";

  let veinContainer = document.getElementById("vein-feed-container");
  if (!veinContainer) {
    veinContainer = document.createElement("div");
    veinContainer.id = "vein-feed-container";
    defaultGrid.parentNode.insertBefore(veinContainer, defaultGrid);
  }

  renderSkeletonFeed(veinContainer);

  const candidates = scrapeYouTubeCandidates(defaultGrid);
  console.log("[Vein] Scraped candidates count:", candidates.length);

  fetchVeinRecommendations(candidates, veinContainer);

  homepageInjected = true;
}

function scrapeYouTubeCandidates(gridElement) {
  const candidates = [];
  const videoCards = gridElement.querySelectorAll("ytd-rich-item-renderer");

  videoCards.forEach((card) => {
    const titleEl = card.querySelector("#video-title");
    const channelEl = card.querySelector("ytd-channel-name a");
    const linkEl = card.querySelector("a#video-title-link");

    if (titleEl && channelEl && linkEl) {
      const title = titleEl.innerText.trim();
      const channel = channelEl.innerText.trim();
      const href = linkEl.getAttribute("href");
      const urlParams = new URLSearchParams(href.split("?")[1]);
      const videoId = urlParams.get("v");

      if (videoId && title) {
        candidates.push({
          video_id: videoId,
          title: title,
          channel: channel,
          description: "",
          category: "YouTube Feed"
        });
      }
    }
  });

  return candidates;
}

function fetchVeinRecommendations(candidates, container) {
  chrome.runtime.sendMessage({
    action: "getRecommendations",
    payload: { user_id: userId, candidates: candidates }
  }, (response) => {
    if (response && response.success && response.data) {
      renderVeinFeed(container, response.data);
    } else {
      renderErrorState(container, response?.error || "No recommendations available yet. Visit your History page to sync data.");
    }
  });
}

function renderSkeletonFeed(container) {
  container.innerHTML = `
    <div class="vein-header">
      <div class="vein-brand">
        <span class="vein-logo"><img src="${VEIN_LOGO_URL}" class="vein-logo-img" alt=""> VEIN</span>
        <span class="vein-subtitle">CURIOSITY DISCOVERY FEED</span>
      </div>
      <div class="vein-stats-bar">
        <div class="vein-stat-item skeleton-stat"></div>
        <div class="vein-stat-item skeleton-stat"></div>
      </div>
    </div>
    <div class="vein-grid">
      ${Array(8).fill().map(() => `
        <div class="vein-card skeleton-card">
          <div class="skeleton-thumb"></div>
          <div class="skeleton-text-block">
            <div class="skeleton-line title-line"></div>
            <div class="skeleton-line channel-line"></div>
          </div>
        </div>
      `).join("")}
    </div>
  `;
}

function renderErrorState(container, errorMessage) {
  container.innerHTML = `
    <div class="vein-header">
      <div class="vein-brand">
        <span class="vein-logo"><img src="${VEIN_LOGO_URL}" class="vein-logo-img" alt=""> VEIN</span>
        <span class="vein-subtitle">CURIOSITY DISCOVERY FEED</span>
      </div>
    </div>
    <div class="vein-empty">
      <p class="empty-title">No discovery recommendations found yet.</p>
      <p class="empty-tip">${errorMessage}</p>
      <button class="vein-retry-btn" id="vein-retry-btn">↻ Retry</button>
    </div>
  `;

  document.getElementById("vein-retry-btn")?.addEventListener("click", () => {
    homepageInjected = false;
    setupHomepageReplacement();
  });
}

function renderVeinFeed(container, data) {
  const recommendations = data.recommendations || [];
  const curiosityScore = data.curiosity_score || 20.0;
  const totalNodes = data.total_nodes || 0;

  let feedHtml = `
    <div class="vein-header">
      <div class="vein-brand">
        <span class="vein-logo"><img src="${VEIN_LOGO_URL}" class="vein-logo-img" alt=""> VEIN</span>
        <span class="vein-subtitle">CURIOSITY DISCOVERY FEED</span>
      </div>
      <div class="vein-stats-bar">
        <span class="vein-stat">${curiosityScore.toFixed(0)}%</span>
        <span class="vein-stat">${totalNodes} Nodes</span>
        <button class="vein-refresh-btn" id="vein-refresh-feed-btn">↻ Refresh Discovery</button>
      </div>
    </div>
  `;

  if (recommendations.length === 0) {
    feedHtml += `
      <div class="vein-empty">
        <p class="empty-title">No discovery recommendations found yet.</p>
        <p class="empty-tip">Start watching videos and Vein will construct your curiosity graph!</p>
      </div>
    `;
  } else {
    feedHtml += `<div class="vein-grid">`;
    recommendations.forEach((rec) => {
      const categoryClass = getCategoryClass(rec.category);
      const thumbnail = `https://i.ytimg.com/vi/${rec.video_id}/mqdefault.jpg`;

      feedHtml += `
        <div class="vein-card" data-id="${rec.video_id}">
          <a href="https://www.youtube.com/watch?v=${rec.video_id}" class="vein-card-link">
            <div class="vein-thumb-wrap">
              <img src="${thumbnail}" class="vein-thumb" alt="${rec.title}">
            </div>
            <div class="vein-card-meta">
              <span class="vein-badge ${categoryClass}">${rec.category}</span>
              <h3 class="vein-card-title">${rec.title}</h3>
              <p class="vein-card-channel">${rec.channel}</p>
              <div class="vein-explanation">
                <span class="vein-expl-icon">💡</span>
                <span class="vein-expl-text">${rec.explanation || 'Matches your curiosity pattern.'}</span>
              </div>
            </div>
          </a>
          <button class="vein-dismiss" data-id="${rec.video_id}">Dismiss</button>
        </div>
      `;
    });
    feedHtml += `</div>`;
  }

  container.innerHTML = feedHtml;

  // Card click feedback
  container.querySelectorAll(".vein-card-link").forEach((link) => {
    link.addEventListener("click", (e) => {
      const videoId = link.closest(".vein-card").getAttribute("data-id");
      chrome.runtime.sendMessage({
        action: "sendFeedback",
        payload: { user_id: userId, video_id: videoId, clicked: true, watched: false, skipped: false }
      });
    });
  });

  // Dismiss
  container.querySelectorAll(".vein-dismiss").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const videoId = btn.getAttribute("data-id");
      const card = btn.closest(".vein-card");
      card.style.opacity = "0";
      card.style.transform = "scale(0.95)";
      setTimeout(() => card.remove(), 250);
      chrome.runtime.sendMessage({
        action: "sendFeedback",
        payload: { user_id: userId, video_id: videoId, clicked: false, watched: false, skipped: true }
      });
    });
  });

  // Refresh button
  document.getElementById("vein-refresh-feed-btn")?.addEventListener("click", () => {
    const defaultGrid = document.querySelector("ytd-rich-grid-renderer");
    if (defaultGrid) {
      homepageInjected = false;
      setupHomepageReplacement();
    }
  });
}

function getCategoryClass(category) {
  switch (category) {
    case "Intersection Discovery": return "badge-intersection";
    case "Hidden Gems": return "badge-gem";
    case "Unexpected Connections": return "badge-unexpected";
    case "Adjacent Discovery": return "badge-adjacent";
    default: return "badge-safe";
  }
}

/* ==========================================================================
   YOUTUBE-NATIVE DARK THEME STYLES
   Colors matched to YouTube's dark mode (#0f0f0f, #272727, #aaa, #fff, Roboto)
   ========================================================================== */

function injectStyles() {
  const styleId = "vein-injected-styles";
  if (document.getElementById(styleId)) return;

  const style = document.createElement("style");
  style.id = styleId;
  style.textContent = `
    /* ── Container ── */
    #vein-feed-container {
      font-family: 'Roboto', Arial, sans-serif;
      color: #f1f1f1;
      padding: 40px 32px 32px 32px;
      margin-top: 20px;
      box-sizing: border-box;
      max-width: 100%;
    }

    /* ── Header ── */
    .vein-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 24px;
      padding: 0 0 16px 0;
      border-bottom: 1px solid #272727;
    }

    .vein-brand {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .vein-logo {
      font-size: 18px;
      font-weight: 700;
      color: #ffffff;
      letter-spacing: 0.5px;
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .vein-logo-img {
      width: 20px;
      height: 20px;
      object-fit: contain;
      filter: hue-rotate(170deg) saturate(300%) brightness(1.1);
    }

    .vein-subtitle {
      font-size: 11px;
      color: #aaa;
      letter-spacing: 1.5px;
      text-transform: uppercase;
      font-weight: 400;
    }

    .vein-stats-bar {
      display: flex;
      align-items: center;
      gap: 16px;
    }

    .vein-stat {
      font-size: 13px;
      font-weight: 500;
      color: #3ea6ff;
      background: rgba(62,166,255,0.1);
      padding: 4px 12px;
      border-radius: 18px;
    }

    .vein-refresh-btn {
      background: transparent;
      color: #3ea6ff;
      border: 1px solid #3ea6ff;
      padding: 6px 14px;
      border-radius: 18px;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      font-family: 'Roboto', sans-serif;
      transition: background 0.2s;
    }

    .vein-refresh-btn:hover {
      background: rgba(62,166,255,0.15);
    }

    /* ── Grid ── */
    .vein-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(310px, 1fr));
      gap: 16px;
    }

    /* ── Card ── */
    .vein-card {
      background: #0f0f0f;
      border-radius: 12px;
      overflow: hidden;
      transition: transform 0.15s ease, background 0.15s ease;
      position: relative;
    }

    .vein-card:hover {
      transform: translateY(-2px);
      background: #1a1a1a;
    }

    .vein-card-link {
      display: block;
      text-decoration: none;
      color: inherit;
    }

    .vein-thumb-wrap {
      position: relative;
      aspect-ratio: 16/9;
      overflow: hidden;
      border-radius: 12px;
      background: #272727;
    }

    .vein-thumb {
      width: 100%;
      height: 100%;
      object-fit: cover;
      transition: transform 0.3s ease;
    }

    .vein-card:hover .vein-thumb {
      transform: scale(1.03);
    }

    .vein-card-meta {
      padding: 12px 4px 8px 4px;
    }

    /* ── Badge ── */
    .vein-badge {
      display: inline-block;
      font-size: 10px;
      font-weight: 500;
      text-transform: uppercase;
      padding: 2px 8px;
      border-radius: 4px;
      margin-bottom: 8px;
      letter-spacing: 0.3px;
    }

    .badge-intersection {
      background: rgba(62,166,255,0.15);
      color: #3ea6ff;
    }

    .badge-gem {
      background: rgba(46,196,134,0.15);
      color: #2ec486;
    }

    .badge-unexpected {
      background: rgba(255,176,58,0.15);
      color: #ffb03a;
    }

    .badge-adjacent {
      background: rgba(136,104,255,0.12);
      color: #8868ff;
    }

    .badge-safe {
      background: rgba(170,170,170,0.1);
      color: #aaa;
    }

    /* ── Title / Channel ── */
    .vein-card-title {
      font-size: 14px;
      font-weight: 500;
      line-height: 20px;
      margin: 0 0 4px 0;
      color: #f1f1f1;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }

    .vein-card-channel {
      font-size: 12px;
      color: #aaa;
      margin: 0 0 8px 0;
    }

    /* ── Explanation ── */
    .vein-explanation {
      display: flex;
      align-items: flex-start;
      gap: 6px;
      padding: 6px 8px;
      background: #1a1a1a;
      border-radius: 8px;
    }

    .vein-expl-icon {
      font-size: 12px;
      line-height: 1;
      flex-shrink: 0;
      margin-top: 1px;
    }

    .vein-expl-text {
      font-size: 11px;
      color: #aaa;
      line-height: 1.4;
    }

    /* ── Dismiss ── */
    .vein-dismiss {
      position: absolute;
      top: 8px;
      right: 8px;
      background: rgba(0,0,0,0.7);
      color: #aaa;
      border: none;
      font-size: 11px;
      padding: 4px 10px;
      border-radius: 14px;
      cursor: pointer;
      opacity: 0;
      transition: opacity 0.15s;
      font-family: 'Roboto', sans-serif;
    }

    .vein-card:hover .vein-dismiss {
      opacity: 1;
    }

    .vein-dismiss:hover {
      background: rgba(255,0,0,0.2);
      color: #ff4444;
    }

    /* ── Empty State ── */
    .vein-empty {
      text-align: center;
      padding: 80px 20px;
    }

    .empty-title {
      color: #aaa;
      font-size: 16px;
      margin-bottom: 8px;
    }

    .empty-tip {
      font-size: 13px;
      color: #717171;
    }

    .vein-retry-btn {
      margin-top: 16px;
      background: transparent;
      color: #3ea6ff;
      border: 1px solid #3ea6ff;
      padding: 8px 20px;
      border-radius: 18px;
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      font-family: 'Roboto', sans-serif;
      transition: background 0.2s;
    }

    .vein-retry-btn:hover {
      background: rgba(62,166,255,0.15);
    }

    /* ── Skeleton ── */
    .skeleton-card { pointer-events: none; }

    .skeleton-thumb {
      aspect-ratio: 16/9;
      border-radius: 12px;
      background: linear-gradient(90deg, #1a1a1a 25%, #272727 50%, #1a1a1a 75%);
      background-size: 200% 100%;
      animation: shimmer 1.5s infinite;
    }

    .skeleton-text-block { padding: 12px 4px; }

    .skeleton-line {
      height: 12px;
      background: #272727;
      border-radius: 4px;
      margin-bottom: 8px;
    }

    .title-line { width: 85%; }
    .channel-line { width: 50%; }

    .skeleton-stat {
      width: 80px;
      height: 28px;
      background: #272727;
      border-radius: 14px;
    }

    @keyframes shimmer {
      0% { background-position: 200% 0; }
      100% { background-position: -200% 0; }
    }
  `;
  document.head.appendChild(style);
}


/* ==========================================================================
   HISTORY PAGE SCRAPER
   ========================================================================== */

function setupHistoryPageScraper() {
  console.log("[Vein] History page detected. Scanning entire page for video, short, podcast, and music links...");

  // Observe filter chip clicks (All, Videos, Shorts, Podcasts, Music)
  const chips = document.querySelectorAll("yt-chip-cloud-chip-renderer, ytd-chip-cloud-chip-renderer");
  chips.forEach(chip => {
    if (!chip.dataset.veinListener) {
      chip.dataset.veinListener = "true";
      chip.addEventListener("click", () => {
        setTimeout(scrapeEntirePageForVideos, 1500);
      });
    }
  });

  // Wait for page content to fully render
  let attempts = 0;
  const historyCheckInterval = setInterval(() => {
    attempts++;
    const allLinks = document.querySelectorAll("a");
    let videoLinkCount = 0;
    for (const link of allLinks) {
      const href = link.href || "";
      if (href.includes("/watch?v=") || href.includes("/shorts/") || href.includes("music.youtube.com")) {
        videoLinkCount++;
      }
    }
    console.log(`[Vein] Attempt ${attempts}: Found ${videoLinkCount} media links on page.`);

    if (videoLinkCount > 0 || attempts > 20) {
      clearInterval(historyCheckInterval);
      if (videoLinkCount > 0) {
        scrapeEntirePageForVideos();
      } else {
        console.warn("[Vein] No media links found on page after 20 attempts.");
      }
    }
  }, 1000);
}

function scrapeEntirePageForVideos() {
  const historyData = [];
  const seenVideoIds = new Set();

  const allLinks = document.querySelectorAll("a");
  console.log(`[Vein] Scanning ${allLinks.length} total links on page...`);

  for (const link of allLinks) {
    try {
      const href = link.href || "";
      let videoId = null;

      if (href.includes("/watch?v=")) {
        const match = href.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
        if (match) videoId = match[1];
      } else if (href.includes("/shorts/")) {
        const match = href.match(/\/shorts\/([a-zA-Z0-9_-]{11})/);
        if (match) videoId = match[1];
      }

      if (!videoId || seenVideoIds.has(videoId)) continue;

      let title = link.getAttribute("title") || "";
      if (!title) {
        const text = link.innerText.trim();
        if (text.length > 5 && !text.includes("•") && text.length < 200) {
          title = text;
        }
      }

      if (!title) {
        let parent = link.parentElement;
        for (let i = 0; i < 5 && parent; i++) {
          const titleEl = parent.querySelector("#video-title, [id*='video-title']");
          if (titleEl && titleEl.innerText.trim()) {
            title = titleEl.innerText.trim();
            break;
          }
          parent = parent.parentElement;
        }
      }

      if (!title) title = "YouTube Video";

      let channel = "Unknown Channel";
      let parent = link.parentElement;
      for (let i = 0; i < 8 && parent; i++) {
        const channelLinks = parent.querySelectorAll("a");
        for (const cl of channelLinks) {
          const clHref = cl.href || "";
          if (clHref.includes("/@") || clHref.includes("/channel/") || clHref.includes("/user/")) {
            const chText = cl.innerText.trim();
            if (chText && chText.length > 0 && chText.length < 80) {
              channel = chText;
              break;
            }
          }
        }
        if (channel !== "Unknown Channel") break;
        parent = parent.parentElement;
      }

      if (title !== "YouTube Video" || link.getAttribute("title")) {
        seenVideoIds.add(videoId);
        historyData.push({
          video_id: videoId,
          title: title,
          channel: channel,
          category: "History Import",
          description: "",
          watch_time: 120,
          completion_ratio: 0.8,
          timestamp: new Date().toISOString()
        });
        console.log(`[Vein] Scraped: ${videoId} | ${title} | ${channel}`);
      }
    } catch (e) {
      // Skip individual link errors silently
    }
  }

  console.log(`[Vein] Total unique videos scraped: ${historyData.length}`);

  if (historyData.length === 0) {
    console.log("[Vein] No valid history videos could be extracted.");
    return;
  }

  showSyncBanner(historyData.length);

  chrome.runtime.sendMessage({
    action: "syncHistory",
    payload: {
      user_id: userId,
      history: historyData
    }
  }, (response) => {
    if (response && response.success) {
      updateSyncBannerSuccess();
      console.log("[Vein] History sync complete!");
    } else {
      updateSyncBannerError(response?.error || "Sync error");
    }
  });
}


/* ==========================================================================
   SYNC BANNER — Small fixed top bar (YouTube-styled)
   ========================================================================== */

function showSyncBanner(count) {
  if (document.getElementById("vein-sync-banner")) return;

  const bannerStyle = document.createElement("style");
  bannerStyle.id = "vein-banner-styles";
  bannerStyle.textContent = `
    #vein-sync-banner {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      z-index: 99999;
      height: 36px;
      background: #263238;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      font-family: 'Roboto', Arial, sans-serif;
      font-size: 13px;
      color: #e0e0e0;
      box-shadow: 0 2px 8px rgba(0,0,0,0.4);
      animation: veinSlideDown 0.25s ease-out;
    }
    #vein-sync-banner .vein-b-icon-img {
      filter: hue-rotate(170deg) saturate(300%) brightness(1.1);
    }
    #vein-sync-banner .vein-b-icon {
      font-size: 14px;
    }
    #vein-sync-banner .vein-b-spinner {
      width: 12px;
      height: 12px;
      border: 2px solid rgba(255,255,255,0.2);
      border-top-color: #3ea6ff;
      border-radius: 50%;
      animation: veinSpin 0.6s linear infinite;
    }
    #vein-sync-banner .vein-b-close {
      position: absolute;
      right: 16px;
      background: none;
      border: none;
      color: #aaa;
      font-size: 16px;
      cursor: pointer;
      padding: 0 4px;
      line-height: 1;
    }
    #vein-sync-banner .vein-b-close:hover {
      color: #fff;
    }
    @keyframes veinSpin {
      to { transform: rotate(360deg); }
    }
    @keyframes veinSlideDown {
      from { transform: translateY(-100%); }
      to { transform: translateY(0); }
    }
  `;
  document.head.appendChild(bannerStyle);

  const banner = document.createElement("div");
  banner.id = "vein-sync-banner";
  banner.innerHTML = `
    <img src="${VEIN_LOGO_URL}" class="vein-b-icon-img" width="16" height="16" alt="">
    <span class="vein-b-text">Importing ${count} videos to build your curiosity graph…</span>
    <span class="vein-b-spinner"></span>
  `;
  document.body.appendChild(banner);
}

function updateSyncBannerSuccess() {
  const banner = document.getElementById("vein-sync-banner");
  if (!banner) return;

  banner.style.background = "#1b5e20";
  banner.innerHTML = `
    <span class="vein-b-icon">✓</span>
    <span class="vein-b-text">Import complete — go to the homepage to see your Curiosity Feed!</span>
    <button class="vein-b-close" id="vein-banner-close">✕</button>
  `;
  document.getElementById("vein-banner-close")?.addEventListener("click", () => banner.remove());
  setTimeout(() => banner.remove(), 8000);
}

function updateSyncBannerError(err) {
  const banner = document.getElementById("vein-sync-banner");
  if (!banner) return;

  banner.style.background = "#b71c1c";
  banner.innerHTML = `
    <span class="vein-b-icon">✕</span>
    <span class="vein-b-text">Import failed: ${err}</span>
    <button class="vein-b-close" id="vein-banner-close">✕</button>
  `;
  document.getElementById("vein-banner-close")?.addEventListener("click", () => banner.remove());
}
