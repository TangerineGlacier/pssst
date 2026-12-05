# pssst — Agent Instructions

This app deploys to **Google Cloud Run** (`asia-southeast1`). Every service, container, and config change must satisfy the Cloud Run runtime contract below.

## Cloud Run Runtime Contract

- **Host and port**: Bind the HTTP server to `0.0.0.0` (all interfaces) and listen on the `PORT` environment variable, defaulting to `8080`.
- **Stateless execution**: Keep the app stateless; store any persistent state in an external service rather than local container disk.
- **Health check**: Expose `GET /healthz` returning HTTP `200` with `{"status": "ok"}`.
- **Secrets via environment**: Read `GEMINI_API_KEY` and all other secrets from environment variables at runtime (injected via Cloud Run Secret Manager). Keep secrets, `.env` files, and GCP `.json` credential files out of source code, git commits, and container images.
- **Gemini SDK**: Use the official Google GenAI SDK (`google-genai` / `from google import genai` in Python, or `@google/genai` in JS/TS).
- **Container packaging**: Maintain a production-ready `Dockerfile` and dependency manifest (`requirements.txt`, `package.json`, etc.) at the repo root that starts the server on `0.0.0.0` and `${PORT:-8080}`. Keep `.dockerignore` up to date so local files, docs, and credentials stay out of images.

## Readiness Check

Before finishing a build or preparing a deploy, verify every item:
1. Server binds to `0.0.0.0` and honors `PORT` (default `8080`).
2. `GET /healthz` returns HTTP `200` and `{"status": "ok"}`.
3. `Dockerfile` and dependency manifest build cleanly and exclude secrets/local files via `.dockerignore`.
4. No hardcoded API keys or `.json` credential files exist in the repo or image.

## Deployment Reference

When deploying to Cloud Run, configuring Secret Manager, rolling back a revision, or debugging a deploy failure (`403`, container start failure, `402`/`429`), read [`docs/cloud-run-deploy.md`](docs/cloud-run-deploy.md).
