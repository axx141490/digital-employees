import OpenAI from "openai";
import { config } from "./config";
import { Session, ChatRequest, SSEEvent, KnowledgeBaseEntry } from "./types";
import { updateSession } from "./memory";
import { searchKBContext, buildKBContext, listFiles, buildFileContentBlocks } from "./knowledge-base";

const openai = new OpenAI({
  baseURL: config.baseURL,
  apiKey: config.apiKey,
});

const SYSTEM_PROMPT = `你是一名智能数字员工助手，帮助处理各类工作任务，包括：
- 回答问题，提供准确信息
- 分析、总结知识库中的文档
- 起草邮件、报告等专业内容
- 在需要时通过网络搜索获取最新信息
- 对上传文件进行分析和洞察提取

你的工作风格：专业、严谨、表达清晰。引用知识库内容时，请注明来源文件名。`;

export async function* streamChat(
  session: Session,
  req: ChatRequest
): AsyncGenerator<SSEEvent> {
  // 构建系统提示，按需注入知识库内容
  let systemContent = SYSTEM_PROMPT;
  let imageBlocks: Array<{ type: string; source?: Record<string, string> }> = [];

  if (req.includeKnowledgeBase) {
    const kbEntries = listFiles();
    const fileIds = req.knowledgeBaseFileIds?.length
      ? req.knowledgeBaseFileIds
      : kbEntries.filter((e) => e.supported).map((e) => e.fileId);
    const kbContext = await searchKBContext(req.message, fileIds) || buildKBContext(fileIds);
    if (kbContext) {
      systemContent += "\n\n## 相关知识库内容\n\n" + kbContext;
    }
    // 构建图片内容块
    imageBlocks = buildFileContentBlocks(fileIds);
  }

  const messages: OpenAI.ChatCompletionMessageParam[] = [
    { role: "system", content: systemContent },
    ...session.messages,
  ];

  // 如果有图片，用内容块格式；否则用简单文本格式
  if (imageBlocks.length > 0) {
    const userMessageContent: OpenAI.ChatCompletionContentPartText[] | OpenAI.ChatCompletionContentPart[] = [
      { type: "text", text: req.message },
      ...(imageBlocks as OpenAI.ChatCompletionContentPart[]),
    ];
    messages.push({
      role: "user",
      content: userMessageContent,
    });
  } else {
    messages.push({
      role: "user",
      content: req.message,
    });
  }

  const params: OpenAI.ChatCompletionCreateParamsStreaming & Record<string, unknown> = {
    model: config.model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
  };

  // 联网搜索：各 provider 接入方式不同
  if (req.useWebSearch) {
    if (config.provider === "kimi") {
      // Kimi 内置搜索工具，服务端自动执行
      (params as any).tools = [
        { type: "builtin_function", function: { name: "$web_search" } },
      ];
    } else if (config.provider === "qwen") {
      // Qwen 通过 extra_body 开启联网
      (params as any).extra_body = { enable_search: true };
    }
  }

  try {
    const stream = await openai.chat.completions.create(params);

    let fullContent = "";
    let inputTokens = 0;
    let outputTokens = 0;
    let toolUseYielded = false;

    for await (const chunk of stream) {
      const delta = chunk.choices?.[0]?.delta;

      // 工具调用信号（联网搜索等）
      if (delta?.tool_calls?.length && !toolUseYielded) {
        const toolName = delta.tool_calls[0]?.function?.name || "search";
        yield { type: "tool_use", toolName };
        toolUseYielded = true;
      }

      // 文本增量
      if (delta?.content) {
        fullContent += delta.content;
        yield { type: "text_delta", content: delta.content };
      }

      // 用量统计（通常在最后一个 chunk）
      if (chunk.usage) {
        inputTokens = chunk.usage.prompt_tokens ?? 0;
        outputTokens = chunk.usage.completion_tokens ?? 0;
      }
    }

    // 保存会话历史（只存文本，不存文件块）
    session.messages.push(
      { role: "user", content: req.message },
      { role: "assistant", content: fullContent }
    );
    updateSession(session);

    yield { type: "done", usage: { inputTokens, outputTokens } };
  } catch (err) {
    yield { type: "error", error: err instanceof Error ? err.message : String(err) };
  }
}
