import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Emit .next/standalone: a minimal server.js plus only the node_modules files
  // the server actually traces, so the production image stays small.
  output: "standalone",
};

export default nextConfig;
