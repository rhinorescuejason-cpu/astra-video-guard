import readline from 'node:readline';
import {
  analyzeVideoBudget,
  auditAvSync,
  chunkVideoToProxies,
  cutMasterFromEdl,
  planUploadSplit,
  qcVideo,
} from './pipeline.mjs';

export const SERVER_INFO = {
  name: 'astra-video-guard',
  version: '0.2.0',
};

export const TOOLS = [
  {
    name: 'astra_probe_budget',
    description:
      'Probe a local video via ffprobe and estimate GPT-6.3 Astra API token cost before vs after chunking under the 272K input-token 2x pricing cliff.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Path to the local video file.' },
        density: {
          type: 'string',
          enum: ['light', 'standard', 'high'],
          description: 'Estimated native audio+video token density preset (default: standard).',
        },
        passes: { type: 'number', description: 'Planned Persistent Mode / review passes (default: 2).' },
        chunkSec: { type: 'number', description: 'Optional custom chunk duration in seconds (default: 600).' },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'astra_upload_plan',
    description:
      'Evaluate a local video against BOTH GPT-6.3 Astra 272K input-token cliff and ChatGPT ~512MB direct upload ceiling, returning a safe chunking plan.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Path to the local video file.' },
        density: { type: 'string', enum: ['light', 'standard', 'high'], description: 'Token density preset (default: standard).' },
        passes: { type: 'number', description: 'Planned analysis passes (default: 2).' },
        maxFileSizeMb: { type: 'number', description: 'Safe max upload size in MB (default: 450).' },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'astra_chunk_proxies',
    description:
      'Segment a long local video non-destructively (-n) into lightweight 720p FFmpeg analysis proxies with forced keyframes and a masterOffsetSec manifest.json.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Path to the source master video.' },
        outDir: { type: 'string', description: 'Fresh output directory for proxies/ and manifest.json.' },
        chunkSec: { type: 'number', description: 'Chunk length in seconds (default: 600).' },
        maxWidth: { type: 'number', description: 'Max proxy width in pixels (default: 1280).' },
        fps: { type: 'number', description: 'Proxy frame rate (default: 24).' },
      },
      required: ['filePath', 'outDir'],
    },
  },
  {
    name: 'astra_cut_master',
    description:
      'Cut final high-res clips directly from the untouched master video using a GPT-6.3 Astra JSON EDL (-n no-clobber) with optional -14 LUFS audio mastering.',
    inputSchema: {
      type: 'object',
      properties: {
        masterPath: { type: 'string', description: 'Path to the original high-res master video.' },
        edlPath: { type: 'string', description: 'Path to the JSON EDL array with master_start and master_end.' },
        outDir: { type: 'string', description: 'Output directory for rendered clips.' },
        normalizeLufs: { type: 'boolean', description: 'Normalize output audio to -14 LUFS / -1.0 dBTP (default: false).' },
      },
      required: ['masterPath', 'edlPath'],
    },
  },
  {
    name: 'astra_av_sync_audit',
    description:
      'Audit a rendered GPT-6.3 Astra draft MP4 for audio/video duration drift, black frames, trailing dead air, and long pauses, returning timestamped revision instructions for pass #2.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Path to the rendered draft video.' },
        maxDriftMs: { type: 'number', description: 'Maximum acceptable A/V drift in ms (default: 120).' },
        noiseDb: { type: 'number', description: 'Silence threshold in dB (default: -35).' },
        minSilenceSec: { type: 'number', description: 'Minimum silence duration in seconds (default: 0.4).' },
        minBlackSec: { type: 'number', description: 'Minimum black-frame duration in seconds (default: 0.25).' },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'astra_qc_video',
    description:
      'Run pre-publish social QC on a local video: H.264 yuv420p compatibility, EBU R128 -14 LUFS loudness & true peak, and 9:16 Shorts/TikTok/Reels safe-zone pixel box.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Path to the final clip to verify.' },
      },
      required: ['filePath'],
    },
  },
];

export function callTool(name, args = {}) {
  switch (name) {
    case 'astra_probe_budget':
      return analyzeVideoBudget(args.filePath, {
        density: args.density,
        passes: args.passes,
        chunkSec: args.chunkSec,
      });
    case 'astra_upload_plan':
      return planUploadSplit(args.filePath, {
        density: args.density,
        passes: args.passes,
        maxFileSizeMb: args.maxFileSizeMb,
      });
    case 'astra_chunk_proxies':
      return chunkVideoToProxies(args.filePath, {
        outDir: args.outDir,
        chunkSec: args.chunkSec,
        maxWidth: args.maxWidth,
        fps: args.fps,
      });
    case 'astra_cut_master':
      return cutMasterFromEdl(args.masterPath, args.edlPath, {
        outDir: args.outDir,
        normalizeLufs: args.normalizeLufs,
      });
    case 'astra_av_sync_audit':
      return auditAvSync(args.filePath, {
        maxDriftMs: args.maxDriftMs,
        noiseDb: args.noiseDb,
        minSilenceSec: args.minSilenceSec,
        minBlackSec: args.minBlackSec,
      });
    case 'astra_qc_video':
      return qcVideo(args.filePath);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

export function handleJsonRpcMessage(msg) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return {
      jsonrpc: '2.0',
      id: msg?.id ?? null,
      error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
    };
  }

  const isNotification = msg.id === undefined || msg.id === null;
  if (msg.method === 'notifications/initialized' || msg.method === 'notifications/cancelled') {
    return null;
  }

  if (msg.method === 'initialize') {
    const clientVersion = msg.params?.protocolVersion || '2024-11-05';
    return {
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: clientVersion,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      },
    };
  }

  if (msg.method === 'ping') {
    return { jsonrpc: '2.0', id: msg.id, result: {} };
  }

  if (msg.method === 'tools/list') {
    return { jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } };
  }

  if (msg.method === 'tools/call') {
    const toolName = msg.params?.name;
    const toolArgs = msg.params?.arguments || {};
    if (!toolName || !TOOLS.some((t) => t.name === toolName)) {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32602, message: `Unknown tool "${toolName}"` },
      };
    }
    try {
      const output = callTool(toolName, toolArgs);
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
          isError: false,
        },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          content: [{ type: 'text', text: `Error: ${err.message}` }],
          isError: true,
        },
      };
    }
  }

  if (isNotification) return null;
  return {
    jsonrpc: '2.0',
    id: msg.id,
    error: { code: -32601, message: `Method not found: ${msg.method}` },
  };
}

export function startMcpServer() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      process.stdout.write(
        JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n'
      );
      return;
    }
    const response = handleJsonRpcMessage(parsed);
    if (response) {
      process.stdout.write(JSON.stringify(response) + '\n');
    }
  });
}
