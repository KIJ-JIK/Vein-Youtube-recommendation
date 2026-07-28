import sqlite3
import os
import json
from datetime import datetime
from dotenv import load_dotenv

# Load env
load_dotenv()

DB_PATH = os.getenv("DATABASE_PATH", "vein.db")

def get_db_connection():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    # Enable foreign keys
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn

def init_db():
    conn = get_db_connection()
    cursor = conn.cursor()
    
    # 1. Users table
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS users (
        user_id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL
    );
    """)
    
    # 2. Videos table (stores metadata, transcripts, and embeddings)
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS videos (
        video_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        channel TEXT NOT NULL,
        category TEXT,
        description TEXT,
        transcript TEXT,
        embedding TEXT, -- JSON string of float array
        created_at TEXT NOT NULL
    );
    """)
    
    # 3. Watch History table
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS watch_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        video_id TEXT NOT NULL,
        watch_time REAL NOT NULL, -- in seconds
        completion_ratio REAL NOT NULL, -- between 0.0 and 1.0
        timestamp TEXT NOT NULL, -- ISO timestamp
        FOREIGN KEY (user_id) REFERENCES users(user_id),
        FOREIGN KEY (video_id) REFERENCES videos(video_id)
    );
    """)
    
    # 4. Graph Nodes table
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS graph_nodes (
        id TEXT PRIMARY KEY, -- e.g. "topic:Machine Learning" or "creator:3Blue1Brown"
        name TEXT NOT NULL,
        type TEXT NOT NULL, -- 'topic', 'creator', 'skill', 'domain', 'technology'
        weight REAL NOT NULL DEFAULT 0.0,
        confidence REAL NOT NULL DEFAULT 1.0,
        last_updated TEXT NOT NULL
    );
    """)
    
    # 5. Graph Edges table
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS graph_edges (
        source_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        type TEXT NOT NULL, -- 'WATCHED', 'RELATED_TO', 'LEARNS', 'INTERSECTS', 'CREATED_BY'
        weight REAL NOT NULL DEFAULT 0.0,
        PRIMARY KEY (source_id, target_id, type),
        FOREIGN KEY (source_id) REFERENCES graph_nodes(id) ON DELETE CASCADE,
        FOREIGN KEY (target_id) REFERENCES graph_nodes(id) ON DELETE CASCADE
    );
    """)
    
    # 6. Feedback table (user interaction logs)
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS feedback (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        video_id TEXT NOT NULL,
        clicked INTEGER NOT NULL DEFAULT 0, -- 1 = yes, 0 = no
        watched INTEGER NOT NULL DEFAULT 0, -- 1 = yes, 0 = no
        skipped INTEGER NOT NULL DEFAULT 0, -- 1 = yes, 0 = no
        timestamp TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(user_id)
    );
    """)
    
    conn.commit()
    conn.close()
    print("Database initialized successfully.")

if __name__ == "__main__":
    init_db()
