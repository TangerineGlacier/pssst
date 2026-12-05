# Cloud Run Deployment Runbook

Target platform: **Google Cloud Run** in `asia-southeast1` (Singapore).

## 1. One-Time GCP Project Setup

```bash
export PROJECT_ID=$(gcloud config get-value project)
export REGION=asia-southeast1
export SERVICE_NAME=pssst

gcloud config set run/region "$REGION"
gcloud services enable \
  run.googleapis.com \
  artifactregistry.googleapis.com \
  cloudbuild.googleapis.com \
  secretmanager.googleapis.com
```

## 2. Store `GEMINI_API_KEY` in Secret Manager

Prefer Secret Manager over plain `--set-env-vars` (plain env vars are visible in the Cloud Run console).

- **Quota/tier rule**: A Gemini API key's billing tier and rate limits follow the project where the key was created, not the Cloud Run host project. For Free Tier without prepaid credit prompts (`HTTP 402`), create the key in an **unbilled** Google AI Studio project.

```bash
export KEY="AIzaSy..."

gcloud secrets create gemini-api-key --replication-policy="automatic"
printf "%s" "$KEY" | gcloud secrets versions add gemini-api-key --data-file=-

PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format="value(projectNumber)")
gcloud secrets add-iam-policy-binding gemini-api-key \
  --member="serviceAccount:${PROJECT_NUMBER}-compute@developer.gserviceaccount.com" \
  --role="roles/secretmanager.secretAccessor"
```

Verify version 1 is `ENABLED`:
```bash
gcloud secrets versions list gemini-api-key
```

## 3. Local Smoke Test

Run the app locally on port `8080` and verify `/healthz`:
```bash
curl -i http://localhost:8080/healthz
# Expected: HTTP 200 with {"status":"ok"}
```

## 4. Deploy to Cloud Run

### Source deploy (fastest)
```bash
gcloud run deploy "$SERVICE_NAME" \
  --source . \
  --region "$REGION" \
  --allow-unauthenticated \
  --set-secrets="GEMINI_API_KEY=gemini-api-key:latest"
```

### Explicit container build + Artifact Registry
```bash
export REPO_NAME=pssst-repo

gcloud artifacts repositories create "$REPO_NAME" \
  --repository-format=docker \
  --location="$REGION"
gcloud auth configure-docker "${REGION}-docker.pkg.dev"

gcloud builds submit \
  --tag "${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO_NAME}/${SERVICE_NAME}:1.0.0"

gcloud run deploy "$SERVICE_NAME" \
  --image "${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO_NAME}/${SERVICE_NAME}:1.0.0" \
  --region "$REGION" \
  --allow-unauthenticated \
  --set-secrets="GEMINI_API_KEY=gemini-api-key:latest"
```

## 5. Post-Deploy Verification

```bash
export SERVICE_URL=$(gcloud run services describe "$SERVICE_NAME" --region "$REGION" --format='value(status.url)')
curl -i "$SERVICE_URL/healthz"
gcloud run services logs read "$SERVICE_NAME" --region "$REGION" --limit 50
```

Confirm:
1. `SERVICE_URL` resolves over public HTTPS (`https://*.run.app`).
2. `GET $SERVICE_URL/healthz` returns HTTP `200` with `{"status":"ok"}`.
3. Logs show clean startup and incoming requests with no `500` or `429` errors.

## 6. Key Rotation & Rollback

Rotate secret:
```bash
printf "%s" "$NEW_KEY" | gcloud secrets versions add gemini-api-key --data-file=-
gcloud run deploy "$SERVICE_NAME" --source . --region "$REGION" \
  --allow-unauthenticated \
  --remove-env-vars="GEMINI_API_KEY" \
  --set-secrets="GEMINI_API_KEY=gemini-api-key:2"
gcloud secrets versions disable 1 --secret="gemini-api-key"
```

Shift 100% traffic to latest revision:
```bash
gcloud run services update-traffic "$SERVICE_NAME" --region "$REGION" --to-latest
```

## 7. Quick-Fix Troubleshooting

| Issue | Root Cause | Fix |
| --- | --- | --- |
| `403 Forbidden` | Missing public ingress permission | Deploy with `--allow-unauthenticated` |
| Container failed to start | Bound to `127.0.0.1` or wrong port | Bind to `0.0.0.0` and `${PORT:-8080}` |
| `HTTP 402` / `429` | Billed project credit check or quota exceeded | Use a key from an unbilled Free Tier AI Studio project |
