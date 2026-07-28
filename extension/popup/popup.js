document.addEventListener("DOMContentLoaded", () => {
  const apiStatusDot = document.getElementById("api-status-dot");
  const apiStatusText = document.getElementById("api-status-text");
  const curiosityScoreEl = document.getElementById("curiosity-score");
  const nodeCountEl = document.getElementById("node-count");
  const edgeCountEl = document.getElementById("edge-count");
  const interestContainer = document.getElementById("interest-container");
  const recentContainer = document.getElementById("recent-container");
  const userIdEl = document.getElementById("user-id");
  const syncBtn = document.getElementById("sync-now-btn");
  const apiKeyInput = document.getElementById("api-key-input");
  const apiKeySaveBtn = document.getElementById("api-key-save-btn");
  const apiKeySection = document.getElementById("api-key-section");

  let userId = "guest_user";

  // 1. Load API key state
  chrome.runtime.sendMessage({ action: "getApiKey" }, (response) => {
    if (response && response.apiKey) {
      apiKeyInput.value = response.apiKey;
      apiStatusDot.className = "status-dot online";
      apiStatusText.textContent = "READY";
      apiKeySection.classList.add("collapsed");
    } else {
      apiStatusDot.className = "status-dot offline";
      apiStatusText.textContent = "NO KEY";
    }
  });

  // 2. Save API key
  apiKeySaveBtn.addEventListener("click", () => {
    const key = apiKeyInput.value.trim();
    if (!key) return;
    chrome.runtime.sendMessage({ action: "setApiKey", apiKey: key }, (resp) => {
      if (resp && resp.success) {
        apiStatusDot.className = "status-dot online";
        apiStatusText.textContent = "READY";
        apiKeySection.classList.add("collapsed");
        apiKeySaveBtn.textContent = "✓ Saved";
        setTimeout(() => { apiKeySaveBtn.textContent = "Save"; }, 1500);
      }
    });
  });

  // Toggle API key section visibility on click
  apiKeySection.querySelector(".section-title").addEventListener("click", () => {
    apiKeySection.classList.toggle("collapsed");
  });

  // 3. Get User ID and load dashboard
  chrome.runtime.sendMessage({ action: "getUserId" }, (response) => {
    if (response && response.userId) {
      userId = response.userId;
      userIdEl.textContent = `User ID: ${userId}`;
      loadDashboardData();
    }
  });

  // 4. Load Dashboard Data — directly from Chrome storage via background worker
  function loadDashboardData() {
    chrome.runtime.sendMessage(
      { action: "getProfile", userId: userId },
      (response) => {
        if (response && response.success && response.data) {
          const data = response.data;

          curiosityScoreEl.textContent = `${Math.round(data.curiosity_score)}%`;
          nodeCountEl.textContent = data.total_nodes;
          edgeCountEl.textContent = data.total_edges;

          if (data.top_interests && data.top_interests.length > 0) {
            interestContainer.innerHTML = data.top_interests
              .map(item => `
                <div class="interest-tag">
                  <span>${item.name}</span>
                  <span class="interest-weight">${Math.round(item.weight * 10) / 10}</span>
                </div>
              `)
              .join("");
          } else {
            interestContainer.innerHTML = `<div class="placeholder-text">Visit YouTube History page to sync your watch data.</div>`;
          }

          if (data.recent_watches && data.recent_watches.length > 0) {
            recentContainer.innerHTML = data.recent_watches
              .map(item => `
                <div class="recent-item">
                  <div class="recent-title" title="${item.title}">${item.title}</div>
                  <div class="recent-channel">${item.channel}</div>
                </div>
              `)
              .join("");
          } else {
            recentContainer.innerHTML = `<div class="placeholder-text">No recently watched videos logged.</div>`;
          }
        } else {
          curiosityScoreEl.textContent = "--";
          interestContainer.innerHTML = `<div class="placeholder-text">Visit YouTube History page to begin syncing.</div>`;
        }
      }
    );
  }

  // 5. Rebuild Graph button
  syncBtn.addEventListener("click", () => {
    syncBtn.disabled = true;
    syncBtn.innerHTML = "Rebuilding...";

    chrome.runtime.sendMessage({ action: "getProfile", userId: userId }, (response) => {
      loadDashboardData();
      setTimeout(() => {
        syncBtn.disabled = false;
        syncBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" style="margin-right:4px;"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>Rebuild Graph`;
      }, 1000);
    });
  });
});
