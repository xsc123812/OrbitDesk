import type { NextConfig } from "next";

const nextConfig: NextConfig = { serverExternalPackages: ["better-sqlite3","node-pty","@anthropic-ai/claude-agent-sdk"], experimental: { cpus: 2 } };

export default nextConfig;
