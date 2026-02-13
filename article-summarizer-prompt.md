# Claude Code Prompt: Article Summarizer Web App

## Project Overview

Build a full-stack serverless article summarizer web application called **"Gist"** that runs entirely on AWS. The app allows a user to submit article URLs, automatically fetches and summarizes the article content using AWS Bedrock (Claude), and stores summaries in DynamoDB. The frontend is a static site hosted on S3 and served via CloudFront CDN. All backend logic runs on AWS Lambda behind API Gateway. The project includes full AWS CDK infrastructure-as-code for provisioning all resources.

---

## Architecture

```
┌─────────────────────┐
│   Static Frontend   │  (S3 + CloudFront)
│   Vanilla HTML/JS   │
└─────────┬───────────┘
          │
          ▼
┌─────────────────────┐
│    API Gateway       │  (REST API)
│    /api/articles     │
└─────────┬───────────┘
          │
          ▼
┌─────────────────────┐
│   Lambda Functions   │
│  - POST /articles    │  → Fetch URL, summarize via Bedrock, store in DynamoDB
│  - GET  /articles    │  → List articles (paginated, chronological)
│  - GET  /search      │  → Keyword search across summaries
└─────────┬───────────┘
          │
    ┌─────┴──────┐
    ▼            ▼
┌────────┐  ┌──────────┐
│Bedrock │  │ DynamoDB  │
│(Claude)│  │           │
└────────┘  └──────────┘
```

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | Vanilla HTML, CSS, JavaScript (single-page app, no framework) |
| Hosting | S3 static website + CloudFront CDN |
| API | API Gateway (REST) |
| Backend | AWS Lambda (Node.js 20.x runtime) |
| AI Summarization | AWS Bedrock — Claude Sonnet (anthropic.claude-3-5-sonnet-20241022-v2:0) |
| Database | DynamoDB |
| IaC | AWS CDK (TypeScript) |

---

## Project Structure

```
gist/
├── cdk/                          # AWS CDK infrastructure
│   ├── bin/
│   │   └── gist.ts             # CDK app entry point
│   ├── lib/
│   │   └── gist-stack.ts       # All AWS resources
│   ├── cdk.json
│   ├── tsconfig.json
│   └── package.json
├── backend/
│   ├── lambdas/
│   │   ├── postArticle.mjs       # POST /api/articles — fetch, summarize, store
│   │   ├── getArticles.mjs       # GET /api/articles — list chronological, paginated
│   │   └── searchArticles.mjs    # GET /api/search?q=keyword — search summaries
│   └── package.json              # Backend dependencies (e.g., @aws-sdk/*)
├── frontend/
│   ├── index.html                # Main SPA
│   ├── styles.css                # Styles
│   ├── app.js                    # Frontend logic
│   └── bookmarklet.html          # Page with bookmarklet install instructions
├── README.md
└── package.json                  # Root workspace
```

---

## Detailed Requirements

### 1. Frontend (`frontend/`)

Build a clean, minimal, modern single-page application using vanilla HTML, CSS, and JavaScript. No frameworks.

**Design principles:**
- Clean, minimal UI with lots of whitespace
- System font stack: `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`
- Responsive — works on mobile and desktop
- Light color scheme with subtle grays and one accent color (blue, e.g., `#2563EB`)
- Smooth transitions and subtle hover states
- No unnecessary visual clutter

**Main page (`index.html`) sections:**

1. **Header**: App name "Gist" with a short tagline like "Your article summaries, organized."

2. **URL Input Area**: A prominent input field with a "Summarize" button. When submitted:
   - Show a loading spinner/skeleton in the article list
   - POST to `/api/articles` with `{ "url": "<submitted-url>" }`
   - On success, prepend the new summary card to the list
   - On error, show a subtle inline error message (not an alert)

3. **Search Bar**: A search input field above the article list. As the user types (debounced 300ms), call `GET /api/search?q=<query>`. Show filtered results. When search is cleared, revert to chronological list.

4. **Article List**: Display summaries as cards in reverse chronological order (newest first). Each card shows:
   - Article title (extracted from the page)
   - Summary paragraph
   - Source domain name (e.g., "nytimes.com")
   - Date saved (relative, e.g., "2 hours ago")
   - A "Read Original" link/button that opens the original URL in a new tab

5. **Pagination**: "Load More" button at the bottom that fetches the next page via `GET /api/articles?lastKey=<key>`.

**Bookmarklet page (`bookmarklet.html`):**

- A simple instruction page explaining how to install the bookmarklet
- The bookmarklet itself as a draggable link
- The bookmarklet JavaScript should:
  - Grab `window.location.href` from the current page
  - POST it to the API endpoint `/api/articles` with `Content-Type: application/json` and body `{ "url": "<current-page-url>" }`
  - Show a small, non-intrusive toast notification in the bottom-right corner of the page confirming success ("✓ Saved to Gist") or failure ("✗ Could not save"), which auto-dismisses after 3 seconds
  - The toast should be injected as a fixed-position div with inline styles so it works on any website
  - Use `fetch()` with CORS mode

---

### 2. Backend Lambda Functions (`backend/lambdas/`)

All Lambda functions use **Node.js 20.x** with ES modules (`.mjs` files). Use the AWS SDK v3 (`@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`, `@aws-sdk/client-bedrock-runtime`).

**Environment variables** (set via CDK):
- `TABLE_NAME` — DynamoDB table name
- `BEDROCK_MODEL_ID` — `anthropic.claude-3-5-sonnet-20241022-v2:0`
- `ALLOWED_ORIGIN` — CloudFront distribution URL (for CORS)

**All responses** must include CORS headers:
```
Access-Control-Allow-Origin: <ALLOWED_ORIGIN>
Access-Control-Allow-Headers: Content-Type
Access-Control-Allow-Methods: GET, POST, OPTIONS
```

#### a) `postArticle.mjs` — `POST /api/articles`

**Input:** `{ "url": "https://example.com/article" }`

**Logic:**
1. Validate the URL (must be a valid HTTP/HTTPS URL)
2. Fetch the article HTML from the URL using `fetch()` (Node.js 20 has native fetch)
3. Extract the article content:
   - Extract `<title>` tag for the article title
   - Extract readable text content — strip HTML tags, scripts, styles, nav, footer, header elements. Focus on `<article>`, `<main>`, or the largest text-dense `<div>`. Keep it simple — a basic but effective extraction, not a full readability parser.
   - Truncate extracted text to ~6,000 characters to stay within reasonable Bedrock input limits
4. Call AWS Bedrock to summarize:
   - Use the `InvokeModelCommand` from `@aws-sdk/client-bedrock-runtime`
   - Model: `anthropic.claude-3-5-sonnet-20241022-v2:0`
   - Prompt: `"Summarize the following article in one concise paragraph (4-6 sentences). Focus on the key points and main takeaway. Do not include any preamble like 'Here is a summary' — just provide the summary directly.\n\nArticle Title: ${title}\n\nArticle Content:\n${content}"`
   - Max tokens: 300
5. Store in DynamoDB:
   - `id`: UUID (use `crypto.randomUUID()`)
   - `url`: original URL
   - `title`: extracted article title
   - `domain`: extracted domain from URL (e.g., "nytimes.com")
   - `summary`: Bedrock-generated summary
   - `createdAt`: ISO 8601 timestamp
   - `searchText`: lowercase concatenation of title + summary (for search)
6. Return the created article object as JSON with status 201

**Error handling:**
- Invalid URL → 400
- Fetch failure → 502 with message "Could not fetch article"
- Bedrock failure → 502 with message "Summarization failed"
- Return useful error messages in `{ "error": "message" }` format

#### b) `getArticles.mjs` — `GET /api/articles`

**Query params:**
- `lastKey` (optional): Base64-encoded DynamoDB `ExclusiveStartKey` for pagination
- `limit` (optional, default 20): Number of items to return

**Logic:**
1. Scan the DynamoDB table, sorted by `createdAt` descending
2. Use a GSI (Global Secondary Index) named `createdAt-index` with partition key `pk` (value always `"ARTICLE"`) and sort key `createdAt` for efficient chronological queries
3. If `lastKey` is provided, decode it and pass as `ExclusiveStartKey`
4. Return: `{ "articles": [...], "lastKey": "<base64-encoded-key-or-null>" }`

#### c) `searchArticles.mjs` — `GET /api/search?q=keyword`

**Query params:**
- `q` (required): Search query string

**Logic:**
1. Scan the DynamoDB table with a `FilterExpression` that checks if `searchText` contains the lowercase query string
2. Use `contains(searchText, :query)` filter expression
3. Return matching results sorted by `createdAt` descending
4. Limit to 50 results
5. Return: `{ "articles": [...], "query": "<original-query>" }`

> Note: For a production app, you'd use OpenSearch or DynamoDB Streams + Algolia for full-text search. The `contains` filter on scan is acceptable for a personal tool with moderate data volume.

---

### 3. DynamoDB Table Design

**Table name:** `GistArticles`

| Attribute | Type | Description |
|-----------|------|-------------|
| `id` | String (Partition Key) | UUID |
| `pk` | String | Always `"ARTICLE"` — used as GSI partition key |
| `url` | String | Original article URL |
| `title` | String | Extracted article title |
| `domain` | String | Source domain |
| `summary` | String | AI-generated summary |
| `searchText` | String | Lowercase title + summary for search |
| `createdAt` | String | ISO 8601 timestamp (GSI sort key) |

**GSI:** `createdAt-index`
- Partition key: `pk` (String)
- Sort key: `createdAt` (String)
- Projection: ALL

---

### 4. AWS CDK Infrastructure (`cdk/`)

Write the CDK stack in **TypeScript**. Create a single stack called `GistStack` that provisions:

1. **S3 Bucket** — for static frontend files
   - Block all public access (CloudFront uses OAC)
   - Enable auto-delete objects and removal policy DESTROY (for easy teardown)

2. **CloudFront Distribution**
   - Origin: S3 bucket via OAC (Origin Access Control)
   - Default root object: `index.html`
   - Custom error response: 404 → `/index.html` (SPA routing)
   - Cache policy: CachingOptimized for static assets
   - Price class: PriceClass_100 (North America and Europe)

3. **DynamoDB Table**
   - Partition key: `id` (String)
   - GSI `createdAt-index`: partition key `pk`, sort key `createdAt`
   - Billing: PAY_PER_REQUEST (on-demand)
   - Removal policy: DESTROY

4. **Lambda Functions** (3 functions)
   - Runtime: Node.js 20.x
   - Memory: 256 MB
   - Timeout: 30 seconds (postArticle needs time for fetch + Bedrock)
   - Bundled from `backend/lambdas/` directory
   - Environment variables: TABLE_NAME, BEDROCK_MODEL_ID, ALLOWED_ORIGIN
   - Permissions:
     - DynamoDB: read/write to the table
     - Bedrock: `bedrock:InvokeModel` on `*` (or scoped to the model ARN)

5. **API Gateway** (REST API)
   - Routes:
     - `POST /api/articles` → postArticle Lambda
     - `GET /api/articles` → getArticles Lambda
     - `GET /api/search` → searchArticles Lambda
   - Enable CORS on all routes
   - Deploy to `prod` stage

6. **S3 Bucket Deployment**
   - Use `aws-s3-deployment` to deploy `frontend/` to the S3 bucket
   - Invalidate CloudFront cache on deploy

7. **CDK Outputs:**
   - CloudFront distribution URL
   - API Gateway endpoint URL
   - S3 bucket name

**Important CDK notes:**
- The API Gateway URL must be known to the frontend. After CDK deploy, the frontend's `app.js` should use a config approach. The simplest method: create a `config.js` file in the frontend that gets overwritten during deployment with the actual API URL. Use a `CfnOutput` and a custom resource or a post-deploy script to inject the API URL into the frontend config.
- Alternative: use a relative path `/api/*` by setting up CloudFront with a second origin (API Gateway) for `/api/*` path pattern. **This is the preferred approach** as it avoids CORS issues entirely and keeps the bookmarklet simpler.

**Preferred CloudFront setup with dual origins:**
- Default behavior: S3 bucket (static files)
- `/api/*` behavior: API Gateway origin, with cache disabled (CachePolicy.CACHING_DISABLED), allowing all HTTP methods, and forwarding all query strings
- This means the frontend and API share the same domain — no CORS needed for the main app
- The bookmarklet will still need CORS since it runs on external domains

---

### 5. Bookmarklet

The bookmarklet should be a single JavaScript one-liner that can be saved as a browser bookmark. When clicked on any page, it:

1. Grabs `window.location.href`
2. Sends a `POST` request to `<CloudFront-URL>/api/articles` with body `{ "url": "<current-url>" }`
3. Creates a small fixed-position toast notification (injected into the page DOM) that shows:
   - On success: "✓ Saved to Gist" with a green accent
   - On failure: "✗ Could not save" with a red accent
4. The toast auto-dismisses after 3 seconds with a fade-out animation
5. All styles are inline so it works on any website without CSS conflicts

The bookmarklet URL will need to be updated after CDK deploy with the actual CloudFront URL.

---

### 6. API (HTTP POST)

The `POST /api/articles` endpoint serves as both the bookmarklet backend and a general-purpose API. Any HTTP client can post to it:

```bash
curl -X POST https://<cloudfront-url>/api/articles \
  -H "Content-Type: application/json" \
  -d '{"url": "https://example.com/interesting-article"}'
```

No authentication is required (this is a personal tool). If you want to add a simple API key later, the architecture supports adding a Lambda authorizer.

---

## Development & Deployment Instructions

Include these in the `README.md`:

### Prerequisites
- Node.js 20+
- AWS CLI configured with credentials
- AWS CDK CLI (`npm install -g aws-cdk`)
- AWS account with Bedrock access enabled for Claude Sonnet in your region (us-east-1 recommended)

### First-time Setup
```bash
# Install dependencies
cd cdk && npm install
cd ../backend && npm install

# Bootstrap CDK (one-time per account/region)
cdk bootstrap

# Deploy
cd cdk
cdk deploy
```

### After Deploy
1. Note the CloudFront URL and API Gateway URL from CDK outputs
2. Update the bookmarklet URL in `frontend/bookmarklet.html` with the CloudFront URL
3. Redeploy frontend if bookmarklet URL was updated: `cdk deploy`
4. Visit the CloudFront URL to use the app
5. Visit `<cloudfront-url>/bookmarklet.html` to install the bookmarklet

### Tear Down
```bash
cd cdk
cdk destroy
```

---

## Coding Standards

**IMPORTANT:** Before writing any code, read the `coding-standards.md` file in the project root. This file contains the project's design and coding guidelines that must be followed throughout all implementation. Apply these standards to all frontend, backend, CDK, and configuration code. If any guidance in this prompt conflicts with `coding-standards.md`, the coding standards file takes precedence.

---

## Additional Notes

- **No authentication**: This is a personal productivity tool. Keep it simple. Authentication can be added later via Cognito if needed.
- **Error resilience**: The postArticle Lambda should handle edge cases gracefully — pages that block scraping, paywalled content, PDFs, etc. Return a helpful error rather than crashing.
- **Cost efficiency**: Bedrock pay-per-use, DynamoDB on-demand, Lambda pay-per-invocation, S3 + CloudFront minimal cost. This should be pennies per month for personal use.
- **Region**: Default to `us-east-1` where Bedrock Claude models are available.
- **Testing**: Include a simple test script (`test.sh`) that curls the API with a sample URL to verify the deployment works end-to-end.
