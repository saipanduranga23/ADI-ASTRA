# ADI-ASTRA

ADI-ASTRA is a local-first, open-source AI assistant. This repository currently
contains a working React + TypeScript chat client, a FastAPI service with
SQLite-backed conversation history, an Ollama integration for model discovery
and streamed chat, and real local time/date/calculation tools. The browser client
also offers opt-in speech recognition, speech playback, and camera snapshots
when the browser supports those APIs.

## Requirements

- Python 3.10 or newer
- Node.js 20.19+ or 22.12+
- Ollama installed and running for AI-generated chat (optional for the built-in
  clock, calendar, calculator, and application UI)
- A local Ollama model, for example `ollama pull llama3.2`

Ollama models and their licenses are managed by Ollama and their respective
publishers; download and review model terms separately. ADI-ASTRA does not
download model weights or send prompts to a paid cloud API.

## Run locally

In one terminal, install and start the backend:

```powershell
Copy-Item .env.example .env
cd backend
py -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000 --env-file ..\.env
```

In another terminal, install and start the frontend:

```powershell
cd frontend
npm install
npm run dev
```

Open the Vite URL (normally `http://localhost:5173`). The development server
proxies `/api` requests to `http://127.0.0.1:8000`. Set `OLLAMA_BASE_URL` to
override the Ollama server address. `ADI_ASTRA_DATABASE` is resolved relative
to the backend's working directory; by default data is kept in `backend/data/`.

Without Ollama, chat reports that the model service is unavailable; built-in
date/time and arithmetic queries still work. No AI answer is simulated.

## Working features

- Create, select, rename, and delete conversations; history and messages persist
  in SQLite.
- Stream genuine Ollama responses; discover installed models and select one.
- Read each installed model's capabilities when the Ollama server reports them.
- Send a single image with a prompt to a vision-capable Ollama model. Uploaded
  image bytes are sent to Ollama but are not retained in the conversation DB.
- Run actual local date, time, and safe arithmetic tools without a model.
- Use browser speech recognition and speech synthesis where supported, and
  explicitly start/stop the camera to take and analyze a snapshot.
- Installable web-app manifest and responsive offline app shell.

Microphone, speech recognition, and camera availability depend on the browser
and a secure context (localhost is accepted by modern browsers). Browser speech
recognition may process audio using a browser-vendor service; review the
browser's privacy behavior before using voice input. Camera access is only
requested after choosing **Start camera**. Speech is spoken only after choosing
**Read replies aloud**.

## Tests

```powershell
cd backend
python -m pip install -r requirements.txt
python -m pytest
```

```powershell
cd frontend
npm install
npm test
npm run build
```

## Current scope and limitations

This is a functional first vertical slice, not the complete 1,344-line
multimodal roadmap. Speech recognition/playback use browser-provided APIs, not
an offline transcription/TTS engine. Camera support is a user-triggered
snapshot, not continuous ASTRA LIVE analysis. There is no screen capture,
document ingestion, persistent memory, web research, sandboxed code execution,
task scheduler, native desktop package, or mobile-native application yet.
Those features are intentionally not shown as operational in the UI.
