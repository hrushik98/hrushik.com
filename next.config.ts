import path from "node:path";
import type { NextConfig } from "next";

// Pin the project root: a stray lockfile in a parent folder (e.g. ~) would
// otherwise make Next guess that folder, and nest the standalone output in it.
const root = path.resolve(__dirname);

const nextConfig: NextConfig = {
  turbopack: { root },
  outputFileTracingRoot: root,
  // Emit .next/standalone: a minimal server.js plus only the node_modules files
  // the server actually traces, so the production image stays small.
  output: "standalone",
  // /aws/ is a static study app (public/aws, synced from ~/Desktop/awssaa by
  // its publish.sh). Its assets, service worker and manifest use relative URLs,
  // so it needs its trailing slash, which Next strips by default. Turn that off
  // and re-create it below for every other path.
  skipTrailingSlashRedirect: true,
  async redirects() {
    return [
      // Next compiles every source with an optional trailing slash, so a plain
      // "/aws" would also match "/aws/" and loop; the lookahead stops that.
      { source: "/:p(aws(?!/))", destination: "/aws/", permanent: true },
      {
        // Next's default: /about/ -> /about, for everything outside /aws/.
        source: "/:path((?!aws/).+)/",
        destination: "/:path",
        permanent: true,
      },
    ];
  },
  async rewrites() {
    return [{ source: "/aws/", destination: "/aws/index.html" }];
  },
  async headers() {
    return [
      {
        // Personal study notes: reachable by link, kept out of search results.
        source: "/aws/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
      {
        source: "/focus/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Cache-Control", value: "private, no-store" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
      {
        // Private notes app and its API: never indexed.
        source: "/notes",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
      {
        source: "/api/notes/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
      {
        // The service worker must be revalidated so new builds reach phones.
        source: "/aws/sw.js",
        headers: [{ key: "Cache-Control", value: "no-cache" }],
      },
    ];
  },
};

export default nextConfig;
