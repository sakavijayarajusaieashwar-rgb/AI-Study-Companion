# Study Companion

A private study workspace for uploading course materials, asking questions about them, practicing with generated quizzes, and creating revision schedules.

## Features

- Account signup, login, and protected study data.
- Upload PDF, TXT, and Markdown documents up to 10 MB each.
- Store original files in MongoDB Atlas GridFS.
- Extract PDF text with page numbers and reject empty, malformed, oversized, password-protected or scanned-only PDFs.
- Return accepted uploads before chunking and embedding finish; Atlas documents become `ready` only after Vector Search can find all their chunks.
- Chunk text with overlap, generate Gemini embeddings in bounded concurrent batches with rate-limit retries, and bulk-store chunks.
- Retrieve up to five relevant chunks, using Atlas Vector Search on Atlas and user/document-scoped local ranking when no Atlas matches are available.
- Stream chat responses with server-mapped, validated document/page citations; rejected, uncited, or overloaded answers show a retry action.
- Generate quizzes, save attempts, track weak topics and prioritize them in revision plans.
- Delete document metadata, chunks, saved references and GridFS files.
- Select up to five materials for each study tool.

Image-only PDFs are not OCR processed. Extracted text is capped at 500,000 characters per document.

## Requirements

- Node.js 22.12 or newer.
- MongoDB Atlas account and a free cluster.
- Google Gemini API key for chat, quizzes, and revision plans.

The Atlas free cluster currently includes 0.5 GB of data storage; GridFS files and database indexes use that same storage allowance. Free-tier quotas can change. Gemini API availability and quotas depend on Google's current terms, account, and region.
When using Gemini's free tier, Google may use submitted prompts and responses to improve its products. Selected document text is sent to Gemini for AI features; avoid uploading sensitive material. See [Google's Gemini API terms and pricing](https://ai.google.dev/gemini-api/docs/pricing).

## Configure the backend

From the project root:

```bash
cd backend
npm install
```

Create `backend/.env` from `.env.example`. `.env` files are ignored by Git:

```dotenv
PORT=4000
MONGODB_URI=mongodb+srv://<database-user>:<encoded-password>@<cluster-host>/ai-study-companion?retryWrites=true&w=majority
JWT_SECRET=<a-unique-random-secret-at-least-32-characters>
GEMINI_API_KEY=<your-Google-AI-Studio-key>
GEMINI_EMBEDDING_MODEL=gemini-embedding-001
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_FALLBACK_MODEL=gemini-3.8-flash
FRONTEND_ORIGIN=http://localhost:5173
```

Use the connection string provided by Atlas and URL-encode special characters in the database password. Keep `.env` and API keys private; do not commit them or paste them into chat. Allow your development IP address in Atlas Network Access.
For local development, the backend accepts `localhost` and `127.0.0.1` as equivalent frontend hosts on the configured port; deployed origins remain restricted to `FRONTEND_ORIGIN`.
Streaming chat uses the primary Gemini model with minimal thinking for Gemini 3.5 and low thinking for other Gemini 3 models. Gemini requests time out after `GEMINI_TIMEOUT_MS`; chat retries temporary 503 errors with backoff before returning `AI is busy, try again.` Quiz and revision-plan generation use the configured fallback model after a primary-model 503.

Start the API:

```bash
npm run dev
```

The health endpoint is `http://localhost:4000/api/health`.

## Configure and run the frontend

The frontend workspace is `frontend/ai-study-companion/`; install and run it from there:

```bash
cd frontend/ai-study-companion
npm install
npm run dev
```

The development server prints the local URL (normally `http://localhost:5173`). The frontend calls `http://localhost:4000/api` by default. To use a different backend URL, set `VITE_API_URL` in the frontend app's local environment.

## Build checks

```bash
cd backend
npm run build
npm test

cd ../frontend/ai-study-companion
npm run lint
npm run build
```

The isolation integration test is skipped unless `MONGODB_TEST_URI` is set. It exercises document deletion transactions, so use a disposable replica-set database (Atlas or a local replica set) whose name contains `test`; it must never point to a production database:

```bash
cd backend
MONGODB_TEST_URI='mongodb://127.0.0.1:27017/ai_study_companion_test' npm test
```

## Production deployment

### Environment variables

Set these on the backend service. Do not commit `.env` files or put backend secrets in Vercel:

| Variable | Required | Purpose |
|---|---:|---|
| `PORT` | No | HTTP port; defaults to `4000` (Render supplies its own port). |
| `MONGODB_URI` | Yes | MongoDB Atlas connection string for the application database. |
| `JWT_SECRET` | Yes | Random signing key of at least 32 characters. |
| `GEMINI_API_KEY` | For AI features | Google AI Studio API key. |
| `GEMINI_EMBEDDING_MODEL` | No | Embedding model; defaults to `gemini-embedding-001`. |
| `GEMINI_MODEL` | No | Primary generation model; defaults to `gemini-3.5-flash-lite`. |
| `GEMINI_FALLBACK_MODEL` | No | Fallback generation model; defaults to `gemini-3.8-flash`. |
| `GEMINI_TIMEOUT_MS` | No | Gemini request timeout from 1,000 to 180,000 ms; defaults to `60000`. |
| `FRONTEND_ORIGIN` | Yes | Exact deployed frontend origin, without a trailing slash (for example `https://your-app.vercel.app`). |

Set `VITE_API_URL` on the frontend build to the backend API URL, including `/api` (for example `https://your-api.onrender.com/api`). The frontend `.env.example` uses the local development URL.

### Vercel, Render, and Atlas

1. **MongoDB Atlas:** create a database user with only the permissions the app needs, use its URL-encoded password in `MONGODB_URI`, and allow the backend's outbound network access in Atlas Network Access. Keep the Atlas URI and Gemini key only in the backend's environment.
2. **Render backend:** create a Node web service rooted at `backend/`; build with `npm ci && npm run build`, start with `npm start`, and set the backend variables above. Set `FRONTEND_ORIGIN` to the exact Vercel production origin. The API health check is `/api/health`; it returns 503 until MongoDB is connected.
3. **Vercel frontend:** set the project root to `frontend/ai-study-companion/`, build with `npm run build`, publish `dist/`, and set `VITE_API_URL` to the Render API URL ending in `/api`. After deployment, set the backend `FRONTEND_ORIGIN` to the actual Vercel domain (or custom domain) and redeploy the backend.
4. **Cold starts:** Render free instances may sleep and take time to wake. The first request after inactivity can be slower or time out; the UI exposes retry actions. Consider an always-on backend for latency-sensitive use.

The backend creates the Atlas Vector Search index named `document_chunks_vector` at startup. If creating it manually, use this index definition on the `documentchunks` collection:

```json
{
  "fields": [
    { "type": "vector", "path": "embedding", "numDimensions": 768, "similarity": "cosine" },
    { "type": "filter", "path": "userId" },
    { "type": "filter", "path": "documentId" }
  ]
}
```

Choose the Atlas index type **Vector Search** and name it `document_chunks_vector`. The filter fields must remain indexed as ObjectIds to match stored chunks and the application's user/document isolation filters.

The API uses Helmet, exact-origin CORS, a 100 KB JSON body limit, a 10 MB upload limit, and in-memory rate limits (20 auth attempts, 20 uploads, and 30 study requests per 15 minutes). Those counters are per backend process; configure a shared rate-limit store before running multiple API instances.

## API overview

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/health` | Health check including MongoDB connection readiness |
| POST | `/api/auth/signup` | Create an account |
| POST | `/api/auth/login` | Login |
| GET | `/api/auth/me` | Get the authenticated user |
| GET | `/api/documents` | List the user's documents and processing status |
| POST | `/api/documents` | Upload and extract a document; returns `202 Accepted` while chunking and embeddings run |
| DELETE | `/api/documents/:documentId` | Delete a document and all associated chunks |
| POST | `/api/study/chat` | Ask a grounded question with validated citations |
| POST | `/api/study/chat/stream` | Stream a grounded answer and validated citations |
| POST | `/api/study/quiz` | Generate a quiz |
| POST | `/api/study/quiz/attempt` | Save quiz answers and update weak topics |
| GET | `/api/study/weak-topics` | List weak-topic aggregates |
| GET | `/api/study/plans` | List saved revision plans |
| POST | `/api/study/plans` | Create a revision plan |
