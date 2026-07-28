import os
import uvicorn
from fastapi import FastAPI, HTTPException, BackgroundTasks
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import List, Optional
from datetime import datetime

from backend.database import init_db, get_db_connection
from backend.services.gemini_service import get_embedding, extract_video_metadata_ai
from backend.services.recommendation_service import rebuild_user_graph, generate_recommendations_workflow, calculate_curiosity_score

app = FastAPI(title="Vein Recommendation Intelligence API")

# Configure CORS so Chrome extension can communicate with localhost
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Initialize database on startup
@app.on_event("startup")
def startup_event():
    init_db()

# Pydantic Schemas
class VideoHistoryItem(BaseModel):
    video_id: str
    title: str
    channel: str
    category: Optional[str] = "Education"
    description: Optional[str] = ""
    watch_time: float # in seconds
    completion_ratio: float # 0.0 to 1.0
    timestamp: str # ISO string

class SyncHistoryRequest(BaseModel):
    user_id: str
    history: List[VideoHistoryItem]

class CandidateItem(BaseModel):
    video_id: str
    title: str
    channel: str
    description: Optional[str] = ""
    category: Optional[str] = "Discovery"

class RecommendRequest(BaseModel):
    user_id: str
    candidates: List[CandidateItem]

class FeedbackRequest(BaseModel):
    user_id: str
    video_id: str
    clicked: bool
    watched: bool
    skipped: bool

# Endpoints
@app.post("/api/sync")
def sync_history(req: SyncHistoryRequest, background_tasks: BackgroundTasks):
    """
    Ingests raw YouTube history from extension, updates local database, 
    triggers metadata processing, and updates the interest graph.
    """
    conn = get_db_connection()
    cursor = conn.cursor()
    
    try:
        # 1. Ensure user exists
        cursor.execute("INSERT OR IGNORE INTO users (user_id, created_at) VALUES (?, ?)", 
                       (req.user_id, datetime.utcnow().isoformat()))
        
        # 2. Ingest videos & history
        for item in req.history:
            # Insert video (ignore if already exists to save time, or update description/category if empty)
            cursor.execute("""
                INSERT OR IGNORE INTO videos (video_id, title, channel, category, description, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
            """, (item.video_id, item.title, item.channel, item.category, item.description, datetime.utcnow().isoformat()))
            
            # Insert watch history log
            cursor.execute("""
                INSERT INTO watch_history (user_id, video_id, watch_time, completion_ratio, timestamp)
                VALUES (?, ?, ?, ?, ?)
            """, (req.user_id, item.video_id, item.watch_time, item.completion_ratio, item.timestamp))
            
        conn.commit()
    except Exception as e:
        conn.rollback()
        conn.close()
        raise HTTPException(status_code=500, detail=f"Database synchronization error: {str(e)}")
    
    conn.close()
    
    # Rebuild user graph
    try:
        rebuild_user_graph(req.user_id)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error rebuilding interest graph: {str(e)}")
        
    return {"success": True, "message": f"Successfully synced {len(req.history)} watch history entries and updated the interest graph."}

@app.post("/api/recommend")
def recommend_videos(req: RecommendRequest):
    """
    Receives current screen candidates, merges them with crawled discoveries, 
    ranks them using multi-objective scoring, and returns feed suggestions.
    """
    try:
        # Standardize formats
        candidates_list = [
            {
                "video_id": c.video_id,
                "title": c.title,
                "channel": c.channel,
                "description": c.description,
                "category": c.category
            }
            for c in req.candidates
        ]
        
        recs = generate_recommendations_workflow(req.user_id, candidates_list)
        
        # Calculate stats to return
        conn = get_db_connection()
        curiosity_score = calculate_curiosity_score(conn, req.user_id)
        
        cursor = conn.cursor()
        cursor.execute("SELECT COUNT(*) FROM graph_nodes")
        total_nodes = cursor.fetchone()[0] or 0
        conn.close()
        
        return {
            "recommendations": recs,
            "curiosity_score": round(curiosity_score, 1),
            "total_nodes": total_nodes
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error generating recommendations: {str(e)}")

@app.post("/api/feedback")
def log_feedback(req: FeedbackRequest):
    """
    Logs feedback signals (clicks, skips, and watch completions) to adapt the recommendation engine.
    """
    conn = get_db_connection()
    cursor = conn.cursor()
    
    try:
        cursor.execute("""
            INSERT INTO feedback (user_id, video_id, clicked, watched, skipped, timestamp)
            VALUES (?, ?, ?, ?, ?, ?)
        """, (req.user_id, req.video_id, int(req.clicked), int(req.watched), int(req.skipped), datetime.utcnow().isoformat()))
        conn.commit()
    except Exception as e:
        conn.rollback()
        conn.close()
        raise HTTPException(status_code=500, detail=f"Error logging feedback: {str(e)}")
        
    conn.close()
    return {"success": True, "message": "Feedback logged."}

@app.get("/api/profile")
def get_user_profile(user_id: str):
    """
    Retrieves aggregated dashboard metrics (top interests, curiosity levels, history stats).
    """
    conn = get_db_connection()
    cursor = conn.cursor()
    
    try:
        # Get curiosity score
        curiosity_score = calculate_curiosity_score(conn, user_id)
        
        # Get count of total nodes and edges
        cursor.execute("SELECT COUNT(*) FROM graph_nodes")
        total_nodes = cursor.fetchone()[0] or 0
        
        cursor.execute("SELECT COUNT(*) FROM graph_edges")
        total_edges = cursor.fetchone()[0] or 0
        
        # Get top 8 nodes ordered by weight
        cursor.execute("""
            SELECT name, type, weight FROM graph_nodes
            ORDER BY weight DESC LIMIT 8
        """)
        top_interests = [
            {"name": row["name"], "type": row["type"], "weight": round(row["weight"], 2)}
            for row in cursor.fetchall()
        ]
        
        # Get recent 5 watched videos
        cursor.execute("""
            SELECT v.title, v.channel, h.timestamp FROM watch_history h
            JOIN videos v ON h.video_id = v.video_id
            WHERE h.user_id = ?
            ORDER BY h.timestamp DESC LIMIT 5
        """, (user_id,))
        recent_watches = [
            {"title": row["title"], "channel": row["channel"], "timestamp": row["timestamp"]}
            for row in cursor.fetchall()
        ]
        
        conn.close()
        return {
            "curiosity_score": round(curiosity_score, 1),
            "total_nodes": total_nodes,
            "total_edges": total_edges,
            "top_interests": top_interests,
            "recent_watches": recent_watches
        }
    except Exception as e:
        conn.close()
        raise HTTPException(status_code=500, detail=f"Error loading profile details: {str(e)}")

@app.get("/api/health")
def health_check():
    return {"status": "ok", "timestamp": datetime.utcnow().isoformat()}

if __name__ == "__main__":
    uvicorn.run("backend.main:app", host="127.0.0.1", port=8000, reload=True)
