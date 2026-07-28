import os
import json
import logging
import google.generativeai as genai
from dotenv import load_dotenv

# Load env variables
load_dotenv()

# Configure Logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# Configure Gemini
api_key = os.getenv("GEMINI_API_KEY")
if api_key:
    genai.configure(api_key=api_key)
    logger.info("Gemini API configured successfully.")
else:
    logger.warning("GEMINI_API_KEY not found in environment. Running in mock/fallback mode.")

def get_embedding(text: str) -> list:
    """
    Get 768-dimensional embedding from Gemini for the given text.
    Falls back to mock embedding if API is unavailable.
    """
    if not api_key:
        return [0.0] * 768

    try:
        # Truncate text if too long (embeddings can handle up to 2048 tokens or so, but let's be safe)
        truncated_text = text[:8000]
        result = genai.embed_content(
            model="models/text-embedding-004",
            contents=truncated_text,
            task_type="retrieval_document"
        )
        return result['embedding']
    except Exception as e:
        logger.error(f"Error calling Gemini Embedding API: {e}. Falling back to mock embedding.")
        # Fallback mock embedding: deterministic based on text hash
        import hashlib
        h = hashlib.sha256(text.encode('utf-8')).digest()
        mock_emb = []
        for i in range(768):
            byte_idx = i % 32
            val = (h[byte_idx] / 255.0) - 0.5
            mock_emb.append(val)
        return mock_emb

def extract_video_metadata_ai(title: str, description: str, transcript: str = "") -> dict:
    """
    Use Gemini to extract structured topics, skills, technologies, domains, 
    difficulty, and learning objectives from the video title, description, and transcript.
    """
    default_response = {
        "topics": [title.split()[0]] if title else ["General"],
        "skills": ["Learning"],
        "technologies": [],
        "domains": ["General Education"],
        "difficulty": "Intermediate",
        "learning_objectives": ["Understand this video content"]
    }
    
    if not api_key:
        return default_response

    prompt = f"""
    You are an AI that analyzes educational content. Analyze the following YouTube video details and extract educational metadata.
    
    Video Title: {title}
    Video Description: {description}
    Video Transcript Snippet: {transcript[:5000]}
    
    Respond in JSON format with exactly the following structure:
    {{
        "topics": ["list of specific concepts, theories, or subjects discussed in the video"],
        "skills": ["list of practical skills or capabilities a viewer gains from this video"],
        "technologies": ["list of specific tools, software, libraries, frameworks, programming languages, or technical platforms mentioned"],
        "domains": ["broad academic or professional fields this video relates to, e.g., Computer Science, Economics, Biology, Space Science, Marketing"],
        "difficulty": "one of 'Beginner', 'Intermediate', or 'Advanced'",
        "learning_objectives": ["list of 1-3 specific learning outcomes for the viewer"]
    }}
    
    Provide ONLY the raw JSON object, no explanation, no markdown tags. Ensure it parses cleanly as JSON.
    """
    
    try:
        model = genai.GenerativeModel('gemini-1.5-flash')
        response = model.generate_content(
            prompt,
            generation_config={"response_mime_type": "application/json"}
        )
        
        # Parse JSON response
        data = json.loads(response.text.strip())
        
        # Verify structure
        for key in ["topics", "skills", "technologies", "domains", "difficulty", "learning_objectives"]:
            if key not in data:
                data[key] = default_response[key]
                
        return data
    except Exception as e:
        logger.error(f"Error calling Gemini LLM API for metadata extraction: {e}. Falling back to heuristics.")
        return default_response

def generate_recommendation_explanation(video_title: str, category: str, matched_interests: list) -> str:
    """
    Generates a concise, context-aware reason for recommending a video (<30 words).
    """
    interests_str = ", ".join(matched_interests[:3])
    default_explanation = f"Matches your interest in {interests_str or 'education'}."
    
    if not api_key or not matched_interests:
        return default_explanation

    prompt = f"""
    We are recommending a YouTube video to a user. Write a concise, engaging explanation (under 25 words) why this is recommended.
    
    Video Title: {video_title}
    Video Category / Node Type: {category}
    User's Matched Interests: {interests_str}
    
    Examples:
    - "Connects your interest in Programming and Startups through building AI applications."
    - "Surfaces an expert lecture in Quantum Physics, adjacent to your studies in Mathematics."
    - "An educational gem introducing Behavioral Design, matching your psychology interests."
    
    Provide ONLY the single-sentence explanation. No quotes. Under 25 words.
    """
    
    try:
        model = genai.GenerativeModel('gemini-1.5-flash')
        response = model.generate_content(prompt)
        text = response.text.strip().replace('"', '')
        return text if len(text.split()) < 35 else default_explanation
    except Exception as e:
        logger.error(f"Error generating explanation: {e}")
        return default_explanation

if __name__ == "__main__":
    # Quick test
    test_title = "FastAPI Tutorial - Build a High-Performance API in Python"
    test_desc = "Learn how to use FastAPI to create asynchronous REST APIs in Python. We cover routing, pydantic, and SQLite integration."
    print("Extracting metadata...")
    print(json.dumps(extract_video_metadata_ai(test_title, test_desc), indent=2))
    print("\nGetting embedding snippet...")
    emb = get_embedding(test_title)
    print(f"Embedding dimensions: {len(emb)}, First 5 values: {emb[:5]}")
