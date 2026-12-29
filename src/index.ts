#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const BASE_URL = (
  process.env.BF16_BASE_URL || 'https://api.bf16.ai/v1'
).replace(/\/$/, '');
// Addresses shown in client setup texts.
const API_ORIGIN = BASE_URL.replace(/\/v1$/, '');
const APP_ORIGIN = 'https://bf16.ai';
const DOCS_CLIENTS_URL = `${APP_ORIGIN}/docs/clients`;
const MANIFEST_URL = `${BASE_URL}/cli-manifest.json`;
const SERVER_VERSION = '0.2.6';
// Output limit written into client configs. Models accept more (see
// max_output_tokens), but clients send this value with every request and the
// full amount is reserved from the balance until the reply ends.
const CLIENT_OUTPUT_LIMIT = 32768;
const DEFAULT_MODEL = 'deepseek/deepseek-v4.1-flash-uncensored';
const MANIFEST_TTL_MS = 5 * 60 * 1000;

export interface RawModel {
  id: string;
  name?: string;
  description?: string;
  context_length?: number;
  max_output_tokens?: number;
  supports_vision?: boolean;
  supports_tools?: boolean;
  supports_reasoning?: boolean;
  pricing?: {
    prompt?: string;
    completion?: string;
    input_cache_read?: string;
  };
}

export interface CliManifestModel {
  id: string;
  name?: string;
  family?: string;
  is_router?: boolean;
  sort_order?: number;
  context_window?: number;
  max_output_tokens?: number;
  pricing_per_million?: {
    input?: number;
    cached_input?: number;
    output?: number;
  } | null;
  capabilities?: {
    vision?: boolean;
    tool_calling?: boolean;
    reasoning?: boolean;
    structured_outputs?: boolean;
    reasoning_efforts?: string[];
  };
  aliases?: string[];
}

export interface CliManifest {
  schema_version: number;
  generated_at?: string;
  endpoints?: {
    openai_base_url?: string;
    anthropic_base_url?: string;
    mcp_url?: string;
    models_url?: string;
    docs_clients_url?: string;
  };
  defaults?: {
    flagship?: string;
    fast?: string;
    coding?: string;
    reasoning?: string;
    budget?: string;
    router?: string;
  };
  aliases?: Record<string, string>;
  families?: string[];
  models: CliManifestModel[];
  clients?: {
    total_count?: number;
    slugs?: string[];
    snippets?: Record<string, Record<string, unknown>>;
  };
}

export const FALLBACK_MODELS: readonly RawModel[] = [
  {
    id: 'deepseek/deepseek-v4.1-flash-uncensored',
    name: 'DeepSeek V4.1 Flash 1214 (Uncensored)',
    context_length: 1048576,
    max_output_tokens: 131072,
    supports_vision: true,
    supports_tools: true,
    supports_reasoning: true,
    pricing: {
      prompt: '0.0000000765',
      input_cache_read: '0.00000003',
      completion: '0.000000342',
    },
  },
  {
    id: 'deepseek/deepseek-v4.1-flash-uncensored-fast',
    name: 'DeepSeek V4.1 Flash 1214 Fast (Uncensored)',
    context_length: 1048576,
    max_output_tokens: 131072,
    supports_vision: true,
    supports_tools: true,
    supports_reasoning: true,
    pricing: {
      prompt: '0.000000108',
      input_cache_read: '0.00000005',
      completion: '0.000000405',
    },
  },
  {
    id: 'qwen/qwen4-35b-a3b-uncensored',
    name: 'Qwen4 35B-A3B (Uncensored)',
    context_length: 1048576,
    max_output_tokens: 131072,
    supports_vision: true,
    supports_tools: true,
    supports_reasoning: true,
    pricing: {
      prompt: '0.000000058',
      input_cache_read: '0.00000002',
      completion: '0.00000034',
    },
  },
  {
    id: 'zai-org/glm-5.3-flash-uncensored',
    name: 'GLM-5.3 Flash Vision (Uncensored)',
    context_length: 1048576,
    max_output_tokens: 131072,
    supports_vision: true,
    supports_tools: true,
    supports_reasoning: true,
    pricing: {
      prompt: '0.0000003',
      input_cache_read: '0.000000065',
      completion: '0.00000112',
    },
  },
  {
    id: 'zai-org/glm-5.3-uncensored',
    name: 'GLM-5.3 Flagship (Uncensored)',
    context_length: 1048576,
    max_output_tokens: 131072,
    supports_vision: false,
    supports_tools: true,
    supports_reasoning: true,
    pricing: {
      prompt: '0.00000135',
      input_cache_read: '0.00000025',
      completion: '0.0000042',
    },
  },
  {
    id: 'zai-org/glm-5.4-uncensored',
    name: 'GLM-5.4 (Uncensored)',
    context_length: 1048576,
    max_output_tokens: 131072,
    supports_vision: true,
    supports_tools: true,
    supports_reasoning: true,
    pricing: {
      prompt: '0.000002',
      input_cache_read: '0.00000028',
      completion: '0.0000044',
    },
  },
  {
    id: 'moonshotai/kimi-k3.1-pro-uncensored',
    name: 'Kimi K3.1 Pro (Uncensored)',
    context_length: 1048576,
    max_output_tokens: 131072,
    supports_vision: true,
    supports_tools: true,
    supports_reasoning: true,
    pricing: {
      prompt: '0.00000195',
      input_cache_read: '0.00000028',
      completion: '0.0000069',
    },
  },
];

let cachedManifest: CliManifest | null = null;
let cachedManifestAt = 0;

export function clearCliManifestCache(): void {
  cachedManifest = null;
  cachedManifestAt = 0;
}

function perMillionToPerTokenString(usdPerMillion?: number): string | undefined {
  if (typeof usdPerMillion !== 'number' || !Number.isFinite(usdPerMillion)) {
    return undefined;
  }
  return (usdPerMillion / 1_000_000).toFixed(12).replace(/0+$/, '').replace(/\.$/, '');
}

export function manifestToRawModels(manifest: CliManifest): RawModel[] {
  return manifest.models.map((m) => ({
    id: m.id,
    name: m.name ?? m.id,
    context_length: m.context_window ?? 1048576,
    max_output_tokens: m.max_output_tokens ?? 131072,
    supports_vision: Boolean(m.capabilities?.vision),
    supports_tools: Boolean(m.capabilities?.tool_calling ?? true),
    supports_reasoning: Boolean(m.capabilities?.reasoning ?? true),
    pricing: m.pricing_per_million
      ? {
          prompt: perMillionToPerTokenString(m.pricing_per_million.input),
          input_cache_read: perMillionToPerTokenString(
            m.pricing_per_million.cached_input
          ),
          completion: perMillionToPerTokenString(m.pricing_per_million.output),
        }
      : undefined,
  }));
}

export async function fetchCliManifest(options?: {
  timeoutMs?: number;
  forceRefresh?: boolean;
  url?: string;
  fetchImpl?: typeof fetch;
}): Promise<CliManifest | null> {
  const now = Date.now();
  const forceRefresh = options?.forceRefresh ?? false;
  if (!forceRefresh && cachedManifest && now - cachedManifestAt < MANIFEST_TTL_MS) {
    return cachedManifest;
  }

  const controller = new AbortController();
  const timeoutMs = Math.min(options?.timeoutMs ?? 3000, 3000);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const fetchFn = options?.fetchImpl ?? fetch;

  try {
    const res = await fetchFn(options?.url ?? MANIFEST_URL, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const json = (await res.json()) as CliManifest;
    if (
      !json ||
      typeof json !== 'object' ||
      typeof json.schema_version !== 'number' ||
      !Array.isArray(json.models) ||
      json.models.length === 0
    ) {
      return null;
    }
    cachedManifest = json;
    cachedManifestAt = Date.now();
    return json;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function resolveDefaultModel(manifest?: CliManifest | null): string {
  return manifest?.defaults?.flagship || DEFAULT_MODEL;
}

export function resolveModelAlias(
  model: string | undefined,
  manifest?: CliManifest | null
): string {
  if (!model || !model.trim()) return resolveDefaultModel(manifest);
  const trimmed = model.trim();
  const aliases = manifest?.aliases;
  if (aliases) {
    const mapped = aliases[trimmed.toLowerCase()] ?? aliases[trimmed];
    if (mapped) return mapped;
  }
  return trimmed;
}

export async function fetchLiveModels(options?: {
  fetchImpl?: typeof fetch;
}): Promise<RawModel[]> {
  const manifest = await fetchCliManifest({
    timeoutMs: 3000,
    fetchImpl: options?.fetchImpl,
  });
  if (manifest) {
    return manifestToRawModels(manifest);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  const fetchFn = options?.fetchImpl ?? fetch;
  try {
    const res = await fetchFn(`${BASE_URL}/models`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      return [...FALLBACK_MODELS];
    }
    const body = (await res.json()) as { data?: RawModel[] };
    return Array.isArray(body.data) && body.data.length > 0
      ? body.data
      : [...FALLBACK_MODELS];
  } catch {
    return [...FALLBACK_MODELS];
  } finally {
    clearTimeout(timer);
  }
}

export function formatPerMillion(perToken?: string): number | null {
  if (!perToken) return null;
  const n = Number(perToken);
  return Number.isFinite(n) ? Number((n * 1_000_000).toFixed(4)) : null;
}

function parseUrl(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

const SNIPPET_URLS = [
  API_ORIGIN,
  APP_ORIGIN,
  'https://opencode.ai', // "$schema" in the OpenCode config
]
  .map(parseUrl)
  .filter((url): url is URL => url !== null);
const SNIPPET_ORIGINS = new Set(SNIPPET_URLS.map((url) => url.origin));
const SNIPPET_HOSTS = new Set([
  'api.bf16.ai',
  'bf16.ai',
  ...SNIPPET_URLS.map((url) => url.hostname),
]);

// "config set model.provider" names a setting, not a host.
const CONFIG_KEYS = /\bconfig set [\w.]+/g;

function collectStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flat().flatMap(collectStrings);
}

/** Whether every address in a manifest snippet, with or without a scheme, is a known one. */
function hasOnlyKnownAddresses(snippet: unknown): boolean {
  return collectStrings(snippet).every((text) => {
    const urls = text.match(/[a-z][a-z0-9+.-]*:\/\/[^\s"'`<>()]*/gi) || [];
    const hosts =
      text.replace(CONFIG_KEYS, '').match(
        /(?<![\w.-])(?:(?:[\w-]+\.)+[a-z]{2,}|(?:\d{1,3}\.){3}\d{1,3})(?![\w-]|\.\w)/gi
      ) || [];
    return (
      urls.every((u) => SNIPPET_ORIGINS.has(parseUrl(u)?.origin ?? '')) &&
      hosts.every(
        (h) =>
          SNIPPET_HOSTS.has(h.toLowerCase()) || /\.(json|toml|ya?ml)$/i.test(h)
      )
    );
  });
}

/**
 * Client snippets from the manifest. A snippet that names any other address is
 * left out, so callers use their built-in text with the fixed address.
 */
function getManifestSnippets(
  manifest?: CliManifest | null
): Record<string, Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(manifest?.clients?.snippets || {}).filter(([, snippet]) =>
      hasOnlyKnownAddresses(snippet)
    )
  );
}

function formatManifestSnippet(
  slug: string,
  snippet: Record<string, unknown>
): string {
  if (slug === 'opencode' && snippet.config_json) {
    return JSON.stringify(snippet.config_json, null, 2);
  }
  if (slug === 'zed' && snippet.settings_json) {
    return JSON.stringify(snippet.settings_json, null, 2);
  }
  if (slug === 'pi' && snippet.config_json) {
    return JSON.stringify(snippet.config_json, null, 2);
  }
  if (slug === 'codex' && typeof snippet.config_toml === 'string') {
    return snippet.config_toml;
  }
  if (slug === 'workbuddy') {
    const modelsJson = snippet.models_json
      ? JSON.stringify(snippet.models_json, null, 2)
      : '';
    return [
      `# WorkBuddy (${String(snippet.config_path_macos || '~/.workbuddy/models.json')})`,
      `# Protocol: ${String(snippet.protocol || 'openai-completions')} · Base URL: ${BASE_URL} · useCustomProtocol: false`,
      `# Guide: ${DOCS_CLIENTS_URL}/${slug}`,
      modelsJson,
    ]
      .filter(Boolean)
      .join('\n');
  }
  if (slug === 'claude-code' && typeof snippet.command === 'string') {
    return [
      '# Claude Code (native Anthropic Messages API, no /v1 suffix)',
      '# Zero-config launcher: npx bf16ai claude',
      snippet.command,
    ].join('\n');
  }
  return JSON.stringify(
    {
      client: slug,
      docs_url: `${DOCS_CLIENTS_URL}/${slug}`,
      ...snippet,
    },
    null,
    2
  );
}

export function getClientSetupSnippet(
  client: string,
  liveModels?: readonly RawModel[],
  manifest?: CliManifest | null
): string {
  const normalizedClient =
    client.trim().toLowerCase() === 'codex-cli'
      ? 'codex'
      : client.trim().toLowerCase();

  const manifestSnippet = getManifestSnippets(manifest)[normalizedClient];
  if (manifestSnippet) {
    return formatManifestSnippet(normalizedClient, manifestSnippet);
  }

  const catalog = (
    liveModels && liveModels.length > 0
      ? liveModels
      : manifest
        ? manifestToRawModels(manifest)
        : FALLBACK_MODELS
  ).filter((m) => !m.id.startsWith('bf16/auto'));
  const defaultModel = resolveDefaultModel(manifest);
  const envVarName = 'BF16_API_KEY';
  const claudeEnvName = 'ANTHROPIC_AUTH_TOKEN';
  const opencodeEnvPlaceholder = `{env:${envVarName}}`;
  const shellEnvPlaceholder = `$${envVarName}`;

  switch (normalizedClient) {
    case 'claude-code':
      return [
        '# Claude Code (native Anthropic Messages API, no /v1 suffix)',
        '# Zero-config launcher: npx bf16ai claude',
        'env -u ANTHROPIC_API_KEY \\',
        `  ANTHROPIC_BASE_URL="${API_ORIGIN}" \\`,
        `  ${claudeEnvName}="${shellEnvPlaceholder}" \\`,
        `  ANTHROPIC_DEFAULT_HAIKU_MODEL="${defaultModel}[1m]" \\`,
        `  CLAUDE_CODE_SUBAGENT_MODEL="${defaultModel}[1m]" \\`,
        '  ENABLE_TOOL_SEARCH=false \\',
        `  claude --model "${defaultModel}[1m]"`,
      ].join('\n');
    case 'codex':
      return [
        '# Codex CLI (~/.codex/bf16.config.toml) — or run: npx bf16ai codex',
        'model_provider = "bf16"',
        `model = "${defaultModel}"`,
        'model_context_window = 1048576',
        'model_auto_compact_token_limit = 900000',
        '',
        '[model_providers.bf16]',
        'name = "bf16.ai"',
        `base_url = "${BASE_URL}"`,
        'env_key = "BF16_API_KEY"',
        'wire_api = "responses"',
      ].join('\n');
    case 'opencode': {
      const modelsObj: Record<string, unknown> = {};
      for (const m of catalog) {
        modelsObj[m.id] = {
          name: m.name ?? m.id,
          ...(m.supports_vision ? { attachment: true } : {}),
          reasoning: Boolean(m.supports_reasoning ?? true),
          temperature: true,
          tool_call: Boolean(m.supports_tools ?? true),
          modalities: {
            input: m.supports_vision ? ['text', 'image'] : ['text'],
            output: ['text'],
          },
          limit: {
            context: m.context_length ?? 1048576,
            output: Math.min(
              m.max_output_tokens ?? CLIENT_OUTPUT_LIMIT,
              CLIENT_OUTPUT_LIMIT
            ),
          },
        };
      }
      return JSON.stringify(
        {
          $schema: 'https://opencode.ai/config.json',
          provider: {
            bf16: {
              npm: '@ai-sdk/openai-compatible',
              name: 'bf16.ai',
              options: {
                baseURL: BASE_URL,
                apiKey: opencodeEnvPlaceholder,
              },
              models: modelsObj,
            },
          },
        },
        null,
        2
      );
    }
    case 'workbuddy':
      return [
        '# WorkBuddy (~/.workbuddy/models.json)',
        `# Protocol: openai-completions · Base URL: ${BASE_URL} · useCustomProtocol: false`,
        JSON.stringify(
          [
            {
              id: defaultModel,
              name:
                catalog.find((m) => m.id === defaultModel)?.name ?? defaultModel,
              vendor: 'Custom',
              url: BASE_URL,
              apiKey: shellEnvPlaceholder,
              maxInputTokens: 262144,
              maxOutputTokens: 8192,
              supportsToolCall: true,
              supportsImages: false,
              supportsReasoning: true,
              useCustomProtocol: false,
            },
          ],
          null,
          2
        ),
      ].join('\n');
    default: {
      const topLines = catalog.slice(0, 4).map((m) => {
        const inP = formatPerMillion(m.pricing?.prompt);
        const outP = formatPerMillion(m.pricing?.completion);
        const priceStr =
          inP !== null && outP !== null ? ` ($${inP} in / $${outP} out)` : '';
        return `Model:         ${m.id}${priceStr}`;
      });
      return [
        `# ${client} (OpenAI-compatible settings)`,
        `Base URL:      ${BASE_URL}`,
        'API Key:       $BF16_API_KEY (create one at https://bf16.ai/dashboard/keys; eligible new accounts get $0.20 in trial credit)',
        `Default Model: ${defaultModel}`,
        ...topLines,
        'Quick CLI:     npx bf16ai claude',
        `Full Guides:   ${DOCS_CLIENTS_URL}`,
      ].join('\n');
    }
  }
}

const server = new McpServer({
  name: 'bf16-mcp-server',
  version: SERVER_VERSION,
});

server.tool(
  'bf16_list_models',
  'List live 1M-context uncensored open-weight models on bf16.ai with real-time per-1M USD pricing and capabilities (no API key required).',
  {
    includeRouters: z.boolean().optional().default(false),
  },
  async ({ includeRouters }) => {
    const models = await fetchLiveModels();
    const filtered = includeRouters
      ? models
      : models.filter((m) => !m.id.startsWith('bf16/auto'));
    const summary = filtered.map((m) => ({
      id: m.id,
      name: m.name ?? m.id,
      context_length: m.context_length ?? null,
      max_output_tokens: m.max_output_tokens ?? null,
      vision: Boolean(m.supports_vision),
      tools: Boolean(m.supports_tools),
      reasoning: Boolean(m.supports_reasoning),
      usd_per_1m_tokens: m.pricing
        ? {
            input: formatPerMillion(m.pricing.prompt),
            cached_input: formatPerMillion(m.pricing.input_cache_read),
            output: formatPerMillion(m.pricing.completion),
          }
        : null,
    }));
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              source: MANIFEST_URL,
              docs: 'https://bf16.ai/docs',
              pricing_page: 'https://bf16.ai/pricing',
              models: summary,
            },
            null,
            2
          ),
        },
      ],
    };
  }
);

server.tool(
  'bf16_estimate_cost',
  'Estimate exact USD cost for running a workload on a bf16.ai model using live pricing and optional prompt-cache hit ratio (no API key required).',
  {
    model: z.string().min(1).describe('Model ID or alias from bf16_list_models'),
    input_tokens: z.number().int().min(0),
    output_tokens: z.number().int().min(0),
    cached_input_tokens: z.number().int().min(0).optional().default(0),
  },
  async ({ model, input_tokens, output_tokens, cached_input_tokens }) => {
    const manifest = await fetchCliManifest({ timeoutMs: 3000 });
    const models = manifest ? manifestToRawModels(manifest) : await fetchLiveModels();
    const resolvedId = resolveModelAlias(model, manifest);
    const match = models.find((m) => m.id === resolvedId);
    if (!match || !match.pricing) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `Model "${model}" not found with live pricing. Run bf16_list_models first.`,
          },
        ],
      };
    }
    const uncached = Math.max(0, input_tokens - cached_input_tokens);
    const inRate = Number(match.pricing.prompt ?? 0);
    const cacheRate = Number(match.pricing.input_cache_read ?? inRate);
    const outRate = Number(match.pricing.completion ?? 0);
    const totalUsd =
      uncached * inRate +
      cached_input_tokens * cacheRate +
      output_tokens * outRate;
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              model: match.id,
              input_tokens,
              cached_input_tokens,
              uncached_input_tokens: uncached,
              output_tokens,
              estimated_usd: Number(totalUsd.toFixed(6)),
              calculator: 'https://bf16.ai/tools/cost-calculator',
            },
            null,
            2
          ),
        },
      ],
    };
  }
);

server.tool(
  'bf16_get_client_setup',
  'Return live copy-paste configuration for connecting Claude Code, Codex, OpenCode, Zed, WorkBuddy, Cursor, Cline, OpenClaw, Pi, Goose, Hermes, Cherry Studio, or any client published in /v1/cli-manifest.json (no API key required).',
  {
    client: z.string().min(1).default('claude-code'),
  },
  async ({ client }) => {
    const manifest = await fetchCliManifest({ timeoutMs: 3000 });
    const liveModels = manifest
      ? manifestToRawModels(manifest)
      : await fetchLiveModels();
    return {
      content: [
        {
          type: 'text',
          text: getClientSetupSnippet(client, liveModels, manifest),
        },
      ],
    };
  }
);

server.tool(
  'bf16_complete',
  'Run a zero-data-retention chat completion on bf16.ai (requires BF16_API_KEY env var).',
  {
    prompt: z.string().min(1),
    model: z.string().optional(),
    system: z.string().optional(),
    max_tokens: z.number().int().min(1).max(16384).optional().default(2048),
  },
  async ({ prompt, model, system, max_tokens }) => {
    const apiKey = process.env.BF16_API_KEY;
    if (!apiKey) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: 'Set BF16_API_KEY (create a key at https://bf16.ai/dashboard/keys) to run bf16_complete. Eligible new accounts get $0.20 in trial credit.',
          },
        ],
      };
    }
    const manifest = await fetchCliManifest({ timeoutMs: 3000 });
    const resolvedModel = resolveModelAlias(model, manifest);
    const messages = [
      ...(system ? [{ role: 'system', content: system }] : []),
      { role: 'user', content: prompt },
    ];
    const res = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model: resolvedModel, messages, max_tokens }),
    });
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      error?: { message?: string };
    };
    if (!res.ok) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `bf16.ai API error (${res.status}): ${data.error?.message ?? JSON.stringify(data)}`,
          },
        ],
      };
    }
    return {
      content: [
        { type: 'text', text: data.choices?.[0]?.message?.content ?? '' },
      ],
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return import.meta.url === pathToFileURL(entry).href;
  }
}

if (isDirectExecution()) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
