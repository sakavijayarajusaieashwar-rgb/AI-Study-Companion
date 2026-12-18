# Study Companion

**Upload your notes, ask questions, practice with quizzes, and get a revision plan built around what you got wrong.**

Study Companion is a full-stack, AI-powered study workspace. Every answer cites the document and page it came from, and when your notes don't cover a question, it says so instead of guessing.

**Live demo:** `<add your Vercel URL>` &nbsp;|&nbsp; **Backend health:** `<add your Render URL>/api/health`

> The backend runs on a free tier that sleeps when idle. The first request can take up to a minute to wake it.

<!-- Add 3-4 screenshots here: library, chat with citations, quiz, weak topics.
![Chat with citations](docs/chat.png) -->

---

## Features

| Area | What it does |
|---|---|
| **Ask your notes** | Streaming answers grounded in your documents, with clickable page citations. Questions the notes don't cover get a clear "not covered" reply. |
| **Practice quizzes** | Multiple-choice quizzes generated from your materials, with instant explanations. |
| **Weak-topic tracking** | Quiz attempts are saved, and topics you miss are ranked by accuracy. |
| **Revision plans** | Day-by-day schedules that prioritize your weak topics. |
| **Document library** | Upload PDF, TXT and Markdown files up to 10 MB. Select up to five per study tool. |
| **Private by design** | Every query is scoped to the signed-in user. Documents, chunks and plans are never shared between accounts. |

## How it works

```mermaid
flowchart LR
  A[Upload PDF] --> B[Validate and extract text per page]
  B --> C[Chunk with overlap]
  C --> D[Gemini embeddings]
  D --> E[(MongoDB Atlas)]
  Q[Question] --> F[Embed query]
  F --> G[Atlas Vector Search<br/>scoped to user and document]
  E --> G
  G --> H[Top 5 chunks labelled S1-S5]
  H --> I[Gemini streams answer]
  I --> J[Server maps labels to real chunks<br/>and validates citations]
  J --> K[Answer with page citations]
```

1. **Ingestion:** uploads return `202 Accepted` immediately. Text is extracted page by page, split into overlapping chunks, embedded in bounded concurrent batches with rate-limit retries, and bulk-stored.
2. **Ready only when searchable:** on Atlas, a document becomes `ready` only after Vector Search can find all of its chunks.
3. **Retrieval:** up to five relevant chunks are retrieved with Atlas Vector Search, using user- and document-scoped local ranking when Atlas returns no matches.
4. **Grounded answers:** the model cites chunks by label (S1-S5). The server maps those labels to real document and page metadata, and rejects unknown labels or uncited answers instead of showing them.
5. **Failure handling:** rejected, uncited or overloaded answers show a retry action, and partly streamed answers that fail validation are removed.

## Tech stack

- **Frontend:** React, TypeScript, Vite
- **Backend:** Node.js, Express, TypeScript
- **Database:** MongoDB Atlas, with GridFS for original files and Atlas Vector Search for retrieval
- **AI:** Google Gemini (generation and embeddings)
- **Security:** Helmet, exact-origin CORS, request body and upload limits, rate limiting, token-based authentication
- **Testing:** Node's built-in test runner with `tsx`
- **Hosting:** Vercel (frontend), Render (backend), MongoDB Atlas (database)

## Getting started

### Requirements

- Node.js 22.12 or newer
- A MongoDB Atlas account (a free cluster works)
- A Google Gemini API key

### 1. Backend

```bash
cd backend
npm install
cp .env.example .env
```

Fill in `backend/.env`:

```dotenv
PORT=4000
MONGODB_URI=mongodb+srv://<user>:<encoded-password>@<cluster-host>/ai-study-companion?retryWrites=true&w=majority
JWT_SECRET=<random-secret-at-least-32-characters>
GEMINI_API_KEY=<your-google-ai-studio-key>
GEMINI_EMBEDDING_MODEL=gemini-embedding-001
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_FALLBACK_MODEL=gemini-3.8-flash
FRONTEND_ORIGIN=http://localhost:5173
```

URL-encode special characters in the database password, allow your IP in Atlas Network Access, and never commit `.env`.

```bash
npm run dev
```

The health check is at `http://localhost:4000/api/health`.

### 2. Frontend

```bash
cd frontend/ai-study-companion
npm install
npm run dev
```

Open the printed URL (normally `http://localhost:5173`). The app calls `http://localhost:4000/api` by default. Set `VITE_API_URL` to use another backend.

## Testing

```bash
# Backend
cd backend
npm run build
npm test

# Frontend
cd frontend/ai-study-companion
npm run lint
npm run build
```

The tests cover authentication, upload validation (size and file signature), chunking and page preservation, document ownership, user and document isolation, CORS, citation validation and the "not covered" path.

An optional integration test exercises document-deletion transactions. It needs a disposable replica-set database whose name contains `test`, and must never point at production:

```bash
cd backend
MONGODB_TEST_URI='mongodb://127.0.0.1:27017/ai_study_companion_test' npm test
```

## Deployment

### Backend environment variables

Set these on the backend service. Never put backend secrets in Vercel.

| Variable | Required | Purpose |
|---|:---:|---|
| `MONGODB_URI` | Yes | MongoDB Atlas connection string |
| `JWT_SECRET` | Yes | Random signing key (32+ characters) |
| `FRONTEND_ORIGIN` | Yes | Exact deployed frontend origin, no trailing slash (for example `https://your-app.vercel.app`) |
| `GEMINI_API_KEY` | For AI features | Google AI Studio key |
| `PORT` | No | Defaults to `4000` (Render sets its own) |
| `GEMINI_EMBEDDING_MODEL` | No | Defaults to `gemini-embedding-001` |
| `GEMINI_MODEL` | No | Defaults to `gemini-3.5-flash-lite` |
| `GEMINI_FALLBACK_MODEL` | No | Used for quizzes and plans after a primary-model 503 |
| `GEMINI_TIMEOUT_MS` | No | 1,000 to 180,000 ms, defaults to `60000` |

### Steps

1. **MongoDB Atlas:** create a least-privilege database user and allow the backend's network access.
2. **Render (backend):** create a Node web service rooted at `backend/`. Build with `npm ci && npm run build`, start with `npm start`, and add the variables above. The health check is `/api/health`, which returns 503 until MongoDB is connected.
3. **Vercel (frontend):** set the root to `frontend/ai-study-companion/`, build with `npm run build`, publish `dist/`, and set `VITE_API_URL` to your Render API URL ending in `/api`.
4. **Close the loop:** set the backend's `FRONTEND_ORIGIN` to the real Vercel domain and redeploy the backend.

### Vector Search index

The backend creates the `document_chunks_vector` index on startup. To create it manually, use the **Vector Search** index type on the `documentchunks` collection:

```json
{
  "fields": [
    { "type": "vector", "path": "embedding", "numDimensions": 768, "similarity": "cosine" },
    { "type": "filter", "path": "userId" },
    { "type": "filter", "path": "documentId" }
  ]
}
```

### Production notes

- Rate limits are in-memory (20 auth attempts, 20 uploads and 30 study requests per 15 minutes per process). Use a shared store before running more than one API instance.
- Free-tier hosts sleep when idle, so the first request after inactivity can be slow. The UI offers retry actions.
- Atlas free clusters share their storage allowance between GridFS files and indexes.

## API overview

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/health` | Health check, including MongoDB readiness |
| POST | `/api/auth/signup` | Create an account |
| POST | `/api/auth/login` | Log in |
| GET | `/api/auth/me` | Get the authenticated user |
| GET | `/api/documents` | List documents and processing status |
| POST | `/api/documents` | Upload a document (`202 Accepted` while it is processed) |
| DELETE | `/api/documents/:documentId` | Delete a document, its chunks and its files |
| POST | `/api/study/chat` | Ask a grounded question with validated citations |
| POST | `/api/study/chat/stream` | Stream a grounded answer |
| POST | `/api/study/quiz` | Generate a quiz |
| POST | `/api/study/quiz/attempt` | Save answers and update weak topics |
| GET | `/api/study/weak-topics` | List weak-topic aggregates |
| GET | `/api/study/plans` | List saved revision plans |
| POST | `/api/study/plans` | Create a revision plan |

## Limitations

- Scanned or image-only PDFs are rejected, because OCR isn't supported.
- Extracted text is capped at 500,000 characters per document.
- Selected document text is sent to Google Gemini for AI features. Google may use free-tier prompts to improve its products, so avoid uploading sensitive material. See [Gemini API terms and pricing](https://ai.google.dev/gemini-api/docs/pricing).
- Quotas and model availability depend on Google's current terms, your account and your region.

## Roadmap

- OCR for scanned PDFs
- Evaluation set for answer and citation accuracy
- Shared rate-limit store for multi-instance deployments
- Refresh-token rotation and HTTP-only cookie sessions

## Author

Built by **Sai Eashwar**. Feedback and suggestions are welcome through GitHub issues.
