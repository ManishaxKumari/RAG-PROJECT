# Atlas
https://rag-project-hh0n.onrender.com
Upload your documents, ask questions about them, and get answers that show the passage they came from.

Atlas is a retrieval-augmented generation (RAG) app built with FastAPI, LangGraph, Pinecone, PostgreSQL and Amazon S3. Answers come from Google Gemini or Amazon Bedrock.

[Features](#features) · [How it works](#how-it-works) · [Run it locally](#run-it-locally) · [Settings](#settings) · [Deploy](#deploy-to-render) · [API](#api) · [Limitations](#limitations)

## Features

- **Answers with sources.** Each answer links to the passages it used. If your documents don't cover a question, Atlas is told to say so instead of guessing.
- **Follow-up questions.** Recent messages are saved in PostgreSQL, so "how many of those can I carry over?" works.
- **Document library.** Add PDF, Word (`.docx`), TXT and Markdown files up to 10 MB. Deleting a document removes it from S3, Pinecone and the documents list.
- **Password sign-in.** One shared password protects every page and API route. Without a password, the app only answers requests from the computer it runs on.
- **Safety filter.** Pattern checks block common prompt-injection attempts and answers that look like they contain keys or passwords.
- **Approvals.** Questions that ask to delete, export or send something wait for a decision. The decision is recorded, but nothing is carried out.
- **Activity page.** Shows document status, answer feedback and blocked questions.
- **Optional tracing** with GlassFlow Rius, without recording questions or answers.

## How it works

```mermaid
flowchart LR
    B[Browser] -->|asks for an upload link| A[FastAPI]
    B -->|uploads the file| S3[(Amazon S3)]
    A -->|reads the file| S3
    A -->|embeds each passage| M[Gemini or Bedrock]
    A -->|stores the vectors| P[(Pinecone)]
    A -->|document list, chats, approvals| D[(PostgreSQL)]
```

When you ask a question, a LangGraph workflow runs these steps:

```mermaid
flowchart LR
    Q[Question] --> G[Safety check]
    G --> R[Find passages in Pinecone]
    R -->|found| W[Write the answer]
    R -->|nothing found| N[Say there is no evidence]
    W --> C[Check the answer] --> O[Answer with sources]
```

| Part | Technology |
| --- | --- |
| Backend | Python 3.12, FastAPI, Uvicorn |
| Workflow | LangGraph |
| Interface | HTML, CSS and JavaScript, with no build step |
| Answers and embeddings | Gemini, or Amazon Bedrock (Nova Lite and Titan Embeddings V2) |
| Vector search | Pinecone, 1,024 dimensions, cosine |
| Files | Amazon S3 |
| Database | PostgreSQL |

## Run it locally

You need Python 3.12, a PostgreSQL database, a private S3 bucket, a [Pinecone](https://www.pinecone.io/) API key and a [Gemini](https://aistudio.google.com/) API key (or Bedrock access). [Neon](https://neon.com/) has a free PostgreSQL plan.

### 1. Install

```bash
git clone https://github.com/ManishaxKumari/RAG-PROJECT.git
cd RAG-PROJECT
python -m venv .venv
```

Activate the environment with `.venv\Scripts\Activate.ps1` on Windows, or `source .venv/bin/activate` on macOS and Linux. Then install the packages:

```bash
python -m pip install -r requirements.txt
```

### 2. Add your settings

Create a file called `.env` in the project folder:

```dotenv
# Leave empty on your own computer. Required online, at least 12 characters.
APP_PASSWORD=

DATABASE_URL=postgresql://USER:PASSWORD@HOST/DATABASE?sslmode=require

AWS_ACCESS_KEY_ID=
AWS_SECRET_ACCESS_KEY=
AWS_REGION=ap-south-1
S3_BUCKET=your-bucket-name

PINECONE_API_KEY=
PINECONE_INDEX_NAME=atlas-rag-index

AI_PROVIDER=gemini
GEMINI_API_KEY=
```

`.env` holds your secrets. It is listed in `.gitignore`, so never force-add it to Git.

### 3. Set up S3

Keep the bucket private. Give the app's IAM user this policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::your-bucket-name/*"
    }
  ]
}
```

The browser uploads straight to S3, so the bucket also needs a CORS rule:

```json
[
  {
    "AllowedOrigins": ["http://localhost:8000", "http://127.0.0.1:8000"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": []
  }
]
```

### 4. Create the tables and start

```bash
python scripts/init_db.py
python -m uvicorn app.main:app --port 8000
```

Open <http://localhost:8000>, add a document and ask about it. The Pinecone index is created the first time it's needed.

## Settings

| Variable | Default | What it does |
| --- | --- | --- |
| `APP_PASSWORD` | empty | Sign-in password, at least 12 characters. Changing it signs everyone out. |
| `DATABASE_URL` | none | PostgreSQL connection string |
| `AWS_REGION` | `us-east-1` | Region of the S3 bucket, and of Bedrock if you use it |
| `S3_BUCKET` | none | Bucket for uploaded files |
| `PINECONE_API_KEY` | none | Pinecone key |
| `PINECONE_INDEX_NAME` | `atlas-enterprise-ai-index` | Index to use or create |
| `PINECONE_CLOUD`, `PINECONE_REGION` | `aws`, `us-east-1` | Where a new index is created |
| `AI_PROVIDER` | `bedrock` | `gemini` or `bedrock` |
| `GEMINI_API_KEY` | none | Gemini key |
| `GEMINI_CHAT_MODEL` | `gemini-3.5-flash-lite` | Writes the answers |
| `GEMINI_EMBED_MODEL` | `gemini-embedding-2` | Creates the embeddings |
| `BEDROCK_CHAT_MODEL` | `amazon.nova-lite-v1:0` | Writes the answers |
| `BEDROCK_EMBED_MODEL` | `amazon.titan-embed-text-v2:0` | Creates the embeddings |
| `EMBED_DIM` | `1024` | Embedding size. Must match the Pinecone index. |
| `HITL_ENABLED` | `true` | Turns the approvals queue on or off |
| `MEMORY_TURNS` | `6` | Earlier questions and answers used for follow-ups |
| `MIN_RELEVANCE` | `0.25` | Lowest similarity score a passage needs |
| `RIUS_API_KEY` | empty | Turns on tracing |

To use Bedrock, set `AI_PROVIDER=bedrock` and also allow `bedrock:InvokeModel` for both models. Gemini and Bedrock vectors are stored separately, so upload your documents again after switching.

## Deploy to Render

The included `Dockerfile` runs the whole app.

1. Create the database tables with `python scripts/init_db.py`, using the online database's `DATABASE_URL`.
2. In [Render](https://render.com/), create a **Web Service** from this repository and choose **Docker**.
3. Add the variables from your `.env`, set `APP_PASSWORD`, and add `PORT` with the value `8000`.
4. Set the health check path to `/health/live` and deploy.
5. Add your Render address to `AllowedOrigins` in the S3 CORS rule, with no `/` at the end.

If the page says "Atlas is locked", `APP_PASSWORD` is missing or too short.

To run the same container yourself, set `APP_PASSWORD` in `.env` first, then:

```bash
docker build -t atlas .
docker run --rm --env-file .env -p 8000:8000 atlas
```

Anywhere other than your own computer, put the app behind HTTPS so the password is never sent in plain text.

## API

Interactive docs are at `/api/docs`. When a password is set, every route except `/health/live` and the sign-in page needs a signed-in session.

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/documents/uploads` | Get an upload link |
| `POST` | `/api/documents/complete` | Read and index an uploaded file |
| `GET` | `/api/documents` | List documents |
| `DELETE` | `/api/documents/{document_id}` | Delete a document |
| `POST` | `/api/chat` | Ask a question |
| `GET` | `/api/conversations/{conversation_id}/messages` | Read a conversation |
| `POST` | `/api/feedback` | Rate an answer |
| `GET` | `/api/approvals` | List approval requests |
| `POST` | `/api/approvals/{approval_id}/decision` | Approve or reject a request |
| `GET` | `/api/admin/metrics` | Document and feedback counts |
| `GET` | `/api/admin/guardrails` | Safety filter counts |
| `GET` | `/health/live` | Is the app running? |
| `GET` | `/health/ready` | Is the database reachable? |

## Project layout

```text
app/
  main.py            Routes
  auth.py            Password sign-in
  graph.py           Question-answering workflow
  aws.py             S3, Bedrock and choice of AI provider
  gemini.py          Gemini client
  vector.py          Pinecone search and storage
  guardrails.py      Safety filter
  memory.py          Conversation history
  config.py          Settings
  templates/, static/  Web interface
worker/ingest.py     Reads, splits and indexes documents
infra/schema.sql     Database tables
scripts/init_db.py   Creates the tables
docs/                Earlier setup notes and architecture diagram
```

## Troubleshooting

| Problem | What to check |
| --- | --- |
| Upload doesn't go through | The CORS rule must match the address in your browser exactly |
| File couldn't be read | Scanned PDFs have no text to read. Text files must be UTF-8. |
| "AWS doesn't allow Atlas to delete files yet" | Add `s3:DeleteObject` to the IAM policy |
| `No module named app` | Run commands from the project folder |
| Database unavailable | Check `DATABASE_URL`, and that `scripts/init_db.py` has been run |
| Pinecone dimension error | `EMBED_DIM` must match the index, or use a new index name |

## Limitations

- Everyone shares one password and one workspace. There are no separate accounts or roles, so anyone who signs in can see and delete every document.
- Documents are read during the upload request, so large files take a while.
- Deleting a document doesn't remove earlier chat messages that quoted it.
- The safety filter uses fixed patterns and won't catch everything.
- There are no automated tests yet.
- Google may use content sent on Gemini's free tier to improve its products, so don't upload private documents while using it.
