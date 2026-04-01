import fs from "fs";
import path from "path";
import { v4 as uuidv4 } from "uuid";
import pdfParse = require("pdf-parse");
import { KnowledgeBaseEntry } from "./types";
import { embedAndStore, deleteChunks, searchChunks } from "./embeddings";

const METADATA_PATH = path.join(process.cwd(), "data", "kb-metadata.json");
const KB_FILES_DIR = path.join(process.cwd(), "data", "kb-files");
const KB_TEXTS_DIR = path.join(process.cwd(), "data", "kb-texts");

let metadataCache: KnowledgeBaseEntry[] | null = null;

function ensureDirs(): void {
  for (const dir of [KB_FILES_DIR, KB_TEXTS_DIR]) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }
}

function loadMetadata(): KnowledgeBaseEntry[] {
  if (metadataCache !== null) return metadataCache;
  try {
    if (fs.existsSync(METADATA_PATH)) {
      metadataCache = JSON.parse(fs.readFileSync(METADATA_PATH, "utf-8"));
      return metadataCache!;
    }
  } catch {
    // ignore, start fresh
  }
  metadataCache = [];
  return metadataCache;
}

function saveMetadata(entries: KnowledgeBaseEntry[]): void {
  metadataCache = entries;
  const dir = path.dirname(METADATA_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(METADATA_PATH, JSON.stringify(entries, null, 2), "utf-8");
}

async function extractText(buffer: Buffer, mimeType: string): Promise<string | null> {
  // PDF
  if (mimeType === "application/pdf") {
    try {
      const result = await pdfParse(buffer);
      return result.text;
    } catch (err) {
      console.error("[kb] PDF 解析失败:", err);
      return null;
    }
  }

  // HTML — 提取纯文本
  if (mimeType === "text/html") {
    try {
      const { load } = await import("cheerio");
      const $ = load(buffer.toString("utf-8"));
      $("script, style").remove();
      return $("body").text().replace(/\s+/g, " ").trim();
    } catch {
      return buffer.toString("utf-8");
    }
  }

  // 纯文本类型（text/plain, text/markdown, text/csv 等）
  if (mimeType.startsWith("text/")) {
    return buffer.toString("utf-8");
  }

  // 图片类型（image/jpeg, image/png, image/gif, image/webp）— 返回空字符串表示已支持但无需文本提取
  if (mimeType.startsWith("image/")) {
    return "";
  }

  return null; // 不支持的类型
}

export function listFiles(): KnowledgeBaseEntry[] {
  return loadMetadata()
    .slice()
    .sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());
}

export function getFile(fileId: string): KnowledgeBaseEntry | undefined {
  return loadMetadata().find((e) => e.fileId === fileId);
}

export async function uploadFile(
  buffer: Buffer,
  filename: string,
  mimeType: string,
  size: number
): Promise<KnowledgeBaseEntry> {
  ensureDirs();
  const entries = loadMetadata();
  const fileId = uuidv4();

  const text = await extractText(buffer, mimeType);

  if (text === null) {
    const entry: KnowledgeBaseEntry = {
      fileId,
      name: filename,
      mimeType,
      size,
      uploadedAt: new Date().toISOString(),
      supported: false,
      note: "该文件类型暂不支持。",
    };
    entries.push(entry);
    saveMetadata(entries);
    return entry;
  }

  // 保存原始文件
  const ext = path.extname(filename);
  fs.writeFileSync(path.join(KB_FILES_DIR, `${fileId}${ext}`), buffer);

  // 仅对有文本内容的文件保存提取的文本并向量化
  if (text) {
    fs.writeFileSync(path.join(KB_TEXTS_DIR, `${fileId}.txt`), text, "utf-8");
    // 异步切片 + embed + 存 Neon（不阻塞上传响应）
    embedAndStore(fileId, text).catch((err) =>
      console.error(`[kb] embed 失败 (${fileId}):`, err)
    );
  }

  const entry: KnowledgeBaseEntry = {
    fileId,
    name: filename,
    mimeType,
    size,
    uploadedAt: new Date().toISOString(),
    supported: true,
  };

  entries.push(entry);
  saveMetadata(entries);
  return entry;
}

export async function deleteFile(fileId: string): Promise<boolean> {
  const entries = loadMetadata();
  const idx = entries.findIndex((e) => e.fileId === fileId);
  if (idx === -1) return false;

  const entry = entries[idx];
  const ext = path.extname(entry.name);

  const filePath = path.join(KB_FILES_DIR, `${fileId}${ext}`);
  const textPath = path.join(KB_TEXTS_DIR, `${fileId}.txt`);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  if (fs.existsSync(textPath)) fs.unlinkSync(textPath);

  entries.splice(idx, 1);
  saveMetadata(entries);

  // 清理向量数据库中对应的 chunks
  deleteChunks(fileId).catch((err) =>
    console.error(`[kb] 删除 chunks 失败 (${fileId}):`, err)
  );

  return true;
}

export function buildKBContext(fileIds: string[]): string {
  const entries = loadMetadata();
  const parts: string[] = [];

  for (const fileId of fileIds) {
    const entry = entries.find((e) => e.fileId === fileId);
    if (!entry || !entry.supported) continue;

    // 跳过图片，它们会通过 buildFileContentBlocks 处理
    if (entry.mimeType.startsWith("image/")) continue;

    const textPath = path.join(KB_TEXTS_DIR, `${fileId}.txt`);
    if (!fs.existsSync(textPath)) continue;

    const text = fs.readFileSync(textPath, "utf-8").trim();
    if (text) parts.push(`### ${entry.name}\n\n${text}`);
  }

  return parts.join("\n\n---\n\n");
}

/**
 * 语义检索：对 query 向量化后从 Neon 找最相关的片段，按文件名格式化返回
 */
export async function searchKBContext(
  query: string,
  fileIds: string[]
): Promise<string> {
  const entries = loadMetadata();
  const supportedIds = fileIds.filter((id) => {
    const e = entries.find((e) => e.fileId === id);
    return e?.supported && !e.mimeType.startsWith("image/");
  });

  if (supportedIds.length === 0) return "";

  const results = await searchChunks(query, supportedIds);
  if (results.length === 0) return "";

  // 按文件分组，拼上文件名便于模型引用
  const grouped = new Map<string, string[]>();
  for (const r of results) {
    const list = grouped.get(r.fileId) ?? [];
    list.push(r.content);
    grouped.set(r.fileId, list);
  }

  const parts: string[] = [];
  for (const [fid, contents] of grouped) {
    const entry = entries.find((e) => e.fileId === fid);
    const name = entry?.name ?? fid;
    parts.push(`### ${name}\n\n${contents.join("\n\n")}`);
  }
  return parts.join("\n\n---\n\n");
}

export function buildFileContentBlocks(fileIds: string[]): Array<{ type: string; source?: Record<string, string> }> {
  const entries = loadMetadata();
  const blocks: Array<{ type: string; source?: Record<string, string> }> = [];

  for (const fileId of fileIds) {
    const entry = entries.find((e) => e.fileId === fileId);
    if (!entry || !entry.supported) continue;

    // 处理图片文件
    if (entry.mimeType.startsWith("image/")) {
      const ext = path.extname(entry.name);
      const filePath = path.join(KB_FILES_DIR, `${fileId}${ext}`);

      if (fs.existsSync(filePath)) {
        try {
          const imageBuffer = fs.readFileSync(filePath);
          const base64Data = imageBuffer.toString("base64");
          blocks.push({
            type: "image",
            source: {
              type: "base64",
              media_type: entry.mimeType,
              data: base64Data,
            },
          });
        } catch (err) {
          console.error(`[kb] 无法读取图片文件 ${fileId}:`, err);
        }
      }
    }
  }

  return blocks;
}
