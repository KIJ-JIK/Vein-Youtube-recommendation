/* ==========================================================================
   VEIN — Fully Self-Contained Background Service Worker
   All storage, AI, graph building, and recommendations run HERE.
   No external backend server required.
   ========================================================================== */

// ── Storage Helpers ──────────────────────────────────────────────────────────

async function storageGet(keys) {
  return new Promise(resolve => chrome.storage.local.get(keys, resolve));
}

async function storageSet(data) {
  return new Promise(resolve => chrome.storage.local.set(data, resolve));
}

// ── Initialization ───────────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(async () => {
  const data = await storageGet(["userId"]);
  if (!data.userId) {
    const newUserId = "user_" + Math.random().toString(36).substr(2, 9);
    await storageSet({ userId: newUserId });
    console.log("[Vein BG] Extension installed. userId:", newUserId);
  }
  // Initialize empty structures if they don't exist
  const existing = await storageGet(["watchHistory", "graphNodes", "graphEdges", "feedback"]);
  if (!existing.watchHistory) await storageSet({ watchHistory: [] });
  if (!existing.graphNodes) await storageSet({ graphNodes: {} });
  if (!existing.graphEdges) await storageSet({ graphEdges: [] });
  if (!existing.feedback) await storageSet({ feedback: [] });
});

// ── Message Router ───────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "getUserId") {
    storageGet(["userId"]).then(d => sendResponse({ userId: d.userId || "guest_user" }));
    return true;
  }

  if (request.action === "syncHistory") {
    handleSyncHistory(request.payload)
      .then(result => sendResponse({ success: true, data: result }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === "getRecommendations") {
    handleGetRecommendations(request.payload)
      .then(result => sendResponse({ success: true, data: result }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === "sendFeedback") {
    handleFeedback(request.payload)
      .then(result => sendResponse({ success: true, data: result }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === "getProfile") {
    handleGetProfile(request.userId)
      .then(result => sendResponse({ success: true, data: result }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.action === "setApiKey") {
    storageSet({ geminiApiKey: request.apiKey })
      .then(() => sendResponse({ success: true }));
    return true;
  }

  if (request.action === "getApiKey") {
    storageGet(["geminiApiKey"]).then(d => sendResponse({ apiKey: d.geminiApiKey || "" }));
    return true;
  }
});


// ══════════════════════════════════════════════════════════════════════════════
// GEMINI AI SERVICE (Direct API calls — no backend needed)
// ══════════════════════════════════════════════════════════════════════════════

async function getGeminiApiKey() {
  const d = await storageGet(["geminiApiKey"]);
  return d.geminiApiKey || "";
}

async function callGemini(prompt) {
  const apiKey = await getGeminiApiKey();
  if (!apiKey) return null;

  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: "application/json" }
        })
      }
    );
    if (!resp.ok) {
      console.warn("[Vein BG] Gemini API error:", resp.status);
      return null;
    }
    const data = await resp.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    return JSON.parse(text);
  } catch (e) {
    console.warn("[Vein BG] Gemini call failed:", e);
    return null;
  }
}

async function callGeminiText(prompt) {
  const apiKey = await getGeminiApiKey();
  if (!apiKey) return null;

  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }]
        })
      }
    );
    if (!resp.ok) return null;
    const data = await resp.json();
    return data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
  } catch (e) {
    return null;
  }
}

async function extractVideoMetadata(title, description) {
  const prompt = `Analyze this YouTube video and extract metadata.

Video Title: ${title}
Video Description: ${(description || "").substring(0, 500)}

Respond in JSON:
{
  "topics": ["2-4 specific concepts discussed"],
  "domains": ["1-3 broad fields like Entertainment, Programming, Sports, Science, Music, Gaming, Education, Movies, Comedy, News, Finance, Cooking, Fashion, Travel, Automotive"],
  "technologies": ["specific tools/software if any, empty array if none"],
  "difficulty": "Beginner/Intermediate/Advanced"
}

Return ONLY valid JSON.`;

  const result = await callGemini(prompt);
  if (result && result.topics && result.domains) {
    return result;
  }
  // Fallback: basic keyword extraction
  return fallbackExtract(title);
}

function fallbackExtract(title) {
  const t = title.toLowerCase();
  const domains = [];
  const topics = [title.split("|")[0].split("-")[0].trim().substring(0, 50)];

  const domainMap = {
    "programming": ["python", "javascript", "java ", "code", "coding", "programming", "developer", "react", "angular", "css", "html", "api", "backend", "frontend", "fullstack"],
    "artificial intelligence": ["ai", "machine learning", "neural", "deep learning", "llm", "gpt", "chatgpt", "gemini"],
    "gaming": ["game", "gaming", "gameplay", "playthrough", "gta", "minecraft", "fortnite", "valorant", "esports"],
    "entertainment": ["funny", "comedy", "prank", "challenge", "vlog", "daily", "entertainment", "react", "reaction"],
    "movies & tv": ["movie", "film", "trailer", "review", "spider-man", "marvel", "dc", "series", "netflix", "anime"],
    "music": ["song", "music", "album", "lyrics", "concert", "beat", "rap", "hip hop", "singing"],
    "sports": ["football", "cricket", "basketball", "nba", "soccer", "f1", "formula", "wwe", "boxing", "mma", "sports"],
    "education": ["lecture", "tutorial", "course", "learn", "class", "exam", "study", "icse", "cbse", "jee", "neet", "school", "college"],
    "science": ["science", "physics", "chemistry", "biology", "space", "nasa", "quantum", "experiment"],
    "finance": ["finance", "stock", "trading", "invest", "crypto", "bitcoin", "money", "business", "startup"],
    "news": ["news", "politics", "election", "breaking", "update", "world"],
    "automotive": ["car", "cars", "drive", "racing", "f1", "formula 1", "automotive", "bike", "motorcycle"],
    "cooking": ["recipe", "cook", "cooking", "food", "kitchen", "baking"],
    "fashion": ["fashion", "outfit", "style", "clothing", "beauty", "makeup"],
    "travel": ["travel", "tour", "trip", "destination", "explore"]
  };

  for (const [domain, keywords] of Object.entries(domainMap)) {
    for (const kw of keywords) {
      if (t.includes(kw)) {
        if (!domains.includes(domain)) domains.push(domain);
        break;
      }
    }
  }

  if (domains.length === 0) domains.push("General");
  return { topics, domains, technologies: [], difficulty: "Intermediate" };
}

async function generateExplanation(videoTitle, category, matchedInterests) {
  const interests = matchedInterests.slice(0, 3).join(", ");
  const prompt = `Write a concise explanation (under 20 words) for why this YouTube video is recommended.
Video: ${videoTitle}
Category: ${category}
User interests: ${interests}
Return ONLY the explanation sentence, no quotes.`;

  const text = await callGeminiText(prompt);
  return text || `Matches your interest in ${interests || "exploring new content"}.`;
}


// ══════════════════════════════════════════════════════════════════════════════
// SYNC HISTORY HANDLER
// ══════════════════════════════════════════════════════════════════════════════

async function handleSyncHistory(payload) {
  const { user_id, history } = payload;
  await storageSet({ userId: user_id });

  // Append to stored history (deduplicate by video_id + timestamp)
  const stored = await storageGet(["watchHistory"]);
  const existing = stored.watchHistory || [];
  const existingIds = new Set(existing.map(h => h.video_id + h.timestamp));

  let newCount = 0;
  for (const item of history) {
    const key = item.video_id + item.timestamp;
    if (!existingIds.has(key)) {
      existing.push(item);
      existingIds.add(key);
      newCount++;
    }
  }

  // Keep last 500 entries max
  const trimmed = existing.slice(-500);
  await storageSet({ watchHistory: trimmed });

  // Rebuild interest graph
  await rebuildGraph(trimmed);

  return { message: `Synced ${newCount} new entries. Total: ${trimmed.length}` };
}


// ══════════════════════════════════════════════════════════════════════════════
// INTEREST GRAPH BUILDER (runs entirely in extension)
// ══════════════════════════════════════════════════════════════════════════════

async function rebuildGraph(historyArray) {
  const nodes = {};
  const edgeMap = {};
  const now = Date.now();

  function addNode(id, name, type, weightContrib) {
    if (!nodes[id]) nodes[id] = { name, type, weight: 0, confidence: 1 };
    nodes[id].weight += weightContrib;
  }

  function addEdge(src, tgt, type, weight) {
    if (src === tgt) return;
    const key = `${src}|${tgt}|${type}`;
    edgeMap[key] = (edgeMap[key] || 0) + weight;
  }

  // Process each history item
  for (let i = 0; i < historyArray.length; i++) {
    const item = historyArray[i];
    const completion = item.completion_ratio || 0.5;
    const watchTime = item.watch_time || 60;
    const channel = item.channel || "Unknown";
    const title = item.title || "";

    // Recency decay
    let daysAgo = 0;
    try {
      daysAgo = Math.max(0, (now - new Date(item.timestamp).getTime()) / 86400000);
    } catch (e) {
      daysAgo = i;
    }
    const recencyDecay = Math.exp(-0.05 * daysAgo);
    const watchMinLog = Math.log1p(watchTime / 60);
    const videoWeight = completion * watchMinLog * recencyDecay;

    if (videoWeight <= 0.01) continue;

    // Creator node
    const creatorId = `creator:${channel}`;
    addNode(creatorId, channel, "creator", videoWeight * 0.8);

    // Extract topics using Gemini or fallback
    let metadata;
    try {
      metadata = await extractVideoMetadata(title, item.description || "");
    } catch (e) {
      metadata = fallbackExtract(title);
    }

    const topics = (metadata.topics || []).slice(0, 4);
    const domains = (metadata.domains || ["General"]).slice(0, 3);
    const technologies = (metadata.technologies || []).slice(0, 3);

    for (const topic of topics) {
      const tid = `topic:${topic}`;
      addNode(tid, topic, "topic", videoWeight * 1.0);
      addEdge(creatorId, tid, "CREATED_BY", videoWeight * 0.5);
    }

    for (const domain of domains) {
      const did = `domain:${domain}`;
      addNode(did, domain, "domain", videoWeight * 0.9);
      addEdge(creatorId, did, "CREATED_BY", videoWeight * 0.4);
      for (const topic of topics) {
        addEdge(`topic:${topic}`, did, "RELATED_TO", videoWeight * 0.6);
      }
    }

    for (const tech of technologies) {
      const techId = `tech:${tech}`;
      addNode(techId, tech, "technology", videoWeight * 0.9);
      addEdge(techId, creatorId, "WATCHED", videoWeight * 0.5);
    }

    // Cross-connect domains (INTERSECTS)
    for (let a = 0; a < domains.length; a++) {
      for (let b = a + 1; b < domains.length; b++) {
        addEdge(`domain:${domains[a]}`, `domain:${domains[b]}`, "INTERSECTS", videoWeight * 0.3);
      }
    }
  }

  // Convert edges to array
  const edges = Object.entries(edgeMap).map(([key, weight]) => {
    const [src, tgt, type] = key.split("|");
    return { source_id: src, target_id: tgt, type, weight };
  });

  await storageSet({ graphNodes: nodes, graphEdges: edges });
  console.log(`[Vein BG] Graph rebuilt: ${Object.keys(nodes).length} nodes, ${edges.length} edges`);
}


// ══════════════════════════════════════════════════════════════════════════════
// RECOMMENDATION ENGINE (runs entirely in extension)
// ══════════════════════════════════════════════════════════════════════════════

async function handleGetRecommendations(payload) {
  const { user_id, candidates } = payload;
  const stored = await storageGet(["graphNodes", "graphEdges", "watchHistory"]);
  const nodes = stored.graphNodes || {};
  const history = stored.watchHistory || [];

  // Get domain clusters
  const domainClusters = {};
  const topicList = [];
  for (const [id, node] of Object.entries(nodes)) {
    if (node.type === "domain") domainClusters[node.name] = node.weight;
    if (node.type === "topic") topicList.push(node.name);
  }

  let allCandidates = [...candidates];

  // Discovery searches for each domain cluster
  const domainNames = Object.keys(domainClusters);
  if (domainNames.length > 0) {
    // Shuffle to get variety
    const shuffled = [...domainNames].sort(() => Math.random() - 0.5);
    for (const domain of shuffled.slice(0, 4)) {
      const results = await searchYouTube(`${domain} best videos 2024`, 5);
      allCandidates.push(...results);
    }

    // Intersection searches
    if (shuffled.length >= 2) {
      for (let i = 0; i < Math.min(2, shuffled.length - 1); i++) {
        const query = `${shuffled[i]} ${shuffled[i + 1]}`;
        const results = await searchYouTube(query, 5);
        allCandidates.push(...results);
      }
    }
  }

  // Deduplicate
  const seen = new Set();
  const unique = [];
  for (const c of allCandidates) {
    if (!seen.has(c.video_id)) {
      seen.add(c.video_id);
      unique.push(c);
    }
  }

  // Rank
  const recentWatched = new Set(history.slice(-30).map(h => h.video_id));
  const recentChannels = new Set(history.slice(-15).map(h => (h.channel || "").toLowerCase()));

  const userInterests = {};
  const userTypes = {};
  const sortedNodes = Object.entries(nodes).sort((a, b) => b[1].weight - a[1].weight).slice(0, 20);
  for (const [id, node] of sortedNodes) {
    userInterests[node.name.toLowerCase()] = node.weight;
    userTypes[node.name.toLowerCase()] = node.type;
  }

  let ranked = [];
  const channelCount = {};

  for (const cand of unique) {
    if (recentWatched.has(cand.video_id)) continue;

    const titleLow = (cand.title || "").toLowerCase();
    const descLow = (cand.description || "").toLowerCase();
    const channelLow = (cand.channel || "").toLowerCase();

    // Interest match
    let interestMatch = 0;
    const matchedInterests = [];
    for (const [interest, weight] of Object.entries(userInterests)) {
      if (titleLow.includes(interest) || descLow.includes(interest) || channelLow.includes(interest)) {
        interestMatch += weight;
        matchedInterests.push(interest);
      }
    }
    interestMatch = Math.min(1.0, interestMatch / 5.0) || 0.2;

    // Novelty
    let novelty = 1.0;
    if (recentChannels.has(channelLow)) novelty -= 0.4;

    // Creator diversity
    const chCount = channelCount[channelLow] || 0;
    let creatorDiv = chCount >= 2 ? 0.2 : chCount >= 1 ? 0.6 : 1.0;

    // Intersection bonus
    const matchedTypes = new Set(matchedInterests.map(m => userTypes[m] || "other"));
    const intersectionBonus = matchedTypes.size >= 2 ? 0.5 : 0;

    const score = 0.25 * interestMatch + 0.20 * novelty + 0.15 * creatorDiv + 0.15 * 0.5 + 0.25 * intersectionBonus;

    let category = "Safe Recommendation";
    if (intersectionBonus > 0) category = "Intersection Discovery";
    else if (novelty > 0.8 && interestMatch > 0.3) category = "Unexpected Connections";
    else if (novelty > 0.9) category = "Expand Your Horizon";
    if (novelty > 0.95 && matchedInterests.length > 0 && Math.random() < 0.3) category = "Hidden Gems";

    ranked.push({
      video_id: cand.video_id, title: cand.title, channel: cand.channel,
      score, category, matched_interests: matchedInterests, description: cand.description || ""
    });
    channelCount[channelLow] = chCount + 1;
  }

  ranked.sort((a, b) => b.score - a.score);

  // Diversify: max 2 per keyword, max 2 per channel
  const feed = diversifyFeed(ranked, 20);

  // Add explanations (async Gemini calls)
  for (const rec of feed) {
    const matched = rec.matched_interests.length > 0 ? rec.matched_interests : ["exploring new content"];
    rec.explanation = await generateExplanation(rec.title, rec.category, matched);
  }

  const curiosityScore = calculateCuriosityScore(nodes, history);

  return {
    recommendations: feed,
    curiosity_score: curiosityScore,
    total_nodes: Object.keys(nodes).length
  };
}

function diversifyFeed(ranked, total) {
  const feed = [];
  const chCount = {};
  const kwCount = {};

  for (const rec of ranked) {
    if (feed.length >= total) break;
    const ch = (rec.channel || "").toLowerCase();
    if ((chCount[ch] || 0) >= 2) continue;

    let dominated = false;
    for (const interest of rec.matched_interests || []) {
      if ((kwCount[interest] || 0) >= 3) { dominated = true; break; }
    }
    if (dominated) continue;

    feed.push(rec);
    chCount[ch] = (chCount[ch] || 0) + 1;
    for (const interest of rec.matched_interests || []) {
      kwCount[interest] = (kwCount[interest] || 0) + 1;
    }
  }

  // Fill remaining
  if (feed.length < total) {
    const ids = new Set(feed.map(r => r.video_id));
    for (const rec of ranked) {
      if (feed.length >= total) break;
      if (!ids.has(rec.video_id)) feed.push(rec);
    }
  }
  return feed;
}

function calculateCuriosityScore(nodes, history) {
  const channels = new Set(history.map(h => h.channel));
  let domainCount = 0;
  for (const node of Object.values(nodes)) {
    if (node.type === "domain" && node.weight > 0.1) domainCount++;
  }
  const score = channels.size * 2 + domainCount * 5;
  return Math.min(100, Math.max(10, score));
}


// ══════════════════════════════════════════════════════════════════════════════
// YOUTUBE SEARCH (via fetch from service worker)
// ══════════════════════════════════════════════════════════════════════════════

async function searchYouTube(query, limit = 5) {
  try {
    const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
    const resp = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
      }
    });
    if (!resp.ok) return [];
    const html = await resp.text();

    const matches = html.match(/var ytInitialData = (\{.*?\});/);
    if (!matches) return [];

    const data = JSON.parse(matches[1]);
    const videos = [];

    try {
      const contents = data.contents.twoColumnSearchResultsRenderer.primaryContents.sectionListRenderer.contents;
      const section = contents.find(c => c.itemSectionRenderer);
      const items = section.itemSectionRenderer.contents;

      for (const item of items) {
        if (item.videoRenderer) {
          const vr = item.videoRenderer;
          try {
            videos.push({
              video_id: vr.videoId,
              title: vr.title.runs[0].text,
              channel: vr.ownerText.runs[0].text,
              description: vr.detailedMetadataSnippets?.[0]?.snippetText?.runs?.[0]?.text || "",
              category: "Discovery"
            });
            if (videos.length >= limit) break;
          } catch (e) { continue; }
        }
      }
    } catch (e) { /* ignore parse errors */ }

    return videos;
  } catch (e) {
    console.warn("[Vein BG] YouTube search failed:", e);
    return [];
  }
}


// ══════════════════════════════════════════════════════════════════════════════
// FEEDBACK & PROFILE HANDLERS
// ══════════════════════════════════════════════════════════════════════════════

async function handleFeedback(payload) {
  const stored = await storageGet(["feedback"]);
  const feedback = stored.feedback || [];
  feedback.push({
    ...payload,
    timestamp: new Date().toISOString()
  });
  // Keep last 200
  await storageSet({ feedback: feedback.slice(-200) });
  return { message: "Feedback logged." };
}

async function handleGetProfile(userId) {
  const stored = await storageGet(["graphNodes", "graphEdges", "watchHistory"]);
  const nodes = stored.graphNodes || {};
  const edges = stored.graphEdges || [];
  const history = stored.watchHistory || [];

  const curiosityScore = calculateCuriosityScore(nodes, history);

  // Top 8 interests sorted by weight
  const sorted = Object.entries(nodes)
    .sort((a, b) => b[1].weight - a[1].weight)
    .slice(0, 8);
  const topInterests = sorted.map(([id, n]) => ({
    name: n.name, type: n.type, weight: Math.round(n.weight * 100) / 100
  }));

  // Recent 5 watches
  const recentWatches = history.slice(-5).reverse().map(h => ({
    title: h.title, channel: h.channel, timestamp: h.timestamp
  }));

  return {
    curiosity_score: Math.round(curiosityScore * 10) / 10,
    total_nodes: Object.keys(nodes).length,
    total_edges: edges.length,
    top_interests: topInterests,
    recent_watches: recentWatches
  };
}
