import "dotenv/config";
import { initDb } from "./db";
import express from "express";
import cors from "cors";
import multer from "multer";
import path from "path";
import { ChatRequest, CreateSessionRequest, SSEEvent } from "./types";
import {
  createSession,
  getSession,
  listSessions,
  deleteSession,
  clearSessionHistory,
} from "./memory";
import {
  listFiles,
  getFile,
  uploadFile,
  deleteFile,
} from "./knowledge-base";
import { streamChat } from "./agent";

const app = express();

// Middleware
app.use(express.json());
app.use(cors());

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 500 * 1024 * 1024 }, // 500 MB
});

// SSE helpers
function sendSSE(res: express.Response, event: SSEEvent): void {
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

function setupSSE(res: express.Response): void {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
}

// ─────────────────────────────────────────────
// Static frontend
// ─────────────────────────────────────────────
app.use(express.static(path.join(__dirname, "../public")));

// ─────────────────────────────────────────────
// Health
// ─────────────────────────────────────────────
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

// ─────────────────────────────────────────────
// Sessions
// ─────────────────────────────────────────────
app.post("/api/sessions", (req, res) => {
  const body = req.body as CreateSessionRequest;
  const session = createSession(body.name);
  res.status(201).json(session);
});

app.get("/api/sessions", (_req, res) => {
  res.json(listSessions());
});

app.get("/api/sessions/:id", (req, res) => {
  const session = getSession(req.params.id);
  if (!session) {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  res.json(session);
});

app.delete("/api/sessions/:id", (req, res) => {
  const deleted = deleteSession(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  res.status(204).send();
});

app.delete("/api/sessions/:id/history", (req, res) => {
  const cleared = clearSessionHistory(req.params.id);
  if (!cleared) {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  res.json({ success: true });
});

app.get("/api/sessions/:id/history", (req, res) => {
  const session = getSession(req.params.id);
  if (!session) {
    res.status(404).json({ error: "Session not found" });
    return;
  }

  const simplifiedMessages = session.messages.map((msg) => ({
    role: msg.role,
    content: msg.content,
  }));

  res.json({
    sessionId: session.id,
    messageCount: session.messages.length,
    messages: simplifiedMessages,
  });
});

// ─────────────────────────────────────────────
// Chat (SSE streaming)
// ─────────────────────────────────────────────
app.post("/api/sessions/:id/chat", async (req, res) => {
  setupSSE(res);

  const session = getSession(req.params.id);
  if (!session) {
    sendSSE(res, { type: "error", error: "Session not found" });
    res.end();
    return;
  }

  const chatReq = req.body as ChatRequest;
  if (!chatReq.message || typeof chatReq.message !== "string" || !chatReq.message.trim()) {
    sendSSE(res, { type: "error", error: "message is required" });
    res.end();
    return;
  }

  try {
    for await (const event of streamChat(session, chatReq)) {
      sendSSE(res, event);
      if (event.type === "done" || event.type === "error") {
        break;
      }
    }
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    sendSSE(res, { type: "error", error: errorMessage });
  }

  res.end();
});

// ─────────────────────────────────────────────
// Knowledge Base
// ─────────────────────────────────────────────
app.post("/api/kb/files", upload.single("file"), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: "No file provided" });
    return;
  }

  try {
    const entry = await uploadFile(
      req.file.buffer,
      req.file.originalname,
      req.file.mimetype,
      req.file.size
    );
    res.status(201).json(entry);
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: errorMessage });
  }
});

app.get("/api/kb/files", (_req, res) => {
  res.json(listFiles());
});

app.get("/api/kb/files/:fileId", (req, res) => {
  const entry = getFile(req.params.fileId);
  if (!entry) {
    res.status(404).json({ error: "File not found" });
    return;
  }
  res.json(entry);
});

app.delete("/api/kb/files/:fileId", async (req, res) => {
  try {
    const deleted = await deleteFile(req.params.fileId);
    if (!deleted) {
      res.status(404).json({ error: "File not found" });
      return;
    }
    res.status(204).send();
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: errorMessage });
  }
});

// ─────────────────────────────────────────────
// Start server
// ─────────────────────────────────────────────
const PORT = process.env.PORT || 3000;

initDb()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Digital Employee Agent running on http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error("[startup] 数据库初始化失败:", err);
  });
