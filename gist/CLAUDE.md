# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Build & Deploy Commands

```bash
# Install dependencies
cd cdk && npm install && cd ../backend && npm install

# Bootstrap CDK (one-time per AWS account/region)
cd cdk && npx cdk bootstrap

# Deploy all resources
cd cdk && npx cdk deploy --require-approval never

# Tear down
cd cdk && npx cdk destroy

# Run end-to-end tests (requires deployed stack)
chmod +x test.sh
./test.sh https://<cloudfront-url>
```

There is no linter, type-checker, or unit test suite configured. The CDK TypeScript compiles via `ts-node` at synth time. The only tests are the curl-based E2E script in `test.sh`.

## Architecture

This is a serverless article summarizer on AWS with three layers:

**Frontend** (vanilla HTML/CSS/JS) → **API Gateway** (REST) → **Lambda** (Node.js 20.x) → **Bedrock** (Claude) + **DynamoDB**

### Key architectural decision: Dual-origin CloudFront

CloudFront serves both the static frontend (S3, default behavior) and the API (`/api/*` behavior → API Gateway). This means the frontend uses relative API paths (`/api/articles`) with zero CORS overhead. Only the bookmarklet (running on external domains) relies on CORS headers.

### DynamoDB single-table pattern

All articles share `pk = "ARTICLE"` as a synthetic partition key on the GSI (`createdAt-index`), enabling efficient chronological queries via `QueryCommand` with `ScanIndexForward: false`. The main table uses `id` (UUID) as its partition key for direct lookups.

### Bedrock inference profile

The model ID uses the `us.` inference profile prefix (`us.anthropic.claude-3-5-sonnet-20241022-v2:0`), not the raw model ID. AWS requires inference profiles for on-demand invocation of newer/legacy models. This is set via the `BEDROCK_MODEL_ID` environment variable on all Lambdas.

## Code Conventions

### Lambda handlers (`backend/lambdas/*.mjs`)

- ES modules (`.mjs`), Node.js 20.x runtime with native `fetch()`
- AWS SDK v3 clients instantiated at module scope (reused across warm invocations)
- Every handler checks for OPTIONS preflight as its first action
- Every response uses a shared `respond(statusCode, body)` helper that includes CORS headers from `process.env.ALLOWED_ORIGIN`
- Errors returned as `{ "error": "message" }` — the frontend reads `body.error`, not `body.message`
- Named constants at file top (no magic numbers): `MAX_CONTENT_LENGTH`, `FETCH_TIMEOUT_MS`, `DEFAULT_PAGE_SIZE`, `MAX_RESULTS`

### CDK stack (`cdk/lib/gist-stack.ts`)

- Single stack (`GistStack`) with private methods per resource group
- All config values as named constants at file top
- Three Lambdas created in a loop (shared config), Bedrock IAM grant applied only to `postArticle`
- API Gateway origin path is `/${API_STAGE_NAME}` so CloudFront's `/api/*` pattern maps correctly

### Frontend (`frontend/`)

- No build step, no framework — vanilla JS with DOM manipulation
- API calls use relative path `const API_BASE = '/api'`
- Pagination via base64-encoded `lastKey` query parameter
- Search debounced at 300ms
- `DocumentFragment` used for batch DOM rendering

## Environment Variables (set by CDK)

| Variable | Purpose |
|----------|---------|
| `TABLE_NAME` | DynamoDB table name |
| `BEDROCK_MODEL_ID` | Inference profile ID for Claude |
| `ALLOWED_ORIGIN` | CloudFront URL (for CORS headers) |

## Post-Deploy Checklist

After `cdk deploy`, update the bookmarklet URL in `frontend/bookmarklet.html` — replace the `REPLACE_WITH_CLOUDFRONT_URL` placeholder (or the current hardcoded URL) with the CloudFront distribution URL from the CDK outputs, then redeploy.
