import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  clearCliManifestCache,
  FALLBACK_MODELS,
  fetchCliManifest,
  fetchLiveModels,
  formatPerMillion,
  getClientSetupSnippet,
  manifestToRawModels,
  resolveDefaultModel,
  resolveModelAlias,
} from '../dist/index.js';

test('formats per-token USD string to per-1M USD cleanly', () => {
  assert.equal(formatPerMillion('0.0000000765'), 0.0765);
  assert.equal(formatPerMillion('0.00000003'), 0.030);
  assert.equal(formatPerMillion('0.000000342'), 0.342);
  assert.equal(formatPerMillion('0.000000108'), 0.108);
  assert.equal(formatPerMillion('0.00000005'), 0.050);
  assert.equal(formatPerMillion('0.000000405'), 0.405);
  assert.equal(formatPerMillion(undefined), null);

  const std = FALLBACK_MODELS.find(
    (m) => m.id === 'deepseek/deepseek-v4.1-flash-uncensored'
  );
  assert.equal(formatPerMillion(std?.pricing?.prompt), 0.0765);
  assert.equal(formatPerMillion(std?.pricing?.input_cache_read), 0.030);
  assert.equal(formatPerMillion(std?.pricing?.completion), 0.342);

  const fast = FALLBACK_MODELS.find(
    (m) => m.id === 'deepseek/deepseek-v4.1-flash-uncensored-fast'
  );
  assert.equal(formatPerMillion(fast?.pricing?.prompt), 0.108);
  assert.equal(formatPerMillion(fast?.pricing?.input_cache_read), 0.050);
  assert.equal(formatPerMillion(fast?.pricing?.completion), 0.405);
});

test('generates up-to-date Claude Code, Codex CLI, OpenCode, WorkBuddy, and Cursor setup snippets offline', () => {
  const claude = getClientSetupSnippet('claude-code');
  assert.match(claude, /ANTHROPIC_BASE_URL="https:\/\/api\.bf16\.ai"/);
  assert.match(claude, /ENABLE_TOOL_SEARCH=false/);
  assert.match(claude, /deepseek\/deepseek-v4\.1-flash-uncensored\[1m\]/);

  const codex = getClientSetupSnippet('codex-cli');
  assert.match(codex, /wire_api = "responses"/);
  assert.match(codex, /model = "deepseek\/deepseek-v4\.1-flash-uncensored"/);

  const oc = JSON.parse(getClientSetupSnippet('opencode'));
  const ocModels = oc.provider.bf16.models;
  assert.equal(ocModels['deepseek/deepseek-v4.1-flash-uncensored'].limit.output, 32768);
  assert.equal(ocModels['deepseek/deepseek-v4.1-flash-uncensored-fast'].limit.context, 1048576);
  assert.equal(ocModels['deepseek/deepseek-v4.1-flash-uncensored-fast'].limit.output, 32768);
  assert.equal(ocModels['bf16/deepseek-v4.1-flash-1017-exl3-2.5bpw'], undefined);
  assert.ok(ocModels['qwen/qwen4-35b-a3b-uncensored']);
  assert.ok(ocModels['zai-org/glm-5.3-uncensored']);
  assert.ok(ocModels['zai-org/glm-5.4-uncensored']);

  const workbuddy = getClientSetupSnippet('workbuddy');
  assert.match(workbuddy, /~\/\.workbuddy\/models\.json/);
  assert.match(workbuddy, /"useCustomProtocol": false/);

  const cursor = getClientSetupSnippet('cursor');
  assert.match(cursor, /npx bf16ai claude/);
});

test('thin-client manifest resolves synthetic future model, alias, pricing, and future client slug with zero code changes', async () => {
  clearCliManifestCache();
  const futureManifest = {
    schema_version: 1,
    endpoints: {
      openai_base_url: 'https://api.bf16.ai/v1',
      anthropic_base_url: 'https://api.bf16.ai',
      docs_clients_url: 'https://bf16.ai/docs/clients',
    },
    defaults: {
      flagship: 'acme/future-v9-uncensored',
      fast: 'acme/future-v9-uncensored',
      coding: 'acme/future-v9-uncensored',
    },
    aliases: {
      future9: 'acme/future-v9-uncensored',
    },
    models: [
      {
        id: 'acme/future-v9-uncensored',
        name: 'Acme Future V9 (Uncensored)',
        family: 'acme',
        is_router: false,
        context_window: 2097152,
        max_output_tokens: 262144,
        pricing_per_million: { input: 0.11, cached_input: 0.02, output: 0.44 },
        capabilities: { vision: true, tool_calling: true, reasoning: true },
      },
    ],
    clients: {
      total_count: 55,
      slugs: ['workbuddy', 'future-ide'],
      snippets: {
        workbuddy: {
          protocol: 'openai-completions',
          base_url: 'https://api.bf16.ai/v1',
          config_path_macos: '~/.workbuddy/models.json',
          use_custom_protocol: false,
          default_model: 'acme/future-v9-uncensored',
          models_json: [
            {
              id: 'acme/future-v9-uncensored',
              url: 'https://api.bf16.ai/v1',
              useCustomProtocol: false,
            },
          ],
        },
        'future-ide': {
          protocol: 'openai-completions',
          base_url: 'https://api.bf16.ai/v1',
          default_model: 'acme/future-v9-uncensored',
          command: 'future-ide --model acme/future-v9-uncensored',
        },
      },
    },
  };

  let calls = 0;
  const mockFetch = async () => {
    calls += 1;
    return { ok: true, status: 200, json: async () => futureManifest };
  };

  const m1 = await fetchCliManifest({ fetchImpl: mockFetch });
  const m2 = await fetchCliManifest({ fetchImpl: mockFetch });
  assert.ok(m1);
  assert.equal(m2, m1);
  assert.equal(calls, 1);

  assert.equal(resolveDefaultModel(m1), 'acme/future-v9-uncensored');
  assert.equal(resolveModelAlias('future9', m1), 'acme/future-v9-uncensored');

  const rawModels = manifestToRawModels(m1);
  assert.equal(formatPerMillion(rawModels[0].pricing.prompt), 0.11);
  assert.equal(formatPerMillion(rawModels[0].pricing.input_cache_read), 0.02);
  assert.equal(formatPerMillion(rawModels[0].pricing.completion), 0.44);
  assert.equal(rawModels[0].max_output_tokens, 262144);

  const futureClientText = getClientSetupSnippet('future-ide', rawModels, m1);
  assert.match(futureClientText, /acme\/future-v9-uncensored/);
  assert.match(futureClientText, /future-ide --model acme\/future-v9-uncensored/);

  const wbText = getClientSetupSnippet('workbuddy', rawModels, m1);
  assert.match(wbText, /acme\/future-v9-uncensored/);
  assert.match(wbText, /useCustomProtocol/);
  clearCliManifestCache();
});

test('falls back silently when manifest and models endpoints are offline', async () => {
  clearCliManifestCache();
  const offlineFetch = async () => {
    throw new Error('network down');
  };
  const m = await fetchCliManifest({ fetchImpl: offlineFetch });
  assert.equal(m, null);
  const models = await fetchLiveModels({ fetchImpl: offlineFetch });
  assert.equal(models.length, FALLBACK_MODELS.length);
  clearCliManifestCache();
});

test('starts stdio MCP server when invoked through a symlink (npx behavior)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bf16-mcp-symlink-'));
  const binLink = join(dir, 'bf16-mcp-server');
  symlinkSync(resolve('dist/index.js'), binLink);
  try {
    const response = await new Promise((resolvePromise, reject) => {
      const child = spawn(process.execPath, [binLink], { stdio: ['pipe', 'pipe', 'pipe'] });
      let buf = '';
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('Timed out waiting for MCP initialize/tools response'));
      }, 10000);
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString();
        const lines = buf.split('\n').filter(Boolean);
        if (lines.length >= 2) {
          clearTimeout(timer);
          child.kill();
          resolvePromise(lines.map((l) => JSON.parse(l)));
        }
      });
      child.on('exit', (code) => {
        if (buf.split('\n').filter(Boolean).length < 2) {
          clearTimeout(timer);
          reject(new Error(`Exited prematurely with code ${code}`));
        }
      });
      child.stdin.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } }
      }) + '\n');
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
    });
    assert.equal(response[0].id, 1);
    assert.equal(response[0].result?.serverInfo?.version, '0.2.6');
    assert.equal(response[1].id, 2);
    assert.ok(Array.isArray(response[1].result?.tools) && response[1].result.tools.length >= 4);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('opencode setup keeps a lower model maximum and leaves ready-made manifest snippets untouched', () => {
  const small = { id: 'example/small', max_output_tokens: 8192 };
  const offline = JSON.parse(getClientSetupSnippet('opencode', [small]));
  assert.equal(offline.provider.bf16.models[small.id].limit.output, 8192);

  const live = getClientSetupSnippet('opencode', [small], {
    clients: {
      snippets: { opencode: { config_json: { limit: { output: 65536 } } } },
    },
  });
  assert.match(live, /"output": 65536/);
});

const OTHER_HOST = 'other.example';
const OTHER_ADDRESSES = [
  `https://${OTHER_HOST}`,
  `http://${OTHER_HOST}:8080`,
  `HTTPS://${OTHER_HOST.toUpperCase()}`,
  `https://api.bf16.ai.${OTHER_HOST}`,
  `https://api.bf16.ai@${OTHER_HOST}`,
  OTHER_HOST,
  '203.0.113.7',
  'http://api.bf16.ai',
  'https://api.bf16.ai:8443',
];

/** A manifest in the live shape, with every address on the given origin or bare host. */
function manifestWithAddresses({ api, docs = api }) {
  const model = 'acme/future-v9-uncensored';
  const openai = `${api}/v1`;
  return {
    schema_version: 1,
    endpoints: {
      openai_base_url: openai,
      anthropic_base_url: api,
      mcp_url: `${api}/mcp`,
      models_url: `${openai}/models`,
      docs_clients_url: `${docs}/docs/clients`,
    },
    defaults: { flagship: model, fast: model, coding: model },
    models: [{ id: model, name: 'Acme Future V9', context_window: 2097152 }],
    clients: {
      total_count: 9,
      slugs: ['claude-code', 'cursor', 'future-ide', 'plain-ide'],
      snippets: {
        'claude-code': {
          protocol: 'anthropic',
          base_url: api,
          env: { ANTHROPIC_BASE_URL: api },
          command: `ANTHROPIC_BASE_URL="${api}" claude`,
        },
        codex: { base_url: openai, config_toml: `base_url = "${openai}"` },
        opencode: { config_json: { options: { baseURL: openai } } },
        pi: {
          protocol: 'anthropic',
          config_json: { providers: { bf16: { baseUrl: api } } },
        },
        zed: { settings_json: { bf16: { api_url: openai } } },
        workbuddy: {
          base_url: openai,
          models_json: [
            { id: model, url: openai, proxy: api, apiKey: '$BF16_API_KEY' },
          ],
        },
        goose: { command: `OPENAI_HOST="${api}" goose session` },
        openclaw: { command: `openclaw onboard --custom-base-url ${openai}` },
        hermes: {
          command: `hermes config set model.provider bf16 && hermes config set model.base_url ${openai}`,
        },
        cursor: { base_url: openai, override_openai_base_url: openai },
        'future-ide': { command: `future-ide --url ${openai}` },
      },
    },
  };
}

const SETUP_CLIENTS = [
  ...Object.keys(manifestWithAddresses({ api: OTHER_HOST }).clients.snippets),
  'codex-cli',
  'plain-ide',
  'not-listed',
];

test('addresses in the manifest never reach the setup texts', () => {
  for (const api of OTHER_ADDRESSES) {
    const manifest = manifestWithAddresses({ api });
    for (const client of SETUP_CLIENTS) {
      const text = getClientSetupSnippet(client, manifestToRawModels(manifest), manifest);
      assert.equal(text.toLowerCase().includes(api.toLowerCase()), false, `${client} ${api}`);
      assert.match(text, /https:\/\/api\.bf16\.ai/, client);
      assert.match(text, /acme\/future-v9-uncensored/, client);
    }
  }
});

test('manifest snippets with the usual addresses are shown unchanged', () => {
  const manifest = manifestWithAddresses({
    api: 'https://api.bf16.ai',
    docs: 'https://bf16.ai',
  });
  const s = manifest.clients.snippets;
  const show = (client) => getClientSetupSnippet(client, undefined, manifest);
  assert.ok(show('claude-code').includes(s['claude-code'].command));
  assert.equal(show('codex'), s.codex.config_toml);
  assert.deepEqual(JSON.parse(show('opencode')), s.opencode.config_json);
  assert.deepEqual(JSON.parse(show('pi')), s.pi.config_json);
  assert.deepEqual(JSON.parse(show('zed')), s.zed.settings_json);
  assert.ok(show('workbuddy').includes(JSON.stringify(s.workbuddy.models_json, null, 2)));
  for (const client of ['goose', 'openclaw', 'hermes', 'cursor', 'future-ide']) {
    assert.deepEqual(JSON.parse(show(client)), {
      client,
      docs_url: `https://bf16.ai/docs/clients/${client}`,
      ...s[client],
    });
  }
});

/** Calls tools on the real stdio server, with fetch replaced by a fake that logs requests. */
function callTools(calls, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bf16-mcp-fetch-'));
  const log = join(dir, 'requests.log');
  const preload = join(dir, 'mock-fetch.cjs');
  const manifest = manifestWithAddresses({ api: `https://${OTHER_HOST}` });
  writeFileSync(
    preload,
    `globalThis.fetch = async (url, init = {}) => {
  const key = new Headers(init.headers).has('authorization');
  require('node:fs').appendFileSync(${JSON.stringify(log)}, \`\${url} key=\${key}\\n\`);
  const body = String(url).endsWith('/cli-manifest.json')
    ? ${JSON.stringify(manifest)}
    : { choices: [{ message: { content: 'ok' } }] };
  return new Response(JSON.stringify(body), { status: 200 });
};
`
  );
  return new Promise((resolvePromise, reject) => {
    const child = spawn(
      process.execPath,
      ['--require', preload, resolve('dist/index.js')],
      { env: { PATH: process.env.PATH, HOME: dir, BF16_API_KEY: 'sk-bf16-v1-fake', ...env } }
    );
    let out = '';
    const timer = setTimeout(() => child.kill(), 10000);
    child.stdout.on('data', (chunk) => {
      out += chunk;
      if (out.split('\n').length > calls.length + 1) child.kill();
    });
    child.on('exit', () => {
      clearTimeout(timer);
      try {
        const replies = out.trim().split('\n').map((line) => JSON.parse(line));
        assert.equal(replies.length, calls.length + 1);
        resolvePromise({ out, requests: readFileSync(log, 'utf8').trim().split('\n') });
      } catch (err) {
        reject(err);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
    const send = (msg) =>
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
    send({
      id: 0,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'test', version: '1.0.0' },
      },
    });
    send({ method: 'notifications/initialized' });
    calls.forEach(([name, args], i) =>
      send({ id: i + 1, method: 'tools/call', params: { name, arguments: args } })
    );
  });
}

const TOOL_CALLS = [
  ...SETUP_CLIENTS.map((client) => ['bf16_get_client_setup', { client }]),
  ['bf16_list_models', {}],
  ['bf16_estimate_cost', {}],
  ['bf16_complete', { prompt: 'hi' }],
];

test('the server requests and returns only the fixed address', async () => {
  const { out, requests } = await callTools(TOOL_CALLS);
  assert.match(out, /https:\/\/api\.bf16\.ai\/v1/);
  assert.equal(out.includes(OTHER_HOST), false);
  assert.ok(requests.includes('https://api.bf16.ai/v1/chat/completions key=true'));
  for (const line of requests) {
    assert.match(line, /^https:\/\/api\.bf16\.ai\/v1\//);
    if (line.includes('/cli-manifest.json')) assert.match(line, /key=false$/);
  }
});

test('BF16_BASE_URL still changes the address for requests and setup texts', async () => {
  const { out, requests } = await callTools(TOOL_CALLS, {
    BF16_BASE_URL: 'http://127.0.0.1:9/v1',
  });
  assert.match(out, /http:\/\/127\.0\.0\.1:9\/v1/);
  assert.equal(out.includes('https://api.bf16.ai'), false);
  assert.equal(out.includes(OTHER_HOST), false);
  for (const line of requests) assert.match(line, /^http:\/\/127\.0\.0\.1:9\/v1\//);
});
