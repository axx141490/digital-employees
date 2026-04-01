export type Provider = "kimi" | "qwen";

export interface ProviderConfig {
  provider: Provider;
  baseURL: string;
  model: string;
  apiKey: string;
}

function buildConfig(): ProviderConfig {
  const provider = (process.env.PROVIDER || "kimi") as Provider;

  if (provider === "kimi") {
    const apiKey = process.env.KIMI_API_KEY || "";
    if (!apiKey) console.warn("[config] KIMI_API_KEY is not set");
    return {
      provider,
      baseURL: "https://api.moonshot.cn/v1",
      model: process.env.KIMI_MODEL || "moonshot-v1-32k",
      apiKey,
    };
  }

  if (provider === "qwen") {
    const apiKey = process.env.QWEN_API_KEY || "";
    if (!apiKey) console.warn("[config] QWEN_API_KEY is not set");
    return {
      provider,
      baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: process.env.QWEN_MODEL || "qwen-max",
      apiKey,
    };
  }

  throw new Error(`未知的 PROVIDER: "${provider}"，必须是 "kimi" 或 "qwen"`);
}

export const config = buildConfig();
