import sqlite3
import os
import json
import re
import math
import random
import logging
import httpx
from datetime import datetime
from backend.database import get_db_connection
from backend.services.gemini_service import get_embedding, extract_video_metadata_ai, generate_recommendation_explanation

logger = logging.getLogger(__name__)

EDUCATIONAL_KEYWORDS = [
    "tutorial", "course", "lecture", "science", "explained", "history",
    "physics", "engineering", "math", "code", "guide", "learn",
    "introduction", "how to", "crash course", "research", "under the hood"
]

def search_youtube_scraping(query: str, limit: int = 10) -> list:
    """
    Search YouTube without API key by scraping the results page.
    """
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    }
    url = f"https://www.youtube.com/results?search_query={query.replace(' ', '+')}"

    try:
        with httpx.Client(headers=headers, timeout=10.0) as client:
            r = client.get(url)
            if r.status_code != 200:
                logger.error(f"YouTube search scrape returned status {r.status_code}")
                return []

            html = r.text
            matches = re.findall(r'var ytInitialData = (\{.*?\});', html)
            if not matches:
                matches = re.findall(r'window\["ytInitialData"\] = (\{.*?\});', html)
            if not matches:
                logger.error("Could not find ytInitialData in YouTube search HTML")
                return []

            data = json.loads(matches[0])
            videos = []
            try:
                contents = data["contents"]["twoColumnSearchResultsRenderer"]["primaryContents"]["sectionListRenderer"]["contents"]
                item_section = next(c for c in contents if "itemSectionRenderer" in c)
                items = item_section["itemSectionRenderer"]["contents"]
            except Exception:
                logger.error("Failed to parse YouTube results JSON structure")
                return []

            for item in items:
                if "videoRenderer" in item:
                    vr = item["videoRenderer"]
                    try:
                        video_id = vr["videoId"]
                        title = vr["title"]["runs"][0]["text"]
                        channel = vr["ownerText"]["runs"][0]["text"]
                        desc = ""
                        if "detailedMetadataSnippets" in vr:
                            desc = vr["detailedMetadataSnippets"][0]["snippetText"]["runs"][0]["text"]
                        elif "descriptionSnippet" in vr:
                            desc = vr["descriptionSnippet"]["runs"][0]["text"]
                        videos.append({
                            "video_id": video_id, "title": title,
                            "channel": channel, "description": desc,
                            "category": "Discovery", "source": "search"
                        })
                        if len(videos) >= limit:
                            break
                    except KeyError:
                        continue
            return videos
    except Exception as e:
        logger.error(f"Error during YouTube search scraping: {e}")
        return []


def calculate_curiosity_score(conn, user_id: str) -> float:
    cursor = conn.cursor()
    cursor.execute("""
        SELECT COUNT(DISTINCT v.channel) FROM watch_history h
        JOIN videos v ON h.video_id = v.video_id WHERE h.user_id = ?
    """, (user_id,))
    unique_channels = cursor.fetchone()[0] or 0
    cursor.execute("SELECT COUNT(*) FROM graph_nodes WHERE type = 'domain' AND weight > 0.1")
    unique_domains = cursor.fetchone()[0] or 0
    cursor.execute("SELECT SUM(clicked + watched + (1 - skipped)) FROM feedback WHERE user_id = ?", (user_id,))
    interactions = cursor.fetchone()[0] or 0
    score = (unique_channels * 2.0) + (unique_domains * 5.0) + (interactions * 0.5)
    return min(100.0, max(10.0, score))


def rebuild_user_graph(user_id: str):
    """
    Rebuilds interest graph using Gemini AI to extract REAL topics from every video title.
    This ensures diverse interests (movies, sports, coding, entertainment) are all captured.
    """
    conn = get_db_connection()
    cursor = conn.cursor()

    cursor.execute("""
        SELECT h.video_id, h.completion_ratio, h.watch_time, h.timestamp,
               v.title, v.category, v.description, v.channel
        FROM watch_history h
        JOIN videos v ON h.video_id = v.video_id
        WHERE h.user_id = ?
        ORDER BY h.timestamp DESC
    """, (user_id,))
    history = cursor.fetchall()

    if not history:
        conn.close()
        return

    cursor.execute("DELETE FROM graph_edges")
    cursor.execute("DELETE FROM graph_nodes")

    now = datetime.utcnow()
    nodes = {}
    edges = {}

    def add_node(node_id, name, n_type, weight_contrib, timestamp):
        if node_id not in nodes:
            nodes[node_id] = {"name": name, "type": n_type, "weight": 0.0, "confidence": 1.0, "last_updated": timestamp}
        nodes[node_id]["weight"] += weight_contrib
        if timestamp > nodes[node_id]["last_updated"]:
            nodes[node_id]["last_updated"] = timestamp

    def add_edge(src, tgt, e_type, weight_contrib):
        if src == tgt:
            return
        k = (src, tgt, e_type)
        edges[k] = edges.get(k, 0.0) + weight_contrib

    for idx, row in enumerate(history):
        video_id = row["video_id"]
        completion = row["completion_ratio"]
        watch_time = row["watch_time"]
        timestamp = row["timestamp"]
        channel = row["channel"]
        title = row["title"]
        description = row["description"] or ""

        try:
            watch_date = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
            days_ago = (now - watch_date.replace(tzinfo=None)).days
        except Exception:
            days_ago = idx

        recency_decay = math.exp(-0.05 * max(0, days_ago))
        watch_minutes_log = math.log1p(watch_time / 60.0)
        video_weight = completion * watch_minutes_log * recency_decay

        if video_weight <= 0.01:
            continue

        # Add creator node
        creator_node_id = f"creator:{channel}"
        add_node(creator_node_id, channel, "creator", video_weight * 0.8, timestamp)

        # Use Gemini AI to extract REAL topics, domains, skills from the video title
        try:
            metadata = extract_video_metadata_ai(title, description)
            topics = metadata.get("topics", [])
            skills = metadata.get("skills", [])
            technologies = metadata.get("technologies", [])
            domains = metadata.get("domains", [])
        except Exception as e:
            logger.warning(f"Gemini extraction failed for '{title}': {e}. Using fallback.")
            topics = [title.split("|")[0].strip() if "|" in title else title[:40]]
            skills = []
            technologies = []
            domains = ["General"]

        # Ensure we always have at least one domain
        if not domains:
            domains = ["General"]

        # Add topic nodes
        for topic in topics[:5]:
            tid = f"topic:{topic}"
            add_node(tid, topic, "topic", video_weight * 1.0, timestamp)
            add_edge(creator_node_id, tid, "CREATED_BY", video_weight * 0.5)

        # Add domain nodes
        for domain in domains[:3]:
            did = f"domain:{domain}"
            add_node(did, domain, "domain", video_weight * 0.9, timestamp)
            add_edge(creator_node_id, did, "CREATED_BY", video_weight * 0.4)
            # Connect topics to domains
            for topic in topics[:5]:
                add_edge(f"topic:{topic}", did, "RELATED_TO", video_weight * 0.6)

        # Add technology nodes
        for tech in technologies[:3]:
            tech_id = f"tech:{tech}"
            add_node(tech_id, tech, "technology", video_weight * 0.9, timestamp)
            add_edge(tech_id, creator_node_id, "WATCHED", video_weight * 0.5)
            for domain in domains[:3]:
                add_edge(tech_id, f"domain:{domain}", "RELATED_TO", video_weight * 0.6)

        # Add skill nodes
        for skill in skills[:3]:
            sid = f"skill:{skill}"
            add_node(sid, skill, "skill", video_weight * 0.7, timestamp)

        # Cross-connect domains from this video to domains from other videos (INTERSECTS)
        domain_ids = [f"domain:{d}" for d in domains[:3]]
        for i in range(len(domain_ids)):
            for j in range(i + 1, len(domain_ids)):
                add_edge(domain_ids[i], domain_ids[j], "INTERSECTS", video_weight * 0.3)

    # Save to DB
    for node_id, data in nodes.items():
        cursor.execute("""
            INSERT OR REPLACE INTO graph_nodes (id, name, type, weight, confidence, last_updated)
            VALUES (?, ?, ?, ?, ?, ?)
        """, (node_id, data["name"], data["type"], data["weight"], data["confidence"], data["last_updated"]))

    for (src, tgt, e_type), w in edges.items():
        cursor.execute("""
            INSERT OR REPLACE INTO graph_edges (source_id, target_id, type, weight)
            VALUES (?, ?, ?, ?)
        """, (src, tgt, e_type, w))

    conn.commit()
    conn.close()
    logger.info(f"Graph rebuild completed. {len(nodes)} nodes, {len(edges)} edges.")


def rank_candidates(user_id: str, candidates: list) -> list:
    """
    Ranks candidates with diversity enforcement.
    """
    conn = get_db_connection()
    cursor = conn.cursor()

    cursor.execute("SELECT name, type, weight FROM graph_nodes ORDER BY weight DESC LIMIT 20")
    top_nodes = cursor.fetchall()

    user_interests = {n["name"].lower(): n["weight"] for n in top_nodes}
    user_types = {n["name"].lower(): n["type"] for n in top_nodes}

    cursor.execute("SELECT video_id FROM watch_history WHERE user_id = ? ORDER BY timestamp DESC LIMIT 30", (user_id,))
    recent_watched = set(r[0] for r in cursor.fetchall())

    cursor.execute("""
        SELECT DISTINCT v.channel FROM watch_history h JOIN videos v ON h.video_id = v.video_id
        WHERE h.user_id = ? ORDER BY h.timestamp DESC LIMIT 15
    """, (user_id,))
    recent_channels = set(r[0].lower() for r in cursor.fetchall())

    ranked_results = []
    seen_channels_in_results = {}

    for cand in candidates:
        video_id = cand["video_id"]
        title = cand["title"]
        channel = cand["channel"]
        desc = cand.get("description", "")

        if video_id in recent_watched:
            continue

        title_lower = title.lower()
        desc_lower = desc.lower() if desc else ""
        channel_lower = channel.lower()

        # A. Interest Match
        interest_match = 0.0
        matched_interests = []
        for item, weight in user_interests.items():
            if item in title_lower or item in desc_lower or item in channel_lower:
                interest_match += weight
                matched_interests.append(item)
        interest_match = min(1.0, interest_match / 5.0) if user_interests else 0.2

        # B. Novelty
        novelty = 1.0
        if channel_lower in recent_channels:
            novelty -= 0.4

        # C. Educational Quality
        educational_quality = 0.1
        for kw in EDUCATIONAL_KEYWORDS:
            if kw in title_lower or kw in desc_lower:
                educational_quality += 0.15
        educational_quality = min(1.0, educational_quality)

        # D. Creator Diversity - penalize if too many results from same channel already
        creator_diversity = 1.0
        count_in_results = seen_channels_in_results.get(channel_lower, 0)
        if count_in_results >= 2:
            creator_diversity = 0.2  # strong penalty
        elif count_in_results >= 1:
            creator_diversity = 0.6

        # E. Intersection Bonus
        matched_types = set(user_types.get(m, "other") for m in matched_interests)
        intersection_bonus = 0.0
        if len(matched_types) >= 2:
            intersection_bonus = 0.5

        final_score = (
            0.25 * interest_match +
            0.20 * novelty +
            0.15 * educational_quality +
            0.15 * creator_diversity +
            0.25 * intersection_bonus
        )

        # Determine category
        category = "Safe Recommendation"
        if intersection_bonus > 0:
            category = "Intersection Discovery"
        elif novelty > 0.8 and interest_match > 0.3:
            category = "Unexpected Connections"
        elif educational_quality > 0.6:
            category = "Adjacent Discovery"
        elif novelty > 0.9:
            category = "Expand Your Horizon"
        if novelty > 0.95 and len(matched_interests) > 0 and random.random() < 0.3:
            category = "Hidden Gems"

        ranked_results.append({
            "video_id": video_id, "title": title, "channel": channel,
            "score": final_score, "category": category,
            "matched_interests": matched_interests, "description": desc
        })
        seen_channels_in_results[channel_lower] = count_in_results + 1

    ranked_results.sort(key=lambda x: x["score"], reverse=True)
    conn.close()
    return ranked_results


def generate_recommendations_workflow(user_id: str, homepage_candidates: list) -> list:
    """
    Core engine:
    1. Groups interests by domain (e.g. Entertainment, Programming, Sports, Movies)
    2. Generates SEPARATE search queries for EACH interest cluster
    3. Intersects clusters to find cross-topic videos
    4. Ranks everything with diversity enforcement
    """
    conn = get_db_connection()
    cursor = conn.cursor()

    # Fetch ALL domain nodes, grouped by type
    cursor.execute("""
        SELECT name, type, weight FROM graph_nodes
        WHERE type IN ('domain', 'topic', 'technology')
        ORDER BY weight DESC
    """)
    all_nodes = cursor.fetchall()
    conn.close()

    # Group nodes into clusters by domain
    domain_clusters = {}  # domain_name -> weight
    topic_list = []       # all topic names for intersection searches
    for n in all_nodes:
        name = n["name"]
        n_type = n["type"]
        weight = n["weight"]
        if n_type == "domain":
            domain_clusters[name] = weight
        else:
            topic_list.append(name)

    logger.info(f"User interest clusters: {list(domain_clusters.keys())}")
    logger.info(f"User topics: {topic_list[:10]}")

    all_candidates = list(homepage_candidates)

    # STRATEGY 1: Search for EACH domain cluster separately
    # This ensures we get diverse results across ALL interests
    domain_names = list(domain_clusters.keys())
    random.shuffle(domain_names)

    for domain in domain_names[:5]:  # Search up to 5 different domains
        query = f"{domain} best videos"
        logger.info(f"Discovery search (cluster): '{query}'")
        results = search_youtube_scraping(query, limit=5)
        all_candidates.extend(results)

    # STRATEGY 2: Intersection searches — combine 2 DIFFERENT domains
    if len(domain_names) >= 2:
        # Generate 3 intersection queries from different domain pairs
        pairs_tried = set()
        for _ in range(3):
            d1 = random.choice(domain_names)
            remaining = [d for d in domain_names if d != d1]
            if not remaining:
                continue
            d2 = random.choice(remaining)
            pair_key = tuple(sorted([d1, d2]))
            if pair_key in pairs_tried:
                continue
            pairs_tried.add(pair_key)
            query = f"{d1} {d2}"
            logger.info(f"Discovery search (intersection): '{query}'")
            results = search_youtube_scraping(query, limit=5)
            all_candidates.extend(results)

    # STRATEGY 3: Topic-specific deep dives
    if topic_list:
        topic_pick = random.choice(topic_list[:8])
        query = f"{topic_pick} explained in depth"
        logger.info(f"Discovery search (deep dive): '{query}'")
        results = search_youtube_scraping(query, limit=5)
        all_candidates.extend(results)

    # Deduplicate
    seen_ids = set()
    unique_candidates = []
    for c in all_candidates:
        if c["video_id"] not in seen_ids:
            seen_ids.add(c["video_id"])
            unique_candidates.append(c)

    logger.info(f"Total unique candidates for ranking: {len(unique_candidates)}")

    # Rank
    ranked = rank_candidates(user_id, unique_candidates)

    # POST-RANKING: Enforce final feed diversity
    # Pick recommendations ensuring no more than 2 from same domain cluster
    final_feed = diversify_feed(ranked, max_per_cluster=2, total=20)

    # Add AI explanations
    for rec in final_feed:
        matched = rec["matched_interests"] if rec["matched_interests"] else ["Curiosity"]
        rec["explanation"] = generate_recommendation_explanation(
            video_title=rec["title"],
            category=rec["category"],
            matched_interests=matched
        )

    return final_feed


def diversify_feed(ranked: list, max_per_cluster: int = 2, total: int = 20) -> list:
    """
    Ensures the final feed contains videos from DIFFERENT interest clusters.
    No single cluster can dominate the feed.
    """
    feed = []
    channel_count = {}
    keyword_count = {}

    for rec in ranked:
        if len(feed) >= total:
            break

        channel = rec["channel"].lower()
        # Limit per channel
        if channel_count.get(channel, 0) >= max_per_cluster:
            continue

        # Limit per matched interest keyword (prevents all-AI or all-programming feeds)
        dominated = False
        for interest in rec.get("matched_interests", []):
            if keyword_count.get(interest, 0) >= 3:
                dominated = True
                break
        if dominated:
            continue

        feed.append(rec)
        channel_count[channel] = channel_count.get(channel, 0) + 1
        for interest in rec.get("matched_interests", []):
            keyword_count[interest] = keyword_count.get(interest, 0) + 1

    # If we haven't filled the feed, add remaining without restrictions
    if len(feed) < total:
        existing_ids = set(r["video_id"] for r in feed)
        for rec in ranked:
            if len(feed) >= total:
                break
            if rec["video_id"] not in existing_ids:
                feed.append(rec)

    return feed
