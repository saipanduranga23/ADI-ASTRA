import pytest
from fastapi.testclient import TestClient

from app import database
from app import main
from app.main import app
from app.tools import answer_builtin_tool, calculate


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DATABASE_PATH", tmp_path / "test.sqlite3")
    database.initialize_database()
    with TestClient(app) as test_client:
        yield test_client


def test_calculator_only_evaluates_safe_arithmetic():
    assert calculate("(2 + 3) * 4") == 20
    with pytest.raises(ValueError):
        calculate("__import__('os').getcwd()")
    with pytest.raises(ValueError):
        calculate("2 ** 1000")


def test_builtin_tools_return_actual_clock_and_calculation():
    assert answer_builtin_tool("What time is it?").startswith("The current local time is ")
    assert answer_builtin_tool("What's the date today?").startswith("Today is ")
    assert answer_builtin_tool("calculate 8 / 2") == "8 / 2 = 4"


def test_conversation_crud_and_message_persistence(client):
    conversation = client.post("/api/conversations", json={"title": "New conversation"}).json()
    conversation_id = conversation["id"]
    response = client.post(
        f"/api/conversations/{conversation_id}/messages",
        json={"content": "calculate 9 * 9", "model": "unused-with-builtin-tool"},
    )
    assert response.status_code == 200
    assert "9 * 9 = 81" in response.text
    messages = client.get(f"/api/conversations/{conversation_id}/messages").json()
    assert [message["role"] for message in messages] == ["user", "assistant"]
    assert messages[-1]["content"] == "9 * 9 = 81"
    assert client.patch(f"/api/conversations/{conversation_id}", json={"title": "Math"}).json()["title"] == "Math"
    assert client.delete(f"/api/conversations/{conversation_id}").status_code == 204
    assert client.get(f"/api/conversations/{conversation_id}/messages").status_code == 404


def test_missing_ollama_reports_error_without_inventing_answer(client, monkeypatch):
    async def fail_stream(*_args, **_kwargs):
        raise RuntimeError("Ollama is offline")
        yield ""  # Makes this an async generator.

    monkeypatch.setattr("app.main._ollama_stream", fail_stream)
    conversation = client.post("/api/conversations", json={}).json()
    response = client.post(
        f"/api/conversations/{conversation['id']}/messages",
        json={"content": "Explain a black hole.", "model": "missing-model"},
    )
    assert '"type": "error"' in response.text
    assert "Ollama is offline" in response.text
    messages = client.get(f"/api/conversations/{conversation['id']}/messages").json()
    assert [message["role"] for message in messages] == ["user"]


def test_chat_rejects_invalid_image_data(client):
    conversation = client.post("/api/conversations", json={}).json()
    response = client.post(
        f"/api/conversations/{conversation['id']}/messages",
        json={"content": "What is this?", "model": "vision-model", "image": "not base64!"},
    )
    assert response.status_code == 422
    assert "valid base64" in response.text


def test_model_discovery_includes_capabilities(client, monkeypatch):
    class Response:
        def __init__(self, body):
            self.body = body

        def raise_for_status(self):
            return None

        def json(self):
            return self.body

    class OllamaClient:
        def __init__(self, timeout):
            assert timeout == 3

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return None

        async def get(self, _url):
            return Response({"models": [{"name": "vision:latest", "size": 512, "details": {}}]})

        async def post(self, _url, json):
            assert json == {"model": "vision:latest"}
            return Response({"capabilities": ["completion", "vision"]})

    monkeypatch.setattr(main.httpx, "AsyncClient", OllamaClient)
    result = client.get("/api/models").json()
    assert result["connected"] is True
    assert result["models"][0]["capabilities"] == ["completion", "vision"]


def test_image_is_forwarded_to_model_but_not_persisted(client, monkeypatch):
    captured = {}

    async def fake_stream(messages, model):
        captured["messages"] = messages
        captured["model"] = model
        yield "Image analyzed."

    monkeypatch.setattr(main, "_ollama_stream", fake_stream)
    conversation = client.post("/api/conversations", json={}).json()
    response = client.post(
        f"/api/conversations/{conversation['id']}/messages",
        json={"content": "Describe it", "model": "vision:latest", "image": "iVBORw0KGgo="},
    )
    assert "Image analyzed." in response.text
    assert captured["model"] == "vision:latest"
    assert captured["messages"][-1]["images"] == ["iVBORw0KGgo="]
    messages = client.get(f"/api/conversations/{conversation['id']}/messages").json()
    assert all("iVBORw0KGgo=" not in message["content"] for message in messages)
