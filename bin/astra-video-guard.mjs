#!/usr/bin/env node
import { startMcpServer } from '../src/mcp-server.mjs';
import { runCli } from '../src/cli.mjs';

const args = process.argv.slice(2);

if (args[0] === '--mcp' || args[0] === 'serve' || (args.length === 0 && !process.stdin.isTTY)) {
  startMcpServer();
} else {
  runCli(args).catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
