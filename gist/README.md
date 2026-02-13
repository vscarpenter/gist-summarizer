# Gist — Article Summarizer

A serverless article summarizer that fetches web articles, generates AI-powered summaries using AWS Bedrock (Claude), and stores them for search and retrieval.

## Architecture

```
Static Frontend (S3 + CloudFront)
        │
        ▼
  CloudFront CDN ──── /api/* ────► API Gateway (REST)
        │                              │
        │                              ▼
   S3 (static)                   Lambda Functions
                                  │           │
                                  ▼           ▼
                              Bedrock     DynamoDB
                              (Claude)
```

**Key design decision:** CloudFront serves both the static frontend (default origin) and the API (`/api/*` origin). This eliminates CORS for the main app since both share the same domain.

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | Vanilla HTML, CSS, JavaScript |
| Hosting | S3 + CloudFront CDN |
| API | API Gateway (REST) |
| Backend | AWS Lambda (Node.js 20.x) |
| AI | AWS Bedrock — Claude Sonnet |
| Database | DynamoDB |
| IaC | AWS CDK (TypeScript) |

## Prerequisites

- Node.js 20+
- AWS CLI configured with credentials
- AWS CDK CLI (`npm install -g aws-cdk`)
- AWS account with Bedrock access enabled for Claude Sonnet in us-east-1

## Getting Started

### Install Dependencies

```bash
cd cdk && npm install
cd ../backend && npm install
```

### Bootstrap CDK (one-time per account/region)

```bash
cd cdk
npx cdk bootstrap
```

### Deploy

```bash
cd cdk
npx cdk deploy
```

Note the outputs:
- **CloudFrontURL** — your app URL
- **ApiGatewayURL** — the direct API endpoint
- **S3BucketName** — the frontend bucket

### After Deploy

1. Update the bookmarklet URL in `frontend/bookmarklet.html` — replace `REPLACE_WITH_CLOUDFRONT_URL` with your CloudFront URL
2. Redeploy to update the bookmarklet: `cd cdk && npx cdk deploy`
3. Visit the CloudFront URL to use the app
4. Visit `<cloudfront-url>/bookmarklet.html` to install the bookmarklet

## Usage

### Web App

1. Paste an article URL into the input field and click **Summarize**
2. The app fetches the article, generates an AI summary, and displays it as a card
3. Use the search bar to filter saved summaries by keyword
4. Click **Read Original** on any card to open the source article

### Bookmarklet

Install the bookmarklet from `<cloudfront-url>/bookmarklet.html`. When browsing any article, click the bookmarklet to save and summarize it instantly.

### API

```bash
# Summarize an article
curl -X POST https://<cloudfront-url>/api/articles \
  -H "Content-Type: application/json" \
  -d '{"url": "https://example.com/article"}'

# List articles (paginated)
curl https://<cloudfront-url>/api/articles?limit=20

# Search summaries
curl https://<cloudfront-url>/api/search?q=keyword
```

## Testing

Run the end-to-end test script after deploying:

```bash
chmod +x test.sh
./test.sh https://<your-cloudfront-url>
```

## Tear Down

```bash
cd cdk
npx cdk destroy
```

## Project Structure

```
gist/
├── cdk/                        # AWS CDK infrastructure
│   ├── bin/gist.ts            # CDK app entry point
│   ├── lib/gist-stack.ts      # All AWS resources
│   ├── cdk.json
│   ├── tsconfig.json
│   └── package.json
├── backend/
│   ├── lambdas/
│   │   ├── postArticle.mjs    # POST /api/articles
│   │   ├── getArticles.mjs    # GET /api/articles
│   │   └── searchArticles.mjs # GET /api/search
│   └── package.json
├── frontend/
│   ├── index.html             # Main SPA
│   ├── styles.css             # Styles
│   ├── app.js                 # Frontend logic
│   └── bookmarklet.html       # Bookmarklet installer
├── test.sh                    # E2E test script
├── README.md
└── package.json
```
