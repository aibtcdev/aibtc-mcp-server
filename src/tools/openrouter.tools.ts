import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createJsonResponse, createErrorResponse } from "../utils/index.js";

const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";

interface OpenRouterModel {
  id: string;
  name: string;
  context_length: number;
  pricing: { prompt: string; completion: string };
  supported_parameters?: string[];
}

export function registerOpenRouterTools(server: McpServer): void {
  server.registerTool(
    "openrouter_integration_guide",
    {
      description: `Get OpenRouter integration examples and code patterns for implementing AI features.

Use this tool when you need to add AI capabilities to any project. Returns:
- Code examples for different environments (Node.js, Cloudflare Workers, browser)
- API patterns and best practices
- Model recommendations
- Error handling patterns

This is a reference tool - use the returned code as a template for implementation.`,
      inputSchema: z.object({
        environment: z
          .enum(["nodejs", "cloudflare-worker", "browser", "all"])
          .optional()
          .default("all")
          .describe("Target environment for the integration"),
        feature: z
          .enum(["chat", "completion", "streaming", "function-calling", "all"])
          .optional()
          .default("all")
          .describe("Specific AI feature to implement"),
      }),
    },
    async ({ environment, feature }) => {
      const guides: Record<string, string> = {};

      // Base API info
      guides.apiOverview = `
# OpenRouter API Overview

Base URL: https://openrouter.ai/api/v1
Auth: Bearer token in Authorization header
API Key: Get from https://openrouter.ai/keys

## Request Format
POST /chat/completions
{
  "model": "anthropic/claude-haiku-5.5",
  "messages": [
    { "role": "system", "content": "You are helpful" },
    { "role": "user", "content": "Hello" }
  ],
  "max_tokens": 1024,
  "temperature": 0.7
}

## Required Headers
- Authorization: Bearer YOUR_API_KEY
- Content-Type: application/json
- HTTP-Referer: your-site.com (for rankings)
- X-Title: Your App Name (for rankings)
`;

      guides.popularModels = `
# Choosing a Model

Model ids on OpenRouter change often. Call openrouter_models for the list
OpenRouter serves right now, with context length, price and tool support,
or browse https://openrouter.ai/models.
`;

      // Environment-specific examples
      if (environment === "nodejs" || environment === "all") {
        guides.nodejs = `
# Node.js Integration

## Basic Implementation

\`\`\`typescript
// openrouter.ts
interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface OpenRouterResponse {
  content: string;
  model: string;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number };
}

export async function chat(
  messages: ChatMessage[],
  model = 'anthropic/claude-haiku-5.5',
  options: { maxTokens?: number; temperature?: number } = {}
): Promise<OpenRouterResponse> {
  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': \`Bearer \${process.env.OPENROUTER_API_KEY}\`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://your-site.com',
      'X-Title': 'Your App',
    },
    body: JSON.stringify({
      model,
      messages,
      max_tokens: options.maxTokens || 1024,
      temperature: options.temperature || 0.7,
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(\`OpenRouter error: \${response.status} - \${error}\`);
  }

  const data = await response.json();
  return {
    content: data.choices[0]?.message?.content || '',
    model: data.model,
    usage: {
      promptTokens: data.usage.prompt_tokens,
      completionTokens: data.usage.completion_tokens,
      totalTokens: data.usage.total_tokens,
    },
  };
}

// Usage
const result = await chat([
  { role: 'system', content: 'You are a helpful assistant.' },
  { role: 'user', content: 'Explain quantum computing' },
]);
console.log(result.content);
\`\`\`

## With Axios

\`\`\`typescript
import axios from 'axios';

const openrouter = axios.create({
  baseURL: 'https://openrouter.ai/api/v1',
  headers: {
    'Authorization': \`Bearer \${process.env.OPENROUTER_API_KEY}\`,
    'HTTP-Referer': 'https://your-site.com',
    'X-Title': 'Your App',
  },
});

export async function chat(messages: ChatMessage[], model = 'anthropic/claude-haiku-5.5') {
  const { data } = await openrouter.post('/chat/completions', {
    model,
    messages,
    max_tokens: 1024,
  });
  return data.choices[0]?.message?.content || '';
}
\`\`\`
`;
      }

      if (environment === "cloudflare-worker" || environment === "all") {
        guides.cloudflareWorker = `
# Cloudflare Worker Integration

## With Hono.js

\`\`\`typescript
// src/index.ts
import { Hono } from 'hono';

type Bindings = {
  OPENROUTER_API_KEY: string;
};

const app = new Hono<{ Bindings: Bindings }>();

app.post('/api/chat', async (c) => {
  const { messages, model = 'anthropic/claude-haiku-5.5' } = await c.req.json();

  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': \`Bearer \${c.env.OPENROUTER_API_KEY}\`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://your-worker.workers.dev',
      'X-Title': 'My Worker',
    },
    body: JSON.stringify({
      model,
      messages,
      max_tokens: 1024,
    }),
  });

  if (!response.ok) {
    return c.json({ error: 'AI request failed' }, 500);
  }

  const data = await response.json();
  return c.json({
    content: data.choices[0]?.message?.content,
    model: data.model,
  });
});

export default app;
\`\`\`

## wrangler.jsonc

\`\`\`json
{
  "name": "my-ai-worker",
  "main": "src/index.ts",
  "compatibility_date": "2024-01-01",
  "compatibility_flags": ["nodejs_compat"]
}
\`\`\`

## Set API Key as Secret

\`\`\`bash
wrangler secret put OPENROUTER_API_KEY
\`\`\`
`;
      }

      if (environment === "browser" || environment === "all") {
        guides.browser = `
# Browser Integration

⚠️ IMPORTANT: Never expose API keys in browser code!
Use a backend proxy to keep your key secure.

## Backend Proxy Pattern

\`\`\`typescript
// Backend (Express/Hono/etc)
app.post('/api/ai/chat', async (req, res) => {
  const { messages, model } = req.body;

  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': \`Bearer \${process.env.OPENROUTER_API_KEY}\`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ model, messages, max_tokens: 1024 }),
  });

  const data = await response.json();
  res.json({ content: data.choices[0]?.message?.content });
});

// Frontend
async function chat(message: string) {
  const response = await fetch('/api/ai/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'anthropic/claude-haiku-5.5',
      messages: [{ role: 'user', content: message }],
    }),
  });
  return response.json();
}
\`\`\`
`;
      }

      // Feature-specific examples
      if (feature === "streaming" || feature === "all") {
        guides.streaming = `
# Streaming Responses

## Server-Sent Events Pattern

\`\`\`typescript
// Request with streaming
const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
  method: 'POST',
  headers: {
    'Authorization': \`Bearer \${apiKey}\`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    model: 'anthropic/claude-haiku-5.5',
    messages: [{ role: 'user', content: 'Tell me a story' }],
    stream: true,  // Enable streaming
  }),
});

// Process stream
const reader = response.body?.getReader();
const decoder = new TextDecoder();

while (true) {
  const { done, value } = await reader.read();
  if (done) break;

  const chunk = decoder.decode(value);
  const lines = chunk.split('\\n').filter(line => line.startsWith('data: '));

  for (const line of lines) {
    const data = line.slice(6); // Remove 'data: '
    if (data === '[DONE]') continue;

    const parsed = JSON.parse(data);
    const content = parsed.choices[0]?.delta?.content || '';
    process.stdout.write(content); // Stream to output
  }
}
\`\`\`

## Hono Streaming Response

\`\`\`typescript
import { stream } from 'hono/streaming';

app.post('/api/chat/stream', async (c) => {
  const { messages } = await c.req.json();

  return stream(c, async (stream) => {
    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': \`Bearer \${c.env.OPENROUTER_API_KEY}\`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'anthropic/claude-haiku-5.5',
        messages,
        stream: true,
      }),
    });

    const reader = response.body?.getReader();
    const decoder = new TextDecoder();

    while (true) {
      const { done, value } = await reader?.read() || { done: true };
      if (done) break;
      await stream.write(decoder.decode(value));
    }
  });
});
\`\`\`
`;
      }

      if (feature === "function-calling" || feature === "all") {
        guides.functionCalling = `
# Function Calling (Tool Use)

Some models support function calling for structured outputs.

\`\`\`typescript
const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
  method: 'POST',
  headers: {
    'Authorization': \`Bearer \${apiKey}\`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    model: 'openai/gpt-4o',  // Supports function calling
    messages: [{ role: 'user', content: 'What is the weather in Tokyo?' }],
    tools: [
      {
        type: 'function',
        function: {
          name: 'get_weather',
          description: 'Get the current weather in a location',
          parameters: {
            type: 'object',
            properties: {
              location: { type: 'string', description: 'City name' },
              unit: { type: 'string', enum: ['celsius', 'fahrenheit'] },
            },
            required: ['location'],
          },
        },
      },
    ],
    tool_choice: 'auto',
  }),
});

const data = await response.json();
const toolCall = data.choices[0]?.message?.tool_calls?.[0];

if (toolCall) {
  const args = JSON.parse(toolCall.function.arguments);
  // Call your actual function: getWeather(args.location, args.unit)
}
\`\`\`

## Models with Function Calling Support
Call openrouter_models: each model's \`tools\` field says whether it accepts tool definitions.
`;
      }

      guides.errorHandling = `
# Error Handling

\`\`\`typescript
async function safeChat(messages: ChatMessage[], model: string) {
  try {
    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': \`Bearer \${apiKey}\`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model, messages, max_tokens: 1024 }),
    });

    if (response.status === 401) {
      throw new Error('Invalid API key');
    }
    if (response.status === 429) {
      throw new Error('Rate limited - try again later');
    }
    if (response.status === 402) {
      throw new Error('Insufficient credits');
    }
    if (!response.ok) {
      const error = await response.text();
      throw new Error(\`API error: \${response.status} - \${error}\`);
    }

    const data = await response.json();
    return data.choices[0]?.message?.content || '';
  } catch (error) {
    console.error('OpenRouter error:', error);
    throw error;
  }
}
\`\`\`

## Common Error Codes
- 401: Invalid API key
- 402: Out of credits
- 429: Rate limited
- 500: Server error (retry)
- 503: Model overloaded (retry with backoff)
`;

      guides.bestPractices = `
# Best Practices

1. **Store API key securely**
   - Use environment variables
   - Never commit to git
   - Use secrets manager in production

2. **Set reasonable max_tokens**
   - Don't set higher than needed
   - Affects cost and latency

3. **Use appropriate temperature**
   - 0.0-0.3: Factual, deterministic
   - 0.5-0.7: Balanced (default)
   - 0.8-1.0: Creative, varied

4. **Handle rate limits**
   - Implement exponential backoff
   - Cache responses when possible

5. **Choose the right model**
   - Start with a cheap model (openrouter_models sorts by price)
   - Upgrade only if quality insufficient
`;

      return createJsonResponse({
        environment,
        feature,
        guides,
        tip: "Use these code examples as templates. Replace placeholders with your actual values.",
      });
    }
  );

  // List available models (live from OpenRouter)
  server.registerTool(
    "openrouter_models",
    {
      description: `List the models OpenRouter serves right now, with context length and price.

Read live from openrouter.ai/api/v1/models (public, no API key). Filter by text in the id or name, or by a minimum context length. A null price means the model is a router whose price depends on the model it picks.`,
      inputSchema: z.object({
        search: z
          .string()
          .optional()
          .describe("Only models whose id or name contains this text (case ignored), e.g. 'claude' or 'gemini'"),
        minContextLength: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Only models with at least this many tokens of context"),
        sortBy: z
          .enum(["price", "context"])
          .optional()
          .default("price")
          .describe("price: cheapest input first; context: longest context first"),
        limit: z.number().int().min(1).max(500).optional().default(30).describe("Most models to return"),
      }),
    },
    async ({ search, minContextLength, sortBy, limit }) => {
      try {
        const res = await fetch(OPENROUTER_MODELS_URL, { signal: AbortSignal.timeout(15_000) });
        if (!res.ok) {
          throw new Error(`OpenRouter ${OPENROUTER_MODELS_URL} returned ${res.status}: ${await res.text()}`);
        }
        const body = (await res.json()) as { data: OpenRouterModel[] };
        const needle = search?.toLowerCase();
        // OpenRouter gives "-1" for routers whose price depends on the model
        // they pick: no fixed price, shown as null and sorted last.
        const perMillion = (perToken: string): number | null =>
          Number(perToken) < 0 ? null : Number(perToken) * 1_000_000;

        const models = body.data
          .filter((m) => !needle || m.id.toLowerCase().includes(needle) || m.name.toLowerCase().includes(needle))
          .filter((m) => !minContextLength || m.context_length >= minContextLength)
          .map((m) => ({
            id: m.id,
            name: m.name,
            contextLength: m.context_length,
            usdPerMillionInputTokens: perMillion(m.pricing.prompt),
            usdPerMillionOutputTokens: perMillion(m.pricing.completion),
            tools: m.supported_parameters?.includes("tools") ?? false,
          }))
          .sort((a, b) =>
            sortBy === "context"
              ? b.contextLength - a.contextLength
              : (a.usdPerMillionInputTokens ?? Infinity) - (b.usdPerMillionInputTokens ?? Infinity)
          );

        return createJsonResponse({
          source: OPENROUTER_MODELS_URL,
          matched: models.length,
          count: Math.min(models.length, limit),
          models: models.slice(0, limit),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );
}
