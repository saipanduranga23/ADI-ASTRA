import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Camera,
  Check,
  ChevronDown,
  CircleStop,
  Clock3,
  Cpu,
  ImagePlus,
  LoaderCircle,
  Menu,
  Mic,
  MicOff,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import { readServerEvents } from "./stream";

type Conversation = {
  id: number;
  title: string;
  created_at: string;
  updated_at: string;
};
type Message = {
  id?: number;
  role: "user" | "assistant";
  content: string;
  created_at?: string;
  imageName?: string;
};
type Model = {
  name: string;
  size: number;
  details: Record<string, string>;
  capabilities: string[];
};
type ModelResponse = { connected: boolean; models: Model[]; error?: string };
type RecognitionResult = { transcript: string };
type RecognitionEvent = {
  resultIndex: number;
  results: ArrayLike<ArrayLike<RecognitionResult>>;
};
type Recognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
};
type BrowserWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

const api = async <T,>(url: string, options?: RequestInit): Promise<T> => {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...options?.headers },
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(detail.detail || `Request failed (${response.status})`);
  }
  return response.status === 204 ? (undefined as T) : response.json();
};

function formatSize(bytes: number) {
  if (!bytes) return "Size unavailable";
  return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
}

export default function App() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [models, setModels] = useState<ModelResponse>({
    connected: false,
    models: [],
  });
  const [selectedModel, setSelectedModel] = useState("");
  const [page, setPage] = useState<"chat" | "live" | "models">("chat");
  const [draft, setDraft] = useState("");
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [speaking, setSpeaking] = useState(false);
  const [listening, setListening] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [videoAvailable, setVideoAvailable] = useState(false);
  const [image, setImage] = useState<{ base64: string; name: string } | null>(
    null,
  );
  const [readAloud, setReadAloud] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [health, setHealth] = useState<{ ollama_connected: boolean } | null>(
    null,
  );
  const listEnd = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recognitionRef = useRef<Recognition | null>(null);
  const readerRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(
    null,
  );

  const refreshConversations = useCallback(async () => {
    try {
      const items = await api<Conversation[]>("/api/conversations");
      setConversations(items);
      setSelectedId((current) =>
        current && items.some((item) => item.id === current)
          ? current
          : (items[0]?.id ?? null),
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not load conversations.",
      );
    }
  }, []);

  const refreshModels = useCallback(async () => {
    try {
      const [result, status] = await Promise.all([
        api<ModelResponse>("/api/models"),
        api<{ ollama_connected: boolean }>("/api/health"),
      ]);
      setModels(result);
      setHealth(status);
      setSelectedModel((current) => current || result.models[0]?.name || "");
    } catch {
      setModels({
        connected: false,
        models: [],
        error: "The ADI-ASTRA backend is unavailable.",
      });
      setHealth({ ollama_connected: false });
    }
  }, []);

  useEffect(() => {
    void refreshConversations();
    void refreshModels();
  }, [refreshConversations, refreshModels]);

  useEffect(() => {
    if (!selectedId) {
      setMessages([]);
      return;
    }
    let active = true;
    api<Message[]>(`/api/conversations/${selectedId}/messages`)
      .then((items) => {
        if (active) setMessages(items);
      })
      .catch((cause) => {
        if (active) setError(cause.message);
      });
    return () => {
      active = false;
    };
  }, [selectedId]);

  useEffect(() => {
    listEnd.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busy]);

  useEffect(
    () => () => {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      recognitionRef.current?.stop();
      window.speechSynthesis?.cancel();
    },
    [],
  );

  async function newConversation() {
    try {
      const item = await api<Conversation>("/api/conversations", {
        method: "POST",
        body: JSON.stringify({}),
      });
      setConversations((existing) => [item, ...existing]);
      setSelectedId(item.id);
      setPage("chat");
      setMessages([]);
      setSidebarOpen(false);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not create conversation.",
      );
    }
  }

  async function renameConversation(item: Conversation) {
    const title = window.prompt("Conversation name", item.title)?.trim();
    if (!title || title === item.title) return;
    try {
      const updated = await api<Conversation>(`/api/conversations/${item.id}`, {
        method: "PATCH",
        body: JSON.stringify({ title }),
      });
      setConversations((items) =>
        items.map((entry) => (entry.id === item.id ? updated : entry)),
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not rename conversation.",
      );
    }
  }

  async function deleteConversation(item: Conversation) {
    if (
      !window.confirm(
        `Delete "${item.title}" and its messages? This cannot be undone.`,
      )
    )
      return;
    try {
      await api(`/api/conversations/${item.id}`, { method: "DELETE" });
      const remaining = conversations.filter((entry) => entry.id !== item.id);
      setConversations(remaining);
      if (selectedId === item.id) {
        setSelectedId(remaining[0]?.id ?? null);
        setMessages([]);
      }
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not delete conversation.",
      );
    }
  }

  async function sendMessage(text = draft) {
    const content = text.trim();
    if (!content || busy) return;
    let conversationId = selectedId;
    try {
      if (!conversationId) {
        const created = await api<Conversation>("/api/conversations", {
          method: "POST",
          body: JSON.stringify({}),
        });
        conversationId = created.id;
        setSelectedId(created.id);
        setConversations((items) => [created, ...items]);
      }
      const outgoingImage = image;
      setMessages((items) => [
        ...items,
        { role: "user", content, imageName: outgoingImage?.name },
        { role: "assistant", content: "" },
      ]);
      setDraft("");
      setImage(null);
      setBusy(true);
      setError("");
      const response = await fetch(
        `/api/conversations/${conversationId}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            content,
            model: selectedModel || "no-model-selected",
            image: outgoingImage?.base64,
          }),
        },
      );
      if (!response.ok || !response.body) {
        const detail = await response.json().catch(() => ({}));
        throw new Error(detail.detail || `Request failed (${response.status})`);
      }
      const reader = response.body.getReader();
      readerRef.current = reader;
      let assistantText = "";
      for await (const event of readServerEvents(reader)) {
        if (!event) continue;
        if (event.type === "token") {
          assistantText += event.content || "";
          setMessages((items) =>
            items.map((message, index) =>
              index === items.length - 1
                ? { ...message, content: assistantText }
                : message,
            ),
          );
        }
        if (event.type === "error")
          setError(event.message || "The response failed.");
      }
      if (!assistantText)
        setMessages((items) =>
          items.filter(
            (message, index) =>
              !(
                message.role === "assistant" &&
                !message.content &&
                index === items.length - 1
              ),
          ),
        );
      if (assistantText && readAloud && "speechSynthesis" in window) {
        const utterance = new SpeechSynthesisUtterance(assistantText);
        utterance.onstart = () => setSpeaking(true);
        utterance.onend = () => setSpeaking(false);
        window.speechSynthesis.speak(utterance);
      }
      await refreshConversations();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not send message.",
      );
      setMessages((items) =>
        items.filter(
          (message, index) =>
            !(
              message.role === "assistant" &&
              !message.content &&
              index === items.length - 1
            ),
        ),
      );
    } finally {
      readerRef.current = null;
      setBusy(false);
    }
  }

  async function chooseImage(file?: File) {
    if (!file) return;
    if (
      !["image/jpeg", "image/png", "image/gif", "image/webp"].includes(
        file.type,
      )
    ) {
      setError("Choose a JPEG, PNG, GIF, or WebP image.");
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setError("Images must be smaller than 8 MB.");
      return;
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error("Could not read that image."));
      reader.readAsDataURL(file);
    });
    setImage({ base64: dataUrl.split(",")[1], name: file.name });
    setPage("chat");
  }

  async function startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Camera access is not available in this browser.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: false,
      });
      streamRef.current = stream;
      setCameraOn(true);
      setVideoAvailable(true);
      if (videoRef.current) videoRef.current.srcObject = stream;
    } catch {
      setError("Camera permission was denied or the camera is unavailable.");
    }
  }

  function stopCamera() {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setCameraOn(false);
    setVideoAvailable(false);
  }

  async function captureFrame() {
    const video = videoRef.current;
    if (!video || !video.videoWidth) {
      setError(
        "Wait for the camera preview to start before taking a snapshot.",
      );
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
    setImage({ base64: dataUrl.split(",")[1], name: "camera-snapshot.jpg" });
    setDraft((value) => value || "Describe what you can see in this image.");
    setPage("chat");
    stopCamera();
  }

  function toggleListening() {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const RecognitionConstructor =
      (window as BrowserWindow).SpeechRecognition ||
      (window as BrowserWindow).webkitSpeechRecognition;
    if (!RecognitionConstructor) {
      setError(
        "Speech recognition is not supported by this browser. Try a Chromium-based browser.",
      );
      return;
    }
    const recognition = new RecognitionConstructor();
    recognition.lang = navigator.language || "en-US";
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.onresult = (event) => {
      const transcript = Array.from(event.results)
        .map((result) => result[0].transcript)
        .join("");
      setDraft(transcript);
    };
    recognition.onerror = () => {
      setListening(false);
      setError(
        "Speech recognition failed. Check microphone permission and try again.",
      );
    };
    recognition.onend = () => setListening(false);
    recognitionRef.current = recognition;
    setListening(true);
    recognition.start();
  }

  async function stopGeneration() {
    await readerRef.current?.cancel();
    readerRef.current = null;
    setBusy(false);
  }

  const shownConversations = conversations.filter((item) =>
    item.title.toLowerCase().includes(filter.toLowerCase()),
  );

  return (
    <div className="app-shell">
      <aside className={`sidebar ${sidebarOpen ? "sidebar-open" : ""}`}>
        <div className="brand-row">
          <div className="brand-mark">
            A<span>.</span>
          </div>
          <div>
            <strong>ADI-ASTRA</strong>
            <small>YOUR LOCAL INTELLIGENCE</small>
          </div>
          <button
            className="icon-button mobile-close"
            aria-label="Close menu"
            onClick={() => setSidebarOpen(false)}
          >
            <X size={17} />
          </button>
        </div>
        <button className="new-chat" onClick={() => void newConversation()}>
          <Plus size={16} /> New conversation <span>⌘ K</span>
        </button>
        <div className="nav-label">WORKSPACE</div>
        <nav className="primary-nav" aria-label="Main navigation">
          <button
            className={page === "chat" ? "active" : ""}
            onClick={() => setPage("chat")}
          >
            <MessageSquarePlus size={17} /> Chat
          </button>
          <button
            className={page === "live" ? "active" : ""}
            onClick={() => setPage("live")}
          >
            <Activity size={17} /> Astra Live{" "}
            <span className="live-pill">BETA</span>
          </button>
          <button
            className={page === "models" ? "active" : ""}
            onClick={() => {
              setPage("models");
              void refreshModels();
            }}
          >
            <Cpu size={17} /> Local models
          </button>
        </nav>
        <div className="history-heading">
          <span className="nav-label">RECENT</span>
          <button
            className="icon-button"
            aria-label="New conversation"
            onClick={() => void newConversation()}
          >
            <Plus size={15} />
          </button>
        </div>
        <label className="search-box">
          <Search size={14} />
          <input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Search conversations"
          />
        </label>
        <div className="conversation-list">
          {shownConversations.map((item) => (
            <div
              className={`conversation-item ${selectedId === item.id ? "selected" : ""}`}
              key={item.id}
            >
              <button
                className="conversation-title"
                onClick={() => {
                  setSelectedId(item.id);
                  setPage("chat");
                  setSidebarOpen(false);
                }}
              >
                <MessageSquarePlus size={15} />
                <span>{item.title}</span>
              </button>
              <div className="conversation-actions">
                <button
                  className="icon-button"
                  aria-label={`Rename ${item.title}`}
                  onClick={() => void renameConversation(item)}
                >
                  <Pencil size={13} />
                </button>
                <button
                  className="icon-button danger-hover"
                  aria-label={`Delete ${item.title}`}
                  onClick={() => void deleteConversation(item)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))}
          {shownConversations.length === 0 && (
            <p className="empty-hint">No conversations yet</p>
          )}
        </div>
        <div className="sidebar-bottom">
          <div
            className={`connection-status ${models.connected ? "connected" : ""}`}
          >
            <span className="status-dot" />
            <span>
              {models.connected ? "Ollama connected" : "Ollama unavailable"}
            </span>
            <button
              className="icon-button"
              aria-label="Refresh model status"
              onClick={() => void refreshModels()}
            >
              <MoreHorizontal size={16} />
            </button>
          </div>
          <div className="profile-row">
            <div className="avatar">A</div>
            <div>
              <strong>Local workspace</strong>
              <small>Private · On this device</small>
            </div>
            <Settings2 size={16} className="profile-settings" />
          </div>
        </div>
      </aside>

      <main className="main-panel">
        <header className="topbar">
          <div className="topbar-title">
            <button
              className="icon-button menu-button"
              aria-label="Open menu"
              onClick={() => setSidebarOpen(true)}
            >
              <Menu size={19} />
            </button>
            <span className="breadcrumb">ADI-ASTRA</span>
            <span className="breadcrumb-divider">/</span>
            <span className="current-page">
              {page === "chat"
                ? "Chat"
                : page === "live"
                  ? "Astra Live"
                  : "Local models"}
            </span>
          </div>
          <div className="topbar-right">
            <span className="privacy-badge">
              <span /> LOCAL &amp; PRIVATE
            </span>
            {page !== "models" && (
              <label className="model-select-wrap">
                <Cpu size={15} />
                <select
                  aria-label="Select local model"
                  value={selectedModel}
                  onChange={(event) => setSelectedModel(event.target.value)}
                >
                  {models.models.length ? (
                    models.models.map((model) => (
                      <option key={model.name} value={model.name}>
                        {model.name}
                      </option>
                    ))
                  ) : (
                    <option value="">No model installed</option>
                  )}
                </select>
                <ChevronDown size={13} />
              </label>
            )}
          </div>
        </header>

        {page === "models" ? (
          <section className="models-page">
            <div className="page-eyebrow">
              <Cpu size={15} /> LOCAL INFERENCE
            </div>
            <h1>Your models, your machine.</h1>
            <p className="page-subtitle">
              ADI-ASTRA connects directly to Ollama. Prompts stay on your
              device.
            </p>
            <div
              className={`ollama-card ${models.connected ? "online" : "offline"}`}
            >
              <div className="ollama-icon">
                <Activity size={19} />
              </div>
              <div className="ollama-copy">
                <strong>Ollama runtime</strong>
                <span>
                  {models.connected
                    ? "Connected · Ready for local inference"
                    : "Not connected · Start Ollama to enable AI chat"}
                </span>
              </div>
              <span className="connection-indicator">
                {models.connected ? "ONLINE" : "OFFLINE"}
              </span>
            </div>
            {!models.connected && (
              <div className="setup-callout">
                <strong>Get started with Ollama</strong>
                <span>
                  Install Ollama from{" "}
                  <a href="https://ollama.com" target="_blank" rel="noreferrer">
                    ollama.com
                  </a>
                  , start it, then pull a model such as{" "}
                  <code>ollama pull llama3.2</code>.
                </span>
              </div>
            )}
            <div className="models-heading">
              <div>
                <h2>Installed models</h2>
                <p>{models.models.length} available on this device</p>
              </div>
              <button
                className="secondary-button"
                onClick={() => void refreshModels()}
              >
                <Activity size={15} /> Refresh
              </button>
            </div>
            <div className="model-grid">
              {models.models.map((model) => (
                <button
                  className={`model-card ${selectedModel === model.name ? "model-selected" : ""}`}
                  key={model.name}
                  onClick={() => setSelectedModel(model.name)}
                >
                  <div className="model-card-top">
                    <div className="model-symbol">
                      <Sparkles size={18} />
                    </div>
                    {selectedModel === model.name && (
                      <Check size={16} className="model-check" />
                    )}
                  </div>
                  <strong>{model.name}</strong>
                  <span>
                    {model.details?.family || "Ollama model"} ·{" "}
                    {formatSize(model.size)}
                  </span>
                  <small>
                    {model.capabilities.length
                      ? `Capabilities: ${model.capabilities.join(", ")}`
                      : "Ollama did not report model capabilities"}
                  </small>
                </button>
              ))}
            </div>
            {models.error && <p className="inline-error">{models.error}</p>}
          </section>
        ) : page === "live" ? (
          <section className="live-page">
            <div className="live-intro">
              <div className="page-eyebrow">
                <span className="live-dot" /> REAL-TIME CAMERA
              </div>
              <h1>Show ASTRA what you see.</h1>
              <p>
                Start the camera, capture a snapshot, then ask your local vision
                model about it. Camera permission is requested only when you
                start.
              </p>
            </div>
            {error && (
              <div className="error-banner" role="alert">
                <span>{error}</span>
                <button
                  className="icon-button"
                  onClick={() => setError("")}
                  aria-label="Dismiss error"
                >
                  <X size={15} />
                </button>
              </div>
            )}
            <div className={`camera-stage ${cameraOn ? "camera-active" : ""}`}>
              {cameraOn ? (
                <video
                  ref={videoRef}
                  autoPlay
                  muted
                  playsInline
                  onLoadedMetadata={() => setVideoAvailable(true)}
                />
              ) : (
                <div className="camera-placeholder">
                  <div className="camera-orbit">
                    <Camera size={26} />
                  </div>
                  <strong>Your camera stays off until you turn it on.</strong>
                  <span>
                    Snapshots are sent directly to Ollama and are not saved to
                    chat storage.
                  </span>
                </div>
              )}
              <div className="camera-overlay">
                <span className="camera-status">
                  <span className={cameraOn ? "live-dot" : ""} />
                  {cameraOn ? "CAMERA LIVE" : "CAMERA OFF"}
                </span>
                {cameraOn && (
                  <button
                    className="capture-button"
                    disabled={!videoAvailable}
                    onClick={() => void captureFrame()}
                  >
                    <ImagePlus size={16} /> Capture snapshot
                  </button>
                )}
              </div>
            </div>
            <div className="live-controls">
              {cameraOn ? (
                <button className="secondary-button" onClick={stopCamera}>
                  <CircleStop size={16} /> Stop camera
                </button>
              ) : (
                <button
                  className="primary-button"
                  onClick={() => void startCamera()}
                >
                  <Camera size={16} /> Start camera
                </button>
              )}
              <button
                className={`secondary-button ${listening ? "listening-control" : ""}`}
                onClick={toggleListening}
              >
                {listening ? <MicOff size={16} /> : <Mic size={16} />}
                {listening ? "Stop listening" : "Use voice input"}
              </button>
              <span className="live-note">
                Snapshot analysis requires a vision-capable Ollama model.
              </span>
            </div>
            <div className="live-chat">
              {messages.length ? (
                <MessageList messages={messages} />
              ) : (
                <p>Capture an image and ask ASTRA a question to begin.</p>
              )}
            </div>
            <Composer
              draft={draft}
              setDraft={setDraft}
              busy={busy}
              image={image}
              setImage={setImage}
              listening={listening}
              onListen={toggleListening}
              onSend={() => void sendMessage()}
              onStop={() => void stopGeneration()}
              onChooseImage={chooseImage}
            />
          </section>
        ) : (
          <section
            className={`chat-page ${messages.length ? "has-messages" : ""}`}
          >
            {messages.length === 0 ? (
              <div className="welcome">
                <div className="welcome-symbol">
                  <span>A</span>
                  <i />
                </div>
                <div className="welcome-eyebrow">
                  <Sparkles size={13} /> A NEW KIND OF ASSISTANT
                </div>
                <h1>
                  Intelligence, in
                  <br />
                  <em>your orbit.</em>
                </h1>
                <p>
                  Your private AI, running on your machine.
                  <br />
                  What would you like to explore?
                </p>
                <div className="suggestion-row">
                  <button onClick={() => setDraft("What time is it?")}>
                    <Clock3 size={15} />
                    <span>What time is it?</span>
                    <ArrowDown size={13} />
                  </button>
                  <button
                    onClick={() => setDraft("Help me think through a new idea")}
                  >
                    <Sparkles size={15} />
                    <span>Explore an idea</span>
                    <ArrowDown size={13} />
                  </button>
                  <button onClick={() => setPage("live")}>
                    <Camera size={15} />
                    <span>Analyze a snapshot</span>
                    <ArrowDown size={13} />
                  </button>
                </div>
              </div>
            ) : (
              <MessageList messages={messages} />
            )}
            {error && (
              <div className="error-banner" role="alert">
                <span>{error}</span>
                <button
                  className="icon-button"
                  onClick={() => setError("")}
                  aria-label="Dismiss error"
                >
                  <X size={15} />
                </button>
              </div>
            )}
            <div className="composer-wrap">
              {image && (
                <div className="attachment-chip">
                  <ImagePlus size={14} />
                  <span>{image.name}</span>
                  <button
                    aria-label="Remove image"
                    onClick={() => setImage(null)}
                  >
                    <X size={13} />
                  </button>
                </div>
              )}
              <Composer
                draft={draft}
                setDraft={setDraft}
                busy={busy}
                image={image}
                setImage={setImage}
                listening={listening}
                onListen={toggleListening}
                onSend={() => void sendMessage()}
                onStop={() => void stopGeneration()}
                onChooseImage={chooseImage}
              />
              <div className="composer-footer">
                <span>
                  <span className="privacy-mini" /> Your prompts stay on this
                  device
                </span>
                <button onClick={() => setReadAloud((value) => !value)}>
                  {readAloud ? <Volume2 size={13} /> : <VolumeX size={13} />}
                  {readAloud ? "Read replies aloud" : "Voice off"}
                </button>
                <span>AI can make mistakes</span>
              </div>
            </div>
          </section>
        )}
        <div ref={listEnd} />
        {speaking && (
          <button
            className="stop-speech"
            onClick={() => {
              window.speechSynthesis.cancel();
              setSpeaking(false);
            }}
          >
            <VolumeX size={14} /> Stop speech
          </button>
        )}
      </main>
      {sidebarOpen && (
        <button
          className="sidebar-backdrop"
          aria-label="Close menu"
          onClick={() => setSidebarOpen(false)}
        />
      )}
    </div>
  );
}

function MessageList({ messages }: { messages: Message[] }) {
  return (
    <div className="message-list">
      {messages.map((message, index) => (
        <article
          className={`message-row ${message.role}`}
          key={message.id ?? `${message.role}-${index}`}
        >
          {message.role === "assistant" ? (
            <div className="assistant-avatar">A</div>
          ) : (
            <div className="user-avatar">Y</div>
          )}
          <div className="message-body">
            <div className="message-label">
              {message.role === "assistant" ? "ADI-ASTRA" : "YOU"}
            </div>
            {message.imageName && (
              <div className="message-image-label">
                <ImagePlus size={13} /> {message.imageName} · sent to model, not
                stored
              </div>
            )}
            {message.role === "assistant" ? (
              <div className="markdown-body">
                <ReactMarkdown>{message.content || " "}</ReactMarkdown>
                {!message.content && <span className="typing-cursor" />}
              </div>
            ) : (
              <p className="user-text">{message.content}</p>
            )}
          </div>
        </article>
      ))}
    </div>
  );
}

function Composer({
  draft,
  setDraft,
  busy,
  image,
  setImage,
  listening,
  onListen,
  onSend,
  onStop,
  onChooseImage,
}: {
  draft: string;
  setDraft: (value: string) => void;
  busy: boolean;
  image: { base64: string; name: string } | null;
  setImage: (value: { base64: string; name: string } | null) => void;
  listening: boolean;
  onListen: () => void;
  onSend: () => void;
  onStop: () => void;
  onChooseImage: (file?: File) => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  return (
    <div className="composer">
      <textarea
        aria-label="Message ADI-ASTRA"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder="Message ADI-ASTRA..."
        rows={1}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            onSend();
          }
        }}
      />
      <div className="composer-tools">
        <div className="composer-left">
          <button
            className="composer-tool"
            aria-label="Attach image"
            title="Attach image"
            onClick={() => fileInput.current?.click()}
          >
            <ImagePlus size={17} />
          </button>
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            hidden
            onChange={(event) => {
              void onChooseImage(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
          {image && (
            <button
              className="composer-tool clear-attachment"
              aria-label="Remove attached image"
              onClick={() => setImage(null)}
            >
              <X size={15} />
            </button>
          )}
          <button
            className={`composer-tool ${listening ? "mic-active" : ""}`}
            aria-label={listening ? "Stop voice input" : "Start voice input"}
            title={
              listening
                ? "Stop voice input"
                : "Voice input (browser speech service)"
            }
            onClick={onListen}
          >
            {listening ? <MicOff size={17} /> : <Mic size={17} />}
          </button>
          <span className="composer-separator" />
          <span className="composer-mode">
            <Sparkles size={13} /> Local chat
          </span>
        </div>
        {busy ? (
          <button
            className="send-button stop-button"
            aria-label="Stop generation"
            onClick={onStop}
          >
            <CircleStop size={17} />
          </button>
        ) : (
          <button
            className="send-button"
            aria-label="Send message"
            disabled={!draft.trim()}
            onClick={onSend}
          >
            <ArrowUp size={18} />
          </button>
        )}
      </div>
    </div>
  );
}
