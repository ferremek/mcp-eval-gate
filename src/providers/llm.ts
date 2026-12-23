import type {
  EvalProvider,
  McpToolDefinition,
  ProviderExecutionContext,
  ProviderExecutionResult,
  TokenUsage,
} from '../eval/types.js';

type ApiVendor = 'anthropic' | 'openai' | 'openrouter';

interface AnthropicTextBlock {
  readonly type: 'text';
  readonly text: string;
}

interface AnthropicToolUseBlock {
  readonly type: 'tool_use';
  readonly id: string;
  readonly name: string;
  readonly input: Record<string, unknown>;
}

interface AnthropicToolResultBlock {
  readonly type: 'tool_result';
  readonly tool_use_id: string;
  readonly content: string;
  readonly is_error?: boolean;
}

type AnthropicContentBlock =
  | AnthropicTextBlock
  | AnthropicToolUseBlock
  | AnthropicToolResultBlock;

interface AnthropicMessage {
  readonly role: 'user' | 'assistant';
  readonly content: string | readonly AnthropicContentBlock[];
}

interface AnthropicResponse {
  readonly content?: readonly AnthropicContentBlock[];
  readonly stop_reason?: string;
  readonly usage?: {
    readonly input_tokens?: number;
    readonly output_tokens?: number;
  };
}

interface OpenAiToolCall {
  readonly id: string;
  readonly type: 'function';
  readonly function: {
    readonly name: string;
    readonly arguments: string;
  };
}

interface OpenAiMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string | null;
  readonly tool_calls?: readonly OpenAiToolCall[];
  readonly tool_call_id?: string;
}

interface OpenAiResponse {
  readonly choices?: ReadonlyArray<{
    readonly message?: {
      readonly content?: string | null;
      readonly tool_calls?: readonly OpenAiToolCall[];
    };
  }>;
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
  };
}

export interface LiveProviderOptions {
  readonly maxTurns?: number;
  readonly timeoutMs?: number;
}

function detectVendor(model: string): {
  readonly vendor: ApiVendor;
  readonly apiModel: string;
  readonly apiKey: string;
  readonly baseUrl: string;
} {
  const anthropicKey = process.env.ANTHROPIC_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;
  const openrouterKey = process.env.OPENROUTER_API_KEY;

  if (model.startsWith('openrouter/')) {
    if (!openrouterKey) {
      throw new Error(
        `OPENROUTER_API_KEY is required to run model "${model}"`,
      );
    }
    return {
      vendor: 'openrouter',
      apiModel: model.slice('openrouter/'.length),
      apiKey: openrouterKey,
      baseUrl:
        process.env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api/v1',
    };
  }

  if (model.startsWith('anthropic/')) {
    if (!anthropicKey) {
      throw new Error(`ANTHROPIC_API_KEY is required to run model "${model}"`);
    }
    return {
      vendor: 'anthropic',
      apiModel: model.slice('anthropic/'.length),
      apiKey: anthropicKey,
      baseUrl: process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com',
    };
  }

  if (model.startsWith('openai/')) {
    if (!openaiKey) {
      throw new Error(`OPENAI_API_KEY is required to run model "${model}"`);
    }
    return {
      vendor: 'openai',
      apiModel: model.slice('openai/'.length),
      apiKey: openaiKey,
      baseUrl: process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
    };
  }

  if (model.startsWith('claude') && anthropicKey) {
    return {
      vendor: 'anthropic',
      apiModel: model,
      apiKey: anthropicKey,
      baseUrl: process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com',
    };
  }

  if (
    (model.startsWith('gpt') ||
      model.startsWith('o1') ||
      model.startsWith('o3') ||
      model.startsWith('o4')) &&
    openaiKey
  ) {
    return {
      vendor: 'openai',
      apiModel: model,
      apiKey: openaiKey,
      baseUrl: process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
    };
  }

  if (openrouterKey) {
    return {
      vendor: 'openrouter',
      apiModel: model,
      apiKey: openrouterKey,
      baseUrl:
        process.env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api/v1',
    };
  }

  if (anthropicKey) {
    return {
      vendor: 'anthropic',
      apiModel: model,
      apiKey: anthropicKey,
      baseUrl: process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com',
    };
  }

  if (openaiKey) {
    return {
      vendor: 'openai',
      apiModel: model,
      apiKey: openaiKey,
      baseUrl: process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
    };
  }

  throw new Error(
    `No API key found for live model "${model}". Set ANTHROPIC_API_KEY, OPENAI_API_KEY, or OPENROUTER_API_KEY, or pass --mock for zero-key replay.`,
  );
}

function toAnthropicTools(tools: readonly McpToolDefinition[]): Array<{
  readonly name: string;
  readonly description: string;
  readonly input_schema: Record<string, unknown>;
}> {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description ?? '',
    input_schema: tool.inputSchema,
  }));
}

function toOpenAiTools(tools: readonly McpToolDefinition[]): Array<{
  readonly type: 'function';
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}> {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description ?? '',
      parameters: tool.inputSchema,
    },
  }));
}

function safeParseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall through to empty object so schema validator catches malformed input.
  }
  return {};
}

async function runAnthropicLoop(
  context: ProviderExecutionContext,
  apiModel: string,
  apiKey: string,
  baseUrl: string,
  maxTurns: number,
  timeoutMs: number,
): Promise<ProviderExecutionResult> {
  const messages: AnthropicMessage[] = [
    { role: 'user', content: context.scenario.prompt },
  ];
  const tools = toAnthropicTools(context.tools);
  let inputTokens = 0;
  let outputTokens = 0;
  let finalText = '';

  for (let turn = 0; turn < maxTurns; turn++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let data: AnthropicResponse;
    try {
      const response = await fetch(`${baseUrl.replace(/\/$/, '')}/v1/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: apiModel,
          max_tokens: 1024,
          temperature: 0,
          system: context.systemPrompt,
          tools,
          messages,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const errBody = await response.text();
        throw new Error(
          `Anthropic API error (${response.status}): ${errBody.slice(0, 400)}`,
        );
      }
      data = (await response.json()) as AnthropicResponse;
    } finally {
      clearTimeout(timer);
    }

    inputTokens += data.usage?.input_tokens ?? 0;
    outputTokens += data.usage?.output_tokens ?? 0;

    const blocks = data.content ?? [];
    const textParts = blocks
      .filter((b): b is AnthropicTextBlock => b.type === 'text')
      .map((b) => b.text);
    const toolUses = blocks.filter(
      (b): b is AnthropicToolUseBlock => b.type === 'tool_use',
    );

    if (textParts.length > 0) {
      finalText = textParts.join('\n').trim();
    }

    messages.push({ role: 'assistant', content: blocks });

    if (toolUses.length === 0) {
      break;
    }

    const toolResults: AnthropicToolResultBlock[] = [];
    for (const toolUse of toolUses) {
      const record = await context.callTool(toolUse.name, toolUse.input);
      toolResults.push({
        type: 'tool_result',
        tool_use_id: toolUse.id,
        content: record.rawResponseText,
        is_error: record.isError,
      });
    }
    messages.push({ role: 'user', content: toolResults });
  }

  const usage: TokenUsage = { inputTokens, outputTokens };
  return { finalAnswer: finalText, usage };
}

async function runOpenAiCompatibleLoop(
  context: ProviderExecutionContext,
  vendor: 'openai' | 'openrouter',
  apiModel: string,
  apiKey: string,
  baseUrl: string,
  maxTurns: number,
  timeoutMs: number,
): Promise<ProviderExecutionResult> {
  const messages: OpenAiMessage[] = [
    { role: 'system', content: context.systemPrompt },
    { role: 'user', content: context.scenario.prompt },
  ];
  const tools = toOpenAiTools(context.tools);
  let inputTokens = 0;
  let outputTokens = 0;
  let finalText = '';

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    authorization: `Bearer ${apiKey}`,
  };
  if (vendor === 'openrouter') {
    headers['HTTP-Referer'] = 'https://github.com/ferremek/mcp-eval-gate';
    headers['X-Title'] = 'mcp-eval-gate';
  }

  for (let turn = 0; turn < maxTurns; turn++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let data: OpenAiResponse;
    try {
      const response = await fetch(
        `${baseUrl.replace(/\/$/, '')}/chat/completions`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: apiModel,
            temperature: 0,
            tools,
            messages,
          }),
          signal: controller.signal,
        },
      );
      if (!response.ok) {
        const errBody = await response.text();
        throw new Error(
          `${vendor} API error (${response.status}): ${errBody.slice(0, 400)}`,
        );
      }
      data = (await response.json()) as OpenAiResponse;
    } finally {
      clearTimeout(timer);
    }

    inputTokens += data.usage?.prompt_tokens ?? 0;
    outputTokens += data.usage?.completion_tokens ?? 0;

    const msg = data.choices?.[0]?.message;
    if (!msg) break;

    if (typeof msg.content === 'string' && msg.content.trim().length > 0) {
      finalText = msg.content.trim();
    }

    const toolCalls = msg.tool_calls ?? [];
    messages.push({
      role: 'assistant',
      content: msg.content ?? null,
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
    });

    if (toolCalls.length === 0) {
      break;
    }

    for (const tc of toolCalls) {
      const args = safeParseArgs(tc.function.arguments);
      const record = await context.callTool(tc.function.name, args);
      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: record.rawResponseText,
      });
    }
  }

  const usage: TokenUsage = { inputTokens, outputTokens };
  return { finalAnswer: finalText, usage };
}

export function createLiveProvider(
  options: LiveProviderOptions = {},
): EvalProvider {
  const maxTurns = options.maxTurns ?? 8;
  const timeoutMs = options.timeoutMs ?? 60_000;

  return {
    mode: 'live',
    async execute(
      context: ProviderExecutionContext,
    ): Promise<ProviderExecutionResult> {
      const target = detectVendor(context.model);
      if (target.vendor === 'anthropic') {
        return runAnthropicLoop(
          context,
          target.apiModel,
          target.apiKey,
          target.baseUrl,
          maxTurns,
          timeoutMs,
        );
      }
      return runOpenAiCompatibleLoop(
        context,
        target.vendor,
        target.apiModel,
        target.apiKey,
        target.baseUrl,
        maxTurns,
        timeoutMs,
      );
    },
  };
}
