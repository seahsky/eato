# Eato - Claude Code Configuration

## Development Rules

### Code Quality Principles
- **DRY (Don't Repeat Yourself)**: Extract shared logic into reusable functions, hooks, or components. If you find yourself writing similar code twice, abstract it.
- **KISS (Keep It Simple, Stupid)**: Prefer straightforward solutions over clever complexity. Code should be readable and maintainable.

### Pre-Submission Checklist
- Always run type checking before completing any task
- Run `npm test`, `npm run lint` and `npm run build` to verify no errors
- Fix all TypeScript errors and warnings before handing in work

### Bug Investigation Protocol
- When asked to fix a bug or issue, **find the root cause first**
- Do not apply surface-level patches without understanding why the issue occurs
- Trace the data flow and execution path to identify the actual source of the problem
- Document your findings before implementing a fix

## Git Workflow

### Session Isolation
- Use a new git worktree for every new session
- This ensures clean separation between concurrent work streams
- Prevents conflicts and maintains isolated development environments

---

## Project Overview

Eato is a calorie tracking app for couples to track their daily calorie intake and reach health goals together.
The app in `ios/` (native SwiftUI, iOS 17+) is the only client.
The Cloudflare Worker at the repo root is its backend: an API only, no user-facing pages.
It must keep running on Cloudflare's free plan.
The web client is retired, so do not add web UI, Web Push, or browser code.

### Core Features
- Calorie tracking with FatSecret food database search and manual entry
- BMR (Basal Metabolic Rate) and TDEE (Total Daily Energy Expenditure) calculator
- Recipe builder with per-100g nutrition calculation
- Friends: many-to-many connections via 6-char codes; read-only feed of friends' meals
- Push notifications (APNs)
- Gamification system (streaks, achievements across consistency/logging/goals/social, rest days)
- Daily and weekly statistics with visual progress indicators

---

## Project Structure

```
eato/
├── ios/                   # The app: SwiftUI client (see ios/README.md)
├── src/                   # Backend
│   ├── worker.ts          # Entry point: routes requests and runs the cron
│   ├── db/                # Drizzle schema and client
│   ├── server/            # tRPC routers and services
│   ├── lib/               # Shared utilities
│   └── types/             # Shared types
├── migrations/            # D1 migrations, generated from src/db/schema.ts
├── scripts/               # OpenAPI export, MongoDB import
├── test/                  # Backend tests, run in the Workers runtime
├── wrangler.jsonc         # Worker, database and cron settings
└── docs/                  # Additional documentation
```

---

## Tech Stack

### App

| Layer | Technology |
|-------|------------|
| UI | SwiftUI (iOS 17+), project generated with XcodeGen |
| API client | Hand-written `APIClient` over the REST endpoints |
| Authentication | Clerk iOS SDK |
| Push Notifications | APNs |

### Backend

| Layer | Technology |
|-------|------------|
| Runtime | Cloudflare Workers |
| API | tRPC + trpc-to-openapi (REST endpoints) |
| Database | Cloudflare D1 (SQLite) with Drizzle ORM |
| Authentication | Clerk (webhooks for user sync) |
| Push Notifications | APNs over fetch (see docs/apn-setup.md) |
| Food Database | FatSecret Platform API |
| Translation | Google Cloud Translation API |
| Validation | Zod |
| Job Scheduling | One cron trigger, every minute (`src/server/cron.ts`) |

### Deployment

| Component | Technology |
|-----------|------------|
| Worker | `eato`, deployed with `npm run deploy` |
| Database | D1 `eato`, migrated with `npm run db:migrate:remote` |
| Local port | 8787 (`npm run dev`) |

---

## System Logic

### Authentication Flow
- Clerk manages all user authentication (OAuth providers and email/password)
- A webhook endpoint receives Clerk lifecycle events (user created, updated, deleted)
- On user creation in Clerk, a corresponding user record is created in D1
- On user deletion, the user row is deleted and everything the user owns cascades
- All tRPC procedures marked as protected require both valid Clerk authentication AND an existing database user record

### Data Model Relationships
- **User**: Central entity linked to Clerk via clerkId. Contains gamification stats and notification settings.
- **Profile**: One-to-one with User. Stores physical metrics, calculated BMR/TDEE, calorie goal, and display preferences.
- **FoodEntry**: Many-to-one with User and DailyLog. Individual food items with full nutritional data.
- **DailyLog**: Many-to-one with User. Aggregated daily totals with unique constraint on userId + date.
- **Recipe**: Many-to-one with User. Custom recipes with ingredients and per-100g nutrition.
- **Achievement**: Many-to-one with User. Unlocked badges and milestones.
- **PushSubscription**: Many-to-one with User. One APNs token per device.
- **Friendship**: One row per pair (userAId < userBId), status PENDING/ACCEPTED. Cascade-deletes on either side.
- **FriendCode**: Personal redeemable code for a user (24h TTL). One active code per user.

### Friend System Logic
- Users generate a 6-character alphanumeric friend code (expires in 24 hours; one active per user)
- When another user enters that code, a Friendship row is created with status=ACCEPTED (no separate request/accept step)
- Friends are read-only: they can see each other's logged meals via the friend feed but cannot log food on each other's behalf
- Friends can nudge each other (rate-limited to once per 4 hours per pair)
- Removing a friend deletes the Friendship row regardless of status

### Food Logging Logic
- Food entries originate from: FatSecret database search, barcode scan, manual entry, or recipes
- DailyLog totals change in the same batch as the entries (`src/server/services/foodLogger.ts`)
- Entries are owner-only: a user can only log/edit/delete their own entries

### Gamification System
- **Daily Streaks**: Consecutive days with at least one logged entry
- **Goal Streaks**: Consecutive days meeting calorie goal
- **Weekly Streaks**: Logging on 5+ days per week
- **Streak Freezes**: Earned every 7 days; can save a missed day (max 2 banked)
- **Achievements/Badges**: Unlocked for milestones across consistency, logging, goals, and social categories
- **Rest Days**: Users can declare up to 6 rest days per month (streak protection)

### API Router Structure
- **health**: Health check endpoints for container monitoring
- **auth**: Current user with profile (`getMe`)
- **friend**: Generate/accept/remove friend codes, list friends, paginated friend feed
- **profile**: Profile CRUD, BMR/TDEE calculations, calorie goal updates, energy unit preferences
- **food**: FatSecret search, barcode lookup, food entry CRUD, favorites, recents, frequents
- **stats**: Daily/weekly summaries with meal breakdown, streak data, rest days
- **shoppingList**: Shopping lists sent by Claude; list, check off, delete
- **recipe**: Recipe CRUD with ingredient management and nutrition calculation
- **notification**: Push subscription management, friend-gated nudges, friend* notification settings
- **mealEstimation**: Meal calculator for estimating nutrition from ingredient list
- **achievements**: Badge queries and unlock checking, theme/avatar-frame customization

### Claude Connector (MCP)
- `/mcp` is a remote MCP server that people add to Claude as a custom connector; tools live in `src/server/mcp/tools.ts` and call the tRPC routers
- Clerk is the OAuth server; access tokens must have `MCP_RESOURCE_URL` as their audience
- `/mcp` and `/.well-known/*` are outside `/api`, so the `x-api-key` check in `src/worker.ts` does not apply to them
- Tools can read and add recipes and shopping lists; they cannot change or delete anything

### Data Flow Patterns
- The app calls the REST endpoints under `/api/rest`, which trpc-to-openapi generates from the tRPC routers
- Requests carry a Clerk bearer token and an `x-api-key` header that must match `MOBILE_API_KEY`
- After a router change, run `npm run openapi:emit` to update `docs/openapi.json`

### External Integrations
- **Clerk**: Authentication with webhook sync for user lifecycle
- **FatSecret**: Primary food database API (OAuth 2.0)
- **APNs**: Push notifications to the app
- **Cloudflare R2**: Photo storage
- **OpenAI**: Food photo analysis
- **Google Translate**: Non-English food search translation

---

## Deployment

### Cloudflare
- Secrets are set in the Cloudflare dashboard, never in the repo. `.dev.vars.example` lists them all.
- Free plan limits that shape the code: 10 ms CPU per request, 50 D1 queries per request, 100 bound parameters per query (use `insertMany`), 5 cron triggers per account.
- Work after the response goes through `inBackground`, or Cloudflare cancels it.
- Database transactions are `db.batch` / `runBatch`: D1 has no interactive transactions.
- After a change to `src/db/schema.ts`, run `npm run db:generate` and commit the migration.
- Do not add packages that need `eval`, native code or Node streams. They break in Workers.

### Health Check
- Endpoint: `GET /api/rest/health`
- Returns: `{ "status": "ok", "timestamp": "...", "uptime": "..." }`
