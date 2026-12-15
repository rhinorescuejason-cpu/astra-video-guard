FROM node:22-alpine

LABEL io.modelcontextprotocol.server.name="io.github.rhinorescuejason-cpu/astra-video-guard"
LABEL org.opencontainers.image.source="https://github.com/rhinorescuejason-cpu/astra-video-guard"
LABEL org.opencontainers.image.description="Zero-dependency local FFmpeg MCP Server & CLI for GPT-6.3 Astra video workflows: 272K token budget guard, 512MB upload planner, proxy chunker, master cutter, A/V sync auditor & -14 LUFS QC"
LABEL org.opencontainers.image.licenses="MIT"

RUN apk add --no-cache ffmpeg

WORKDIR /app
COPY package.json ./
COPY bin ./bin
COPY src ./src

ENTRYPOINT ["node", "/app/bin/astra-video-guard.mjs", "--mcp"]
