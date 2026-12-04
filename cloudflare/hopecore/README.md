# hopecore worker

Cloudflare Worker that powers **[/keep-going](https://www.hrushik.com/keep-going)**:

- **Images** — serves WebP files from the `hopecore` R2 bucket, edge-cached for a year.
  `https://hopecore.phanihrushik-10.workers.dev/img/<key>.webp`
- **Presence** — a Durable Object holds the open WebSockets and broadcasts
  `{ "count": N }` whenever someone joins or leaves.
  `wss://hopecore.phanihrushik-10.workers.dev/presence`
- **Health** — `GET /health`

## Adding images

Source images live in `/hopecore` at the repo root (gitignored). Then:

```bash
# 1. Resize → WebP, regenerate lib/hopecore-images.ts
npm run hopecore:build

# 2. Upload the generated files to R2
npm run hopecore:upload

# 3. Commit the manifest and deploy the site
git add lib/hopecore-images.ts
```

The page reads the generated manifest, so it will pick up new cards after the
next deploy. Keep the numeric prefixes (`1.jpeg`, `2.webp`, …) — they control
the order. Each image gets a content hash, so replacing a file busts the CDN
cache automatically.

## Deploying the worker

```bash
npx wrangler login                # once
npm run cloudflare:deploy         # from the repo root
```

Bindings are declared in `wrangler.jsonc`:

- `IMAGES` → R2 bucket `hopecore`
- `PRESENCE` → Durable Object `Presence` (SQLite-backed, migration `v1`)

If the workers.dev subdomain ever changes, update `HOPECORE_ORIGIN` in
`lib/hopecore.ts`.
