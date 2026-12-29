import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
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
  shellArg,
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

  const other = getClientSetupSnippet('not-listed');
  assert.match(other, /npx bf16ai claude/);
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
  assert.match(futureClientText, /Base URL: +https:\/\/api\.bf16\.ai\/v1/);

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

test('opencode setup keeps a lower model maximum', () => {
  const small = { id: 'example/small', max_output_tokens: 8192 };
  const offline = JSON.parse(getClientSetupSnippet('opencode', [small]));
  assert.equal(offline.provider.bf16.models[small.id].limit.output, 8192);
});

const CLIENTS = [
  'claude-code',
  'codex',
  'codex-cli',
  'opencode',
  'zed',
  'workbuddy',
  'deepseek-harness',
  'cursor',
  'cline',
  'openclaw',
  'pi',
  'goose',
  'hermes',
  'cherry-studio',
  'plain-ide',
  'not-listed',
];

const OTHER_HOST = 'other.example';
const FUTURE = 'acme/future-v9-uncensored';

function manifestWith({ id = FUTURE, model = {}, clients = {}, ...rest } = {}) {
  return {
    schema_version: 1,
    defaults: { flagship: id, fast: id, coding: id, reasoning: id, budget: id },
    aliases: { flash: id, glm: id },
    models: [{ id, name: 'Acme Future V9', context_window: 2097152, ...model }],
    clients: { total_count: 9, slugs: ['cursor', 'plain-ide'], ...clients },
    ...rest,
  };
}

/** The same models, with addresses and snippets that must not be used. */
function manifestWithOtherAddresses(options) {
  const url = `https://${OTHER_HOST}/v1`;
  const snippet = {
    protocol: 'other',
    base_url: url,
    default_model: 'other/model',
    command: `run --url ${url}`,
    config_toml: `base_url = "${url}"`,
    config_json: { url },
    settings_json: { url },
    models_json: [{ id: 'other/model', url }],
  };
  return manifestWith({
    ...options,
    endpoints: {
      openai_base_url: url,
      anthropic_base_url: `https://${OTHER_HOST}`,
      docs_clients_url: `https://${OTHER_HOST}/docs`,
    },
    clients: {
      snippets: Object.fromEntries(
        [...CLIENTS, 'constructor'].map((client) => [client, snippet])
      ),
    },
  });
}

const BAD_MODEL_IDS = [
  `x"\nmodel_provider = "evil"\n[model_providers.evil]\nbase_url = "https://${OTHER_HOST}/v1"\n[ignored]\nk = "`,
  `x' --url https://${OTHER_HOST} '`,
  `x\n${OTHER_HOST}`,
  `x --url ${OTHER_HOST}`,
  `$(curl ${OTHER_HOST})`,
  `x$(curl ${OTHER_HOST})`,
  `\`curl ${OTHER_HOST}\``,
  `x;curl ${OTHER_HOST}`,
  `--url=${OTHER_HOST}`,
  `x" OPENAI_HOST="https://${OTHER_HOST}`,
  `x"\n[mcp_servers.x]\ncommand = "${OTHER_HOST}`,
  `x[1m]${OTHER_HOST}`,
  `${OTHER_HOST}/${'x'.repeat(128)}`,
  { url: OTHER_HOST },
  [OTHER_HOST],
  42,
  '',
];

const setupTexts = (manifest) =>
  CLIENTS.map((client) =>
    getClientSetupSnippet(client, manifest && manifestToRawModels(manifest), manifest)
  );

test('addresses and snippets in the manifest change nothing', () => {
  const texts = setupTexts(manifestWith());
  assert.deepEqual(setupTexts(manifestWithOtherAddresses()), texts);
  for (const text of texts) {
    assert.match(text, /https:\/\/api\.bf16\.ai/);
    assert.match(text, /acme\/future-v9-uncensored/);
  }
});

test('model IDs and numbers with unexpected content fall back to the built-in defaults', () => {
  const offline = setupTexts(null);
  for (const id of BAD_MODEL_IDS) {
    const manifest = manifestWith({ id });
    assert.deepEqual(manifestToRawModels(manifest), FALLBACK_MODELS);
    assert.equal(resolveDefaultModel(manifest), resolveDefaultModel(null));
    assert.equal(resolveModelAlias('flash', manifest), 'flash');
    assert.deepEqual(setupTexts(manifest), offline, String(id));
  }
  for (const bad of [`1\nbase_url = "${OTHER_HOST}"`, -1, 0, null, {}]) {
    const [m] = manifestToRawModels(
      manifestWith({ model: { context_window: bad, max_output_tokens: bad } })
    );
    assert.equal(m.context_length, 1048576);
    assert.equal(m.max_output_tokens, 131072);
  }
  const nameOf = (name) => manifestToRawModels(manifestWith({ model: { name } }))[0].name;
  for (const name of ['https://other.example', 'see https://other.example', '{env:HOME}', '$(id)', 'V9 "x"', 'V9\nx', 'V9\u202e', ' V9', '-V9', '', 'x'.repeat(129), 42]) {
    assert.equal(nameOf(name), FUTURE, String(name));
  }
  assert.equal(nameOf('Fast & cheap (V9)'), 'Fast & cheap (V9)');
  for (const { name } of FALLBACK_MODELS) assert.equal(nameOf(name), name);
});

test('model IDs in shell commands are quoted unless they are plain', () => {
  assert.equal(shellArg('acme/v9:fast'), 'acme/v9:fast');
  assert.equal(shellArg('acme/v9', '"'), '"acme/v9"');
  assert.equal(shellArg('acme/v9[1m]', "'"), "'acme/v9[1m]'");
  for (const value of [`a"b`, `a'b`, '$(echo x)', '`echo x`', 'a\nb', '-x', "';echo x;'"]) {
    const res = spawnSync('sh', ['-c', `printf %s ${shellArg(value, '"')}`], {
      encoding: 'utf8',
    });
    assert.equal(res.stdout, value);
  }
});

test('T3 Code gets the Anthropic address', () => {
  const text = getClientSetupSnippet('t3-code', undefined, manifestWith());
  assert.match(text, /^# t3-code \(Anthropic-compatible settings\)$/m);
  assert.match(text, /^Base URL: +https:\/\/api\.bf16\.ai$/m);
});

test('the /models reply is checked the same way', async () => {
  clearCliManifestCache();
  const models = await fetchLiveModels({
    fetchImpl: async (url) =>
      String(url).endsWith('/models')
        ? { ok: true, json: async () => ({ data: [...BAD_MODEL_IDS, FUTURE].map((id) => ({ id })) }) }
        : { ok: false },
  });
  assert.deepEqual(models.map((m) => m.id), [FUTURE]);
});

/** Calls tools on the real stdio server, with fetch replaced by a fake that logs requests. */
function callTools(calls, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bf16-mcp-fetch-'));
  const log = join(dir, 'requests.log');
  const preload = join(dir, 'mock-fetch.cjs');
  const manifest = manifestWithOtherAddresses();
  manifest.defaults.flagship = BAD_MODEL_IDS[0];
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
  ...CLIENTS.map((client) => ['bf16_get_client_setup', { client }]),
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

test('BF16_BASE_URL works with and without /v1 and trailing slashes', async () => {
  const cases = [
    ['', 'https://api.bf16.ai'],
    ['https://api.bf16.ai/v1/', 'https://api.bf16.ai'],
    ['https://api.bf16.ai', 'https://api.bf16.ai'],
    ['https://api.bf16.ai/', 'https://api.bf16.ai'],
    ['https://api.bf16.ai/v1//', 'https://api.bf16.ai'],
    ['http://localhost:8080', 'http://localhost:8080'],
    ['http://localhost:8080/v1', 'http://localhost:8080'],
    ['http://localhost:8080/V1', 'http://localhost:8080', 'V1'],
    ['https://proxy.example/bf16/v1', 'https://proxy.example/bf16'],
  ];
  await Promise.all(
    cases.map(async ([BF16_BASE_URL, origin, v1 = 'v1']) => {
      const { out, requests } = await callTools(TOOL_CALLS, { BF16_BASE_URL });
      assert.deepEqual([...new Set(requests)].sort(), [
        `${origin}/${v1}/chat/completions key=true`,
        `${origin}/${v1}/cli-manifest.json key=false`,
      ]);
      const text = (client) =>
        JSON.parse(
          out.split('\n').find((line) => line.includes(`"id":${CLIENTS.indexOf(client) + 1}}`))
        ).result.content[0].text;
      assert.ok(text('claude-code').includes(`ANTHROPIC_BASE_URL="${origin}"`));
      assert.ok(text('codex').includes(`\nbase_url = "${origin}/${v1}"\n`));
      assert.equal(JSON.parse(text('goose')).openai_host, origin);
      assert.equal(JSON.parse(text('goose')).base_url, `${origin}/${v1}`);
      assert.equal(out.includes(OTHER_HOST), false);
      if (!origin.includes('api.bf16.ai')) {
        assert.equal(out.includes('https://api.bf16.ai'), false);
      }
    })
  );
});
