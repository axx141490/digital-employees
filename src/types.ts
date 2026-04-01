export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface Session {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
}

export interface KnowledgeBaseEntry {
  fileId: string;
  name: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
  supported: boolean;
  note?: string;
}

export interface ChatRequest {
  message: string;
  includeKnowledgeBase?: boolean;
  knowledgeBaseFileIds?: string[];
  useWebSearch?: boolean;
}

export interface CreateSessionRequest {
  name?: string;
}

export interface SSEEvent {
  type: "text_delta" | "tool_use" | "done" | "error";
  content?: string;
  toolName?: string;
  error?: string;
  usage?: {
    inputTokens: number;
    outputTokens: number;
  };
}
