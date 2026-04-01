import { VoyageAIClient } from "voyageai";
import { sql } from "./db";

const VOYAGE_API_KEY = process.env.VOYAGE_API_KEY;

const voyage = VOYAGE_API_KEY ? new VoyageAIClient({ apiKey: VOYAGE_API_KEY }) : null;

// 每块最大字符数，留有余量避免超出 token 限制
const MAX_CHUNK_SIZE = 800;
const MIN_CHUNK_SIZE = 80;
// 每批最多同时 embed 的文本数
const EMBED_BATCH_SIZE = 96;

/**
 * 将长文本按段落拆分为合适大小的块
 */
export function chunkText(text: string): string[] {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter((p) => p.length >= MIN_CHUNK_SIZE);

  const chunks: string[] = [];
  let current = "";

  for (const para of paragraphs) {
    if (para.length > MAX_CHUNK_SIZE) {
      // 超长段落按字符切分
      if (current) {
        chunks.push(current);
        current = "";
      }
      for (let i = 0; i < para.length; i += MAX_CHUNK_SIZE) {
        const slice = para.slice(i, i + MAX_CHUNK_SIZE);
        if (slice.length >= MIN_CHUNK_SIZE) chunks.push(slice);
      }
    } else if (current.length + para.length + 2 <= MAX_CHUNK_SIZE) {
      current = current ? current + "\n\n" + para : para;
    } else {
      if (current) chunks.push(current);
      current = para;
    }
  }
  if (current) chunks.push(current);

  return chunks;
}

/**
 * 批量 embed 文档文本（用于索引）
 */
async function embedDocuments(texts: string[]): Promise<number[][]> {
  if (!voyage) throw new Error("VOYAGE_API_KEY 未设置，无法生成向量");
  const allEmbeddings: number[][] = [];

  for (let i = 0; i < texts.length; i += EMBED_BATCH_SIZE) {
    const batch = texts.slice(i, i + EMBED_BATCH_SIZE);
    const result = await voyage.embed({
      input: batch,
      model: "voyage-3",
      inputType: "document",
    });
    allEmbeddings.push(...result.data!.map((d) => d.embedding as number[]));
  }

  return allEmbeddings;
}

/**
 * 对查询文本单次 embed（用于检索）
 */
async function embedQuery(query: string): Promise<number[]> {
  if (!voyage) throw new Error("VOYAGE_API_KEY 未设置，无法生成向量");
  const result = await voyage.embed({
    input: [query],
    model: "voyage-3",
    inputType: "query",
  });
  return result.data![0].embedding as number[];
}

/**
 * 切片、向量化，并将结果写入 Neon
 * 实际 DB 结构：kb_documents (id uuid, source_url=fileId) + kb_chunks (document_id uuid FK)
 */
export async function embedAndStore(fileId: string, text: string): Promise<void> {
  if (!voyage || !sql) { console.warn("[embeddings] 向量功能未配置，跳过 embedAndStore"); return; }
  const chunks = chunkText(text);
  if (chunks.length === 0) return;

  const embeddings = await embedDocuments(chunks);

  // 先插入 kb_documents，用 source_url 存储 fileId，冲突时覆盖
  const docRows = await sql`
    INSERT INTO kb_documents (name, source_type, source_url)
    VALUES (${fileId}, 'upload', ${fileId})
    ON CONFLICT (id) DO NOTHING
    RETURNING id
  `;
  // 若已存在则查询
  let documentId: string;
  if (docRows.length > 0) {
    documentId = docRows[0].id as string;
  } else {
    const existing = await sql`SELECT id FROM kb_documents WHERE source_url = ${fileId} LIMIT 1`;
    if (existing.length === 0) throw new Error(`[embeddings] 无法获取 document id for fileId=${fileId}`);
    documentId = existing[0].id as string;
  }

  // 先删除旧 chunks（重新索引场景）
  await sql`DELETE FROM kb_chunks WHERE document_id = ${documentId}::uuid`;

  // 逐条插入（Neon serverless 不支持批量参数化 INSERT）
  for (let i = 0; i < chunks.length; i++) {
    const vectorStr = `[${embeddings[i].join(",")}]`;
    await sql`
      INSERT INTO kb_chunks (document_id, chunk_index, content, embedding)
      VALUES (${documentId}::uuid, ${i}, ${chunks[i]}, ${vectorStr}::vector)
    `;
  }
}

/**
 * 删除某个文件的所有 chunks（通过删除 kb_documents 级联删除）
 */
export async function deleteChunks(fileId: string): Promise<void> {
  if (!sql) return;
  await sql`DELETE FROM kb_documents WHERE source_url = ${fileId}`;
}

export interface ChunkResult {
  fileId: string;
  content: string;
  similarity: number;
}

/**
 * 语义检索：根据 query 在指定文件范围内找最相关的 topK 个块
 */
export async function searchChunks(
  query: string,
  fileIds: string[],
  topK = 6
): Promise<ChunkResult[]> {
  if (fileIds.length === 0) return [];
  if (!voyage || !sql) { console.warn("[embeddings] 向量功能未配置，跳过语义检索"); return []; }

  const queryEmbedding = await embedQuery(query);
  const vectorStr = `[${queryEmbedding.join(",")}]`;

  const rows = await sql`
    SELECT d.source_url AS file_id, c.content,
           1 - (c.embedding <=> ${vectorStr}::vector) AS similarity
    FROM kb_chunks c
    JOIN kb_documents d ON d.id = c.document_id
    WHERE d.source_url = ANY(${fileIds}::text[])
    ORDER BY c.embedding <=> ${vectorStr}::vector
    LIMIT ${topK}
  `;

  return rows.map((r: Record<string, unknown>) => ({
    fileId: r.file_id as string,
    content: r.content as string,
    similarity: r.similarity as number,
  }));
}
