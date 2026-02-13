#!/bin/bash
# End-to-end test for the Gist API
# Usage: ./test.sh <cloudfront-url>
# Example: ./test.sh https://d1234abcdef.cloudfront.net

set -euo pipefail

BASE_URL="${1:?Usage: ./test.sh <cloudfront-url>}"
TEST_ARTICLE_URL="https://en.wikipedia.org/wiki/Rubber_duck_debugging"

echo "=== Gist API End-to-End Test ==="
echo "Base URL: ${BASE_URL}"
echo ""

# Test 1: POST /api/articles — submit an article for summarization
echo "--- Test 1: POST /api/articles ---"
POST_RESPONSE=$(curl -s -w "\n%{http_code}" -X POST "${BASE_URL}/api/articles" \
  -H "Content-Type: application/json" \
  -d "{\"url\": \"${TEST_ARTICLE_URL}\"}")

HTTP_CODE=$(echo "$POST_RESPONSE" | tail -1)
BODY=$(echo "$POST_RESPONSE" | sed '$d')

if [ "$HTTP_CODE" -eq 201 ]; then
  echo "PASS: Article created (HTTP 201)"
  echo "Response: ${BODY}" | head -c 500
  echo ""
else
  echo "FAIL: Expected HTTP 201, got ${HTTP_CODE}"
  echo "Response: ${BODY}"
  exit 1
fi

echo ""

# Test 2: GET /api/articles — list articles
echo "--- Test 2: GET /api/articles ---"
GET_RESPONSE=$(curl -s -w "\n%{http_code}" "${BASE_URL}/api/articles?limit=5")

HTTP_CODE=$(echo "$GET_RESPONSE" | tail -1)
BODY=$(echo "$GET_RESPONSE" | sed '$d')

if [ "$HTTP_CODE" -eq 200 ]; then
  echo "PASS: Articles listed (HTTP 200)"
  ARTICLE_COUNT=$(echo "$BODY" | python3 -c "import sys,json; print(len(json.load(sys.stdin)['articles']))" 2>/dev/null || echo "?")
  echo "Articles returned: ${ARTICLE_COUNT}"
else
  echo "FAIL: Expected HTTP 200, got ${HTTP_CODE}"
  echo "Response: ${BODY}"
  exit 1
fi

echo ""

# Test 3: GET /api/search — search for articles
echo "--- Test 3: GET /api/search?q=rubber ---"
SEARCH_RESPONSE=$(curl -s -w "\n%{http_code}" "${BASE_URL}/api/search?q=rubber")

HTTP_CODE=$(echo "$SEARCH_RESPONSE" | tail -1)
BODY=$(echo "$SEARCH_RESPONSE" | sed '$d')

if [ "$HTTP_CODE" -eq 200 ]; then
  echo "PASS: Search completed (HTTP 200)"
  RESULT_COUNT=$(echo "$BODY" | python3 -c "import sys,json; print(len(json.load(sys.stdin)['articles']))" 2>/dev/null || echo "?")
  echo "Results found: ${RESULT_COUNT}"
else
  echo "FAIL: Expected HTTP 200, got ${HTTP_CODE}"
  echo "Response: ${BODY}"
  exit 1
fi

echo ""

# Test 4: POST /api/articles with invalid URL — should return 400
echo "--- Test 4: POST /api/articles (invalid URL) ---"
ERROR_RESPONSE=$(curl -s -w "\n%{http_code}" -X POST "${BASE_URL}/api/articles" \
  -H "Content-Type: application/json" \
  -d '{"url": "not-a-url"}')

HTTP_CODE=$(echo "$ERROR_RESPONSE" | tail -1)

if [ "$HTTP_CODE" -eq 400 ]; then
  echo "PASS: Invalid URL rejected (HTTP 400)"
else
  echo "FAIL: Expected HTTP 400, got ${HTTP_CODE}"
  exit 1
fi

echo ""
echo "=== All tests passed ==="
