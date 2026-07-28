# ⚡ VEIN — Curiosity Discovery Feed for YouTube

> **Transform YouTube from a passive entertainment loop into an active knowledge discovery platform.**

Vein is a Manifest V3 Chrome Extension that continuously learns from your YouTube viewing habits to construct a personalized **Curiosity Knowledge Graph**. Instead of trapping you inside echo chambers or repetitive creator loops, Vein suggests high-quality, unexpected recommendations at the intersection of your real interests.

---

## 🌟 Key Features

- **⚡ Curiosity Discovery Feed:** Replaces YouTube's default homepage grid with a sleek, dark-themed discovery feed tailored to your evolving curiosities.
- **🧠 Interest Knowledge Graph:** Automatically constructs a graph of topics, creators, and domains with decay-based recency weighting.
- **📊 Curiosity Score & Analytics:** Calculates your curiosity index percentage and node count based on domain diversity and watch patterns.
- **📥 Universal Watch History Sync:** Automatically scans and imports your entire YouTube watch history—including **Videos, Shorts, Podcasts, and Music**.
- **💡 Explainable AI Recommendations:** Every recommendation comes with a clear explanation of *why* it matches your curiosity profile.
- **🛡️ 100% Client-Side Privacy:** Runs locally in the browser via background Service Worker with direct Gemini 2.0 Flash integration.

---

## 🛠️ Architecture & Tech Stack

```
Vein Extension (Manifest V3)
├── background/         # Service Worker (AI Graph Builder, Recommender, Storage)
├── content/            # Content Scripts (Homepage Replacement, History Scraper, Video Tracker)
├── popup/              # Chrome Action Popup UI (Curiosity Stats, API Key Management)
└── icons/              # Extension Assets & Branding
```

- **Frontend:** Vanilla JavaScript (ES6+), Modern CSS (Glassmorphism, YouTube Dark Theme Palette)
- **AI Integration:** Google Gemini 2.0 Flash (`generativelanguage.googleapis.com`)
- **Storage:** `chrome.storage.local` (Local Graph, Watch History, User Profile)
- **Platform:** Chrome Extension Manifest V3

---

## 🚀 Getting Started

### Prerequisites
- Google Chrome (or any Chromium-based browser like Brave, Edge, Opera)
- (Optional) Google Gemini API Key for enhanced AI explanations

### Installation

1. **Clone the repository:**
   ```bash
   git clone https://github.com/KIJ-JIK/Vein-Youtube-recommendation.git
   cd Vein-Youtube-recommendation
   ```

2. **Load in Chrome:**
   - Open Chrome and navigate to `chrome://extensions/`
   - Enable **Developer mode** in the top right corner.
   - Click **Load unpacked**.
   - Select the `extension` folder from this project directory.

3. **Set Up Gemini API Key (Optional):**
   - Click the **VEIN** extension icon in your browser toolbar.
   - Paste your Gemini API key and save.

---

## 📖 How It Works

1. **Watch Videos:** As you watch videos on YouTube, Vein tracks your progress, watch time ratio, topics, and channels.
2. **Sync History:** Visit `youtube.com/feed/history` to automatically import past watched videos, shorts, podcasts, and music.
3. **Explore Homepage:** Go to `youtube.com` to see your customized **Curiosity Discovery Feed** with intersection badges (*Hidden Gems*, *Unexpected Connections*, *Intersection Discovery*).

---

## 📜 License

Distributed under the MIT License. See `LICENSE` for details.
