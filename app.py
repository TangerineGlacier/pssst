import datetime
import os
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from google import genai

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DEMO_DIR = BASE_DIR / "demo"

app = FastAPI(title="PSSST")


def _get_genai_client() -> genai.Client:
    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        raise HTTPException(
            status_code=500,
            detail="GEMINI_API_KEY is not set. Add it to your local .env or Cloud Run secret.",
        )
    return genai.Client(api_key=api_key, http_options={"api_version": "v1beta"})


@app.get("/healthz")
def healthz():
    return {"status": "ok"}


@app.post("/token")
def create_ephemeral_token():
    client = _get_genai_client()
    now = datetime.datetime.now(tz=datetime.timezone.utc)
    try:
        token = client.auth_tokens.create(
            config={
                "uses": 1,
                "expire_time": now + datetime.timedelta(minutes=30),
                "new_session_expire_time": now + datetime.timedelta(minutes=2),
            }
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed to create token: {exc}") from exc
    return {"token": token.name}


@app.get("/")
def index():
    return FileResponse(STATIC_DIR / "index.html")


app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
if DEMO_DIR.exists():
    app.mount("/demo", StaticFiles(directory=str(DEMO_DIR)), name="demo")


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", "8080"))
    uvicorn.run(app, host="0.0.0.0", port=port)
