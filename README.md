# Eato

A calorie tracking app for couples to reach their health goals together.
The app in `ios/` is the only client.
The rest of the repo is the backend it talks to.

## Project Structure

```
eato/
├── ios/                       # The app (SwiftUI, iOS 17+)
├── src/                       # Backend API (Cloudflare Worker, no user-facing pages)
├── migrations/                # Database migrations (generated from src/db/schema.ts)
├── test/                      # Backend tests
├── wrangler.jsonc             # Backend deployment settings
└── docs/                      # Documentation
```

## Features

- **Calorie Tracking**: Log meals with FatSecret database search, barcode scanning, or manual entry
- **Recipe Builder**: Create custom recipes with automatic per-100g nutrition calculation
- **BMR Calculator**: Calculate Basal Metabolic Rate using the Mifflin-St Jeor equation
- **Friends**: Add friends by 6-character code, see their meals in a read-only feed
- **Gamification**: Streaks, achievements (consistency, logging, goals, social), and rest days
- **Push Notifications**: Friend nudges, circle meal moments, and badge alerts
- **Daily & Weekly Stats**: Visualize progress with charts and summaries

## Tech Stack

### App
- SwiftUI, iOS 17+
- Clerk iOS SDK
- Setup and build steps: [ios/README.md](ios/README.md)

### Backend
- Cloudflare Workers (runs on the free plan)
- tRPC + trpc-to-openapi (REST API)
- Drizzle + Cloudflare D1 (SQLite)
- Clerk Authentication
- Apple Push Notification service (APNs)

## Getting Started

### Prerequisites

- Node.js 22.13+
- Clerk account (authentication)
- FatSecret API credentials (food database)
- Apple Developer account and APNs key (push notifications, optional)

### Backend setup

```bash
npm install
cp .dev.vars.example .dev.vars    # then fill it in
npm run db:migrate                # creates the local database
npm run dev                       # serves http://localhost:8787
curl http://localhost:8787/api/rest/health
```

Then follow [ios/README.md](ios/README.md) to run the app against it.

## API Documentation

- **REST**: `/api/rest/[path]`, described in [docs/openapi.json](docs/openapi.json)
- **Health check**: `/api/rest/health`
- **Clerk webhook**: `/api/webhooks/clerk`
- **Claude connector (MCP)**: `/mcp`, see [docs/claude-connector.md](docs/claude-connector.md)

Every REST request except the health check needs an `x-api-key` header that matches `MOBILE_API_KEY`.

## Development Commands

```bash
npm run dev                # Local Worker with a local database
npm run typecheck
npm run lint
npm test
npm run build              # Bundle without deploying
npm run db:generate        # New migration after a change to src/db/schema.ts
npm run db:migrate         # Apply migrations to the local database
npm run openapi:emit       # Update docs/openapi.json after a router change
```

## Production

The backend is the Worker `eato` with the D1 database `eato`.

```bash
npx wrangler login
npm run db:migrate:remote  # before a deploy that needs new tables or columns
npm run deploy
```

### Secrets

Set them in the Cloudflare dashboard under **Workers & Pages > eato > Settings > Variables and secrets**.
[.dev.vars.example](.dev.vars.example) lists and explains each one.
Deploys keep them.

### Setting up the services around it

1. **Clerk webhook**: add the endpoint `https://<host>/api/webhooks/clerk` with the events `user.created`, `user.updated` and `user.deleted`. Put its signing secret in `CLERK_WEBHOOK_SECRET`.
2. **FatSecret**: Workers have no fixed IP address. Allow `0.0.0.0/0` under the IP restrictions of the API key, or searches fail with "Invalid IP address detected".
3. **App**: set `API_BASE_URL` in `ios/Config/Release.xcconfig` if the address changes.

### Moving the data from MongoDB

Export the old database with `mongodump`, `mongoexport` or Compass into one folder, then:

```bash
npm run import:mongo -- path/to/folder
npx wrangler d1 execute eato --remote --file import.sql
```

The first command only writes `import.sql` and reports what it left out.
Add `--replace` to delete the users already in D1, and everything they own, before loading.

### Free plan limits to know

- 100,000 requests a day, shared by all Workers in the account.
- 10 ms of CPU time per request. Cloudflare tolerates some overruns, and Eato relies on that for its slower requests. If error 1102 shows up in the logs, that tolerance has run out.
- D1 allows 5 million rows read and 100,000 rows written a day.

---

## License

MIT
