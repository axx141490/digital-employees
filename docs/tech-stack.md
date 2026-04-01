# 技术栈文档

## 架构概览

```
┌─────────────────────────────────────────────────────────┐
│                      浏览器前端                          │
│         Vanilla JS + marked.js + DOMPurify              │
│              SSE 流式接收 / REST 调用                    │
└───────────────────────┬─────────────────────────────────┘
                        │ HTTP / SSE
┌───────────────────────▼─────────────────────────────────┐
│                   Node.js 后端                           │
│              TypeScript + Express.js                     │
│                                                         │
│  ┌─────────────┐  ┌──────────────┐  ┌───────────────┐  │
│  │  会话管理    │  │   知识库      │  │   对话流      │  │
│  │  In-Memory  │  │  本地文件     │  │  streamChat   │  │
│  │  Map Store  │  │  + Neon DB   │  │  SSE 生成器   │  │
│  └─────────────┘  └──────┬───────┘  └───────┬───────┘  │
└─────────────────────────┬┴──────────────────┼───────────┘
                          │                   │
          ┌───────────────▼───┐   ┌───────────▼────────┐
          │   Voyage AI       │   │  Kimi / Qwen        │
          │  文本向量化        │   │  (OpenAI 兼容接口)  │
          │  voyage-3 1024维  │   │  流式文本生成        │
          └───────────────────┘   └────────────────────┘
                    │
          ┌─────────▼──────────┐
          │  Neon PostgreSQL   │
          │  + pgvector        │
          │  余弦相似度检索     │
          └────────────────────┘
```

---

## 后端

### 运行环境
| 技术 | 版本 | 用途 |
|---|---|---|
| Node.js | ≥ 18 | 运行时 |
| TypeScript | ^5.5 | 类型安全，编译到 CommonJS |
| tsx | ^4.19 | 开发模式热重载 (`npm run dev`) |

### Web 框架
| 技术 | 版本 | 用途 |
|---|---|---|
| Express.js | ^4.21 | HTTP 路由、中间件 |
| cors | ^2.8 | 跨域请求处理 |
| multer | ^1.4 | 文件上传（内存存储，上限 500 MB） |
| dotenv | ^16.4 | 环境变量加载 |

### AI 模型层
| 技术 | 版本 | 用途 |
|---|---|---|
| openai | ^6.33 | OpenAI 兼容客户端，用于调用 Kimi / Qwen |
| Kimi (Moonshot) | moonshot-v1-32k | 默认对话模型（可选 8k / 128k） |
| Qwen (通义千问) | qwen-max | 备选对话模型（可选 turbo / plus / long） |

两个模型均通过 **OpenAI 兼容接口** 接入，在 `src/config.ts` 中通过 `PROVIDER` 环境变量切换。

#### 联网搜索接入方式
- **Kimi**：`tools: [{ type: "builtin_function", function: { name: "$web_search" } }]`，服务端自动执行
- **Qwen**：`extra_body: { enable_search: true }`

### 知识库 RAG 管道
| 技术 | 版本 | 用途 |
|---|---|---|
| Voyage AI (`voyageai`) | ^0.2 | 文本向量化，模型 `voyage-3`（1024 维） |
| @neondatabase/serverless | ^1.0 | Neon PostgreSQL Serverless 驱动 |
| pgvector | — | PostgreSQL 向量扩展，hnsw 索引，余弦距离检索 |
| pdf-parse | ^1.1 | PDF 文本提取 |
| cheerio | ^1.2 | HTML 文本提取 |

#### RAG 数据流

**上传阶段：**
```
文件 → extractText → chunkText（~800字/块）
     → Voyage AI embed（document 类型）
     → INSERT INTO kb_chunks（file_id, chunk_index, content, embedding）
```

**检索阶段（每次对话）：**
```
用户消息 → Voyage AI embed（query 类型）
         → SELECT ... ORDER BY embedding <=> query_vector LIMIT 6
         → 按文件名格式化 → 注入 system prompt
```

#### 切片策略
- 按双换行符切分段落，再合并至上限 800 字符
- 过短片段（< 80 字符）丢弃
- 超长段落按字符硬切

#### 向量数据库 Schema
```sql
CREATE TABLE kb_chunks (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id     TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  content     TEXT NOT NULL,
  embedding   vector(1024),
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX kb_chunks_embedding_idx
  ON kb_chunks USING hnsw (embedding vector_cosine_ops);
```

### 数据持久化
| 数据 | 存储方式 |
|---|---|
| 会话历史 | 进程内存（`Map<string, Session>`），重启后丢失 |
| 知识库元数据 | `data/kb-metadata.json`（本地 JSON） |
| 原始文件 | `data/kb-files/<fileId>.<ext>` |
| 提取文本 | `data/kb-texts/<fileId>.txt` |
| 向量数据 | Neon PostgreSQL `kb_chunks` 表 |

### 工具库
| 技术 | 用途 |
|---|---|
| uuid ^10 | 生成文件 ID（v4） |
| zod ^3.23 | 已安装，暂未启用（预留请求校验） |

---

## 前端

单文件 `public/index.html`，无构建步骤。

### 核心技术
| 技术 | 来源 | 用途 |
|---|---|---|
| Vanilla JavaScript | 内联 | 全部交互逻辑 |
| CSS Variables | 内联 | 深色主题 token 系统 |
| Server-Sent Events (SSE) | 浏览器原生 | 流式接收 AI 输出 |
| Fetch API | 浏览器原生 | 全部 REST 调用 |

### CDN 依赖
| 技术 | 版本 | 用途 |
|---|---|---|
| marked.js | ^14 | Markdown → HTML 渲染 |
| DOMPurify | ^3 | 消毒 HTML，防止 XSS |

### SSE 事件类型
| 事件 | 含义 |
|---|---|
| `text_delta` | AI 输出文本增量 |
| `tool_use` | 工具调用中（联网搜索） |
| `done` | 完成，附带 token 用量 |
| `error` | 错误信息 |

---

## 项目结构

```
src/
├── config.ts          # Provider 配置（Kimi / Qwen）
├── types.ts           # 全局类型定义
├── db.ts              # Neon 连接 + 建表初始化
├── embeddings.ts      # Voyage AI 切片 / 向量化 / 语义检索
├── knowledge-base.ts  # 知识库文件管理（上传/删除/检索）
├── memory.ts          # 会话内存 Store
├── agent.ts           # 流式对话生成器
└── server.ts          # Express 路由入口

public/
└── index.html         # 前端单文件应用

data/                  # 运行时数据（gitignore）
├── kb-metadata.json
├── kb-files/
└── kb-texts/

.claude/
└── agents/            # Claude Code 子 Agent 定义
    ├── kb-manager.md
    ├── streaming-chat.md
    ├── session-manager.md
    └── api-tester.md
```

---

## 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `PROVIDER` | ✓ | `kimi` 或 `qwen` |
| `KIMI_API_KEY` | provider=kimi 时 | Moonshot API Key |
| `KIMI_MODEL` | 否 | 默认 `moonshot-v1-32k` |
| `QWEN_API_KEY` | provider=qwen 时 | DashScope API Key |
| `QWEN_MODEL` | 否 | 默认 `qwen-max` |
| `DATABASE_URL` | ✓ | Neon PostgreSQL 连接串 |
| `VOYAGE_API_KEY` | ✓ | Voyage AI API Key |
| `PORT` | 否 | 默认 `3000` |
