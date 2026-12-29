import test from 'node:test';
import assert from 'node:assert/strict';
import { formatPerMillion, getClientSetupSnippet } from '../dist/index.js';

test('formats per-token USD string to per-1M USD cleanly', () => {
  assert.equal(formatPerMillion('0.0000000765'), 0.0765);
  assert.equal(formatPerMillion('0.00000003'), 0.030);
  assert.equal(formatPerMillion('0.000000342'), 0.342);
  assert.equal(formatPerMillion('0.000000108'), 0.108);
  assert.equal(formatPerMillion('0.00000005'), 0.050);
  assert.equal(formatPerMillion('0.000000405'), 0.405);
  assert.equal(formatPerMillion(undefined), null);
});

test('generates up-to-date Claude Code, Codex CLI, OpenCode, and Cursor setup snippets', () => {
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

  const other = getClientSetupSnippet('not-listed');
  assert.match(other, /npx bf16ai claude/);
  assert.doesNotMatch(other, /--client claude-code/);
});

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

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
    assert.ok(response[0].result?.serverInfo?.name);
    assert.equal(response[1].id, 2);
    assert.ok(Array.isArray(response[1].result?.tools) && response[1].result.tools.length >= 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
