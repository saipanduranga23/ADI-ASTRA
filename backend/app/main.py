import base64
import binascii
import json
import os
from asyncio import gather
from contextlib import asynccontextmanager
from typing import AsyncIterator

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, field_validator

from app import database
from app.tools import answer_builtin_tool

OLLAMA_BASE_URL = os.environ.get("OLLAMA_BASE_URL", "http://localhost:11434").rstrip("/")


@asynccontextmanager
async def lifespan(_: FastAPI):
    database.initialize_database()
    yield


app = FastAPI(title="ADI-ASTRA API", version="0.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
    allow_headers=["Content-Type"],
)


class ConversationCreate(BaseModel):
    title: str = Field(default="New conversation", min_length=1, max_length=120)


class ConversationRename(BaseModel):
    title: str = Field(min_length=1, max_length=120)


class ChatRequest(BaseModel):
    content: str = Field(min_length=1, max_length=20_000)
    model: str = Field(min_length=1, max_length=200)
    image: str | None = Field(default=None, max_length=12_000_000)

    @field_validator("image")
    @classmethod
    def validate_image(cls, value: str | None) -> str | None:
        if value is None:
            return None
        try:
            decoded = base64.b64decode(value, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValueError("Image must be valid base64 data.") from exc
        if len(decoded) > 8 * 1024 * 1024:
            raise ValueError("Images must be smaller than 8 MB.")
        supported = (
            decoded.startswith(b"\x89PNG\r\n\x1a\n")
            or decoded.startswith(b"\xff\xd8\xff")
            or decoded.startswith((b"GIF87a", b"GIF89a"))
            or (len(decoded) >= 12 and decoded[:4] == b"RIFF" and decoded[8:12] == b"WEBP")
        )
        if not supported:
            raise ValueError("Image must be a JPEG, PNG, GIF, or WebP.")
        return value


def _conversation_dict(row):
    return {"id": row["id"], "title": row["title"], "created_at": row["created_at"], "updated_at": row["updated_at"]}


@app.get("/api/health")
async def health():
    try:
        async with httpx.AsyncClient(timeout=1.5) as client:
            response = await client.get(f"{OLLAMA_BASE_URL}/api/tags")
        response.raise_for_status()
        ollama_connected = True
    except (httpx.HTTPError, ValueError):
        ollama_connected = False
    return {"status": "ok", "ollama_connected": ollama_connected}


@app.get("/api/models")
async def models():
    try:
        async with httpx.AsyncClient(timeout=3) as client:
            response = await client.get(f"{OLLAMA_BASE_URL}/api/tags")
            response.raise_for_status()
            raw_models = response.json().get("models", [])

            async def capabilities_for(model: dict) -> list[str]:
                name = model.get("name", model.get("model", ""))
                try:
                    result = await client.post(f"{OLLAMA_BASE_URL}/api/show", json={"model": name})
                    result.raise_for_status()
                    capabilities = result.json().get("capabilities", [])
                    return [value for value in capabilities if isinstance(value, str)]
                except (httpx.HTTPError, ValueError):
                    return []

            detected_capabilities = await gather(*(capabilities_for(item) for item in raw_models))
    except (httpx.HTTPError, ValueError) as exc:
        return {"connected": False, "models": [], "error": f"Cannot reach Ollama at {OLLAMA_BASE_URL}: {exc}"}
    return {
        "connected": True,
        "models": [
            {
                "name": item.get("name", item.get("model", "unknown")),
                "size": item.get("size", 0),
                "modified_at": item.get("modified_at"),
                "details": item.get("details", {}),
                "capabilities": detected_capabilities[index],
            }
            for index, item in enumerate(raw_models)
        ],
    }


@app.get("/api/conversations")
def list_conversations():
    with database.connect() as connection:
        rows = connection.execute("SELECT * FROM conversations ORDER BY updated_at DESC, id DESC").fetchall()
    return [_conversation_dict(row) for row in rows]


@app.post("/api/conversations", status_code=201)
def create_conversation(payload: ConversationCreate):
    with database.connect() as connection:
        cursor = connection.execute("INSERT INTO conversations(title) VALUES (?)", (payload.title.strip(),))
        row = connection.execute("SELECT * FROM conversations WHERE id = ?", (cursor.lastrowid,)).fetchone()
    return _conversation_dict(row)


@app.get("/api/conversations/{conversation_id}/messages")
def list_messages(conversation_id: int):
    with database.connect() as connection:
        exists = connection.execute("SELECT 1 FROM conversations WHERE id = ?", (conversation_id,)).fetchone()
        if not exists:
            raise HTTPException(status_code=404, detail="Conversation not found.")
        rows = connection.execute(
            "SELECT id, role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY id",
            (conversation_id,),
        ).fetchall()
    return [dict(row) for row in rows]


@app.patch("/api/conversations/{conversation_id}")
def rename_conversation(conversation_id: int, payload: ConversationRename):
    with database.connect() as connection:
        cursor = connection.execute(
            "UPDATE conversations SET title = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
            (payload.title.strip(), conversation_id),
        )
        if not cursor.rowcount:
            raise HTTPException(status_code=404, detail="Conversation not found.")
        row = connection.execute("SELECT * FROM conversations WHERE id = ?", (conversation_id,)).fetchone()
    return _conversation_dict(row)


@app.delete("/api/conversations/{conversation_id}", status_code=204)
def delete_conversation(conversation_id: int):
    with database.connect() as connection:
        cursor = connection.execute("DELETE FROM conversations WHERE id = ?", (conversation_id,))
        if not cursor.rowcount:
            raise HTTPException(status_code=404, detail="Conversation not found.")


async def _ollama_stream(messages: list[dict], model: str) -> AsyncIterator[str]:
    payload = {"model": model, "messages": messages, "stream": True}
    async with httpx.AsyncClient(timeout=None) as client:
        async with client.stream("POST", f"{OLLAMA_BASE_URL}/api/chat", json=payload) as response:
            if response.is_error:
                detail = (await response.aread()).decode("utf-8", errors="replace")[:1000]
                raise RuntimeError(f"Ollama returned {response.status_code}: {detail}")
            async for line in response.aiter_lines():
                if not line:
                    continue
                item = json.loads(line)
                content = item.get("message", {}).get("content", "")
                if content:
                    yield content
                if item.get("error"):
                    raise RuntimeError(item["error"])


def _event(kind: str, **data) -> str:
    return f"data: {json.dumps({'type': kind, **data}, ensure_ascii=False)}\n\n"


@app.post("/api/conversations/{conversation_id}/messages")
async def send_message(conversation_id: int, payload: ChatRequest):
    content = payload.content.strip()
    if not content:
        raise HTTPException(status_code=422, detail="Message cannot be blank.")
    with database.connect() as connection:
        conversation = connection.execute(
            "SELECT id, title FROM conversations WHERE id = ?", (conversation_id,)
        ).fetchone()
        if not conversation:
            raise HTTPException(status_code=404, detail="Conversation not found.")
        connection.execute(
            "INSERT INTO messages(conversation_id, role, content) VALUES (?, 'user', ?)",
            (conversation_id, content),
        )
        if conversation["title"] == "New conversation":
            connection.execute(
                "UPDATE conversations SET title = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
                (content[:48] + ("…" if len(content) > 48 else ""), conversation_id),
            )
        else:
            connection.execute(
                "UPDATE conversations SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
                (conversation_id,),
            )
        history = connection.execute(
            "SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 20",
            (conversation_id,),
        ).fetchall()
    messages = [{"role": row["role"], "content": row["content"]} for row in reversed(history)]
    if payload.image:
        messages[-1]["images"] = [payload.image]
    tool_answer = answer_builtin_tool(content)

    async def events():
        response_content = ""
        try:
            chunks = _single_chunk(tool_answer) if tool_answer is not None else _ollama_stream(messages, payload.model)
            async for chunk in chunks:
                response_content += chunk
                yield _event("token", content=chunk)
            if response_content:
                with database.connect() as connection:
                    connection.execute(
                        "INSERT INTO messages(conversation_id, role, content) VALUES (?, 'assistant', ?)",
                        (conversation_id, response_content),
                    )
                    connection.execute(
                        "UPDATE conversations SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
                        (conversation_id,),
                    )
            yield _event("done")
        except (httpx.HTTPError, RuntimeError, ValueError, json.JSONDecodeError) as exc:
            yield _event("error", message=f"AI response failed: {exc}")

    return StreamingResponse(events(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


async def _single_chunk(value: str) -> AsyncIterator[str]:
    yield value
