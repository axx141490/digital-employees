import { neon } from "@neondatabase/serverless";

const DATABASE_URL = process.env.DATABASE_URL;

export const sql = DATABASE_URL ? neon(DATABASE_URL) : (null as any);

export async function initDb(): Promise<void> {
  if (!DATABASE_URL) {
    console.warn("[db] DATABASE_URL 未设置，跳过数据库初始化（向量检索功能不可用）");
    return;
  }
  // pgvector 扩展
  await sql`CREATE EXTENSION IF NOT EXISTS vector`;

  // 知识库文档表
  await sql`
    CREATE TABLE IF NOT EXISTS kb_documents (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name        TEXT NOT NULL,
      source_type TEXT NOT NULL CHECK (source_type IN ('upload', 'web', 'manual')),
      source_url  TEXT,
      mime_type   TEXT,
      size        INTEGER,
      created_at  TIMESTAMPTZ DEFAULT NOW()
    )
  `;

  // 知识库分块表（document_id FK → kb_documents）
  await sql`
    CREATE TABLE IF NOT EXISTS kb_chunks (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      document_id UUID NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
      chunk_index INTEGER NOT NULL,
      content     TEXT NOT NULL,
      embedding   vector(1024),
      created_at  TIMESTAMPTZ DEFAULT NOW()
    )
  `;

  // hnsw 向量索引（余弦距离）
  await sql`
    CREATE INDEX IF NOT EXISTS kb_chunks_embedding_idx
    ON kb_chunks USING hnsw (embedding vector_cosine_ops)
  `;

  console.log("[db] 初始化完成");
}
