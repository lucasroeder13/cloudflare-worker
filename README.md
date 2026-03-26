# Cloudflare Worker Signaling Backend

This Worker provides signaling and simple room/friend APIs for the Spicetify multi-room plugin.

## Local dev

```bash
npm install
npm run dev
```

## Deploy

```bash
npm run deploy
```

After deploy, copy your Worker URL (for example `https://spot-multi-plugin-worker.<subdomain>.workers.dev`) and paste it into the plugin panel under **Cloudflare Worker URL**.

## Notes

- This starter uses in-memory Maps and is intended as a baseline.
- For production, migrate room/friend storage to Durable Objects or D1.
- You can add auth (JWT or signed Spotify profile checks) before exposing publicly.
