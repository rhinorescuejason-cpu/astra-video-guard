import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { handleJsonRpcMessage, TOOLS } from '../src/mcp-server.mjs';

const BIN = path.resolve(import.meta.dirname, '..', 'bin', 'astra-video-guard.mjs');

test('MCP JSON-RPC initialize, ping, tools/list, and error handling', () => {
  const initRes = handleJsonRpcMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26' },
  });
  assert.equal(initRes.result.protocolVersion, '2025-03-26');
  assert.equal(initRes.result.serverInfo.name, 'astra-video-guard');
  assert.equal(initRes.result.serverInfo.version, '0.2.0');

  assert.equal(handleJsonRpcMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);

  const listRes = handleJsonRpcMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(listRes.result.tools.length, 6);
  assert.deepEqual(
    listRes.result.tools.map((t) => t.name),
    TOOLS.map((t) => t.name)
  );

  const pingRes = handleJsonRpcMessage({ jsonrpc: '2.0', id: 3, method: 'ping' });
  assert.deepEqual(pingRes.result, {});

  const badTool = handleJsonRpcMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'nonexistent', arguments: {} },
  });
  assert.equal(badTool.error.code, -32602);
});

test('MCP stdio server responds cleanly over stdin/stdout with --mcp', () => {
  const payload =
    JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'initialize', params: {} }) +
    '\n' +
    JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/list' }) +
    '\n';

  const res = spawnSync(process.execPath, [BIN, '--mcp'], {
    input: payload,
    encoding: 'utf8',
  });
  assert.equal(res.status, 0);
  const lines = res.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].id, 10);
  assert.equal(lines[1].result.tools.length, 6);
});
