import { BedrockRuntimeClient, InvokeModelCommand } from "@aws-sdk/client-bedrock-runtime";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb";
import crypto from "crypto";
import { respond, isOptionsRequest, logRequest, logError } from "./httpHelpers.mjs";

const MAX_CONTENT_LENGTH = 6000;
const MAX_RESPONSE_BYTES = 5_000_000;
const FETCH_TIMEOUT_MS = 10_000;
const BEDROCK_MAX_TOKENS = 300;

const bedrockClient = new BedrockRuntimeClient();
const dynamoClient = DynamoDBDocumentClient.from(new DynamoDBClient());

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
]);

function isBlockedHost(hostname) {
  if (BLOCKED_HOSTNAMES.has(hostname)) return true;

  // Reject raw IP addresses in private/reserved ranges
  const ipMatch = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ipMatch) return false;

  const [, a, b] = ipMatch.map(Number);
  return (
    a === 0 ||                         // 0.0.0.0/8
    a === 10 ||                        // 10.0.0.0/8 (RFC 1918)
    a === 127 ||                       // 127.0.0.0/8 (loopback)
    (a === 169 && b === 254) ||        // 169.254.0.0/16 (link-local / AWS metadata)
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 (RFC 1918)
    (a === 192 && b === 168)           // 192.168.0.0/16 (RFC 1918)
  );
}

function hasJsonContentType(event) {
  const contentType = event.headers?.["content-type"] || event.headers?.["Content-Type"] || "";
  return contentType.startsWith("application/json");
}

function parseAndValidateUrl(body) {
  let parsed;
  try {
    parsed = JSON.parse(body || "{}");
  } catch {
    return { error: "Invalid request body." };
  }

  const urlString = parsed.url;
  if (!urlString) {
    return { error: "Invalid URL. Please provide a valid HTTP or HTTPS URL." };
  }

  try {
    const url = new URL(urlString);

    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return { error: "Invalid URL. Please provide a valid HTTP or HTTPS URL." };
    }

    if (isBlockedHost(url.hostname)) {
      return { error: "URLs pointing to private or reserved addresses are not allowed." };
    }

    return { url: urlString };
  } catch {
    return { error: "Invalid URL. Please provide a valid HTTP or HTTPS URL." };
  }
}

async function fetchArticleHtml(url) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; GistBot/1.0)",
      },
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const contentLength = response.headers.get("content-length");
    if (contentLength && parseInt(contentLength, 10) > MAX_RESPONSE_BYTES) {
      throw new Error("Response too large");
    }

    return await response.text();
  } finally {
    clearTimeout(timeoutId);
  }
}

function extractTitle(html) {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match ? match[1].trim() : "Untitled";
}

function extractTextContent(html) {
  const articleMatch = html.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
  const mainMatch = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
  const contentHtml = articleMatch?.[1] || mainMatch?.[1] || html;

  const cleaned = contentHtml
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<nav[\s\S]*?<\/nav>/gi, "")
    .replace(/<footer[\s\S]*?<\/footer>/gi, "")
    .replace(/<header[\s\S]*?<\/header>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return cleaned.slice(0, MAX_CONTENT_LENGTH);
}

function buildSummarizationPrompt(title, content) {
  return (
    "Summarize the following article in one concise paragraph (4-6 sentences). " +
    "Focus on the key points and main takeaway. Do not include any preamble like " +
    "'Here is a summary' \u2014 just provide the summary directly.\n\n" +
    `Article Title: ${title}\n\n` +
    `Article Content:\n${content}`
  );
}

async function summarizeWithBedrock(title, content) {
  const command = new InvokeModelCommand({
    modelId: process.env.BEDROCK_MODEL_ID,
    contentType: "application/json",
    accept: "application/json",
    body: JSON.stringify({
      anthropic_version: "bedrock-2023-05-31",
      max_tokens: BEDROCK_MAX_TOKENS,
      messages: [{ role: "user", content: buildSummarizationPrompt(title, content) }],
    }),
  });

  const response = await bedrockClient.send(command);
  const responseBody = JSON.parse(new TextDecoder().decode(response.body));
  return responseBody.content[0].text;
}

function buildArticleRecord(url, title, summary) {
  const domain = new URL(url).hostname.replace(/^www\./, "");

  return {
    id: crypto.randomUUID(),
    pk: "ARTICLE",
    url,
    title,
    domain,
    summary,
    createdAt: new Date().toISOString(),
    searchText: `${title} ${summary}`.toLowerCase(),
  };
}

async function storeArticle(article) {
  await dynamoClient.send(
    new PutCommand({ TableName: process.env.TABLE_NAME, Item: article })
  );
}

export async function handler(event) {
  if (isOptionsRequest(event)) {
    return respond(200, {});
  }

  const requestId = logRequest(event);

  if (!hasJsonContentType(event)) {
    return respond(400, { error: "Content-Type must be application/json" });
  }

  const validation = parseAndValidateUrl(event.body);
  if (validation.error) {
    return respond(400, { error: validation.error });
  }

  let html;
  try {
    html = await fetchArticleHtml(validation.url);
  } catch (error) {
    logError(requestId, "article_fetch_failed", { url: validation.url, error: error.message });
    if (error.name === "AbortError") {
      return respond(504, { error: "Article fetch timed out" });
    }
    return respond(502, { error: "Could not fetch article" });
  }

  const title = extractTitle(html);
  const content = extractTextContent(html);

  let summary;
  try {
    summary = await summarizeWithBedrock(title, content);
  } catch (error) {
    logError(requestId, "bedrock_summarization_failed", { url: validation.url, error: error.message });
    return respond(502, { error: "Summarization failed" });
  }

  try {
    const article = buildArticleRecord(validation.url, title, summary);
    await storeArticle(article);
    return respond(201, article);
  } catch (error) {
    logError(requestId, "dynamodb_write_failed", { url: validation.url, error: error.message });
    return respond(500, { error: "Failed to store article" });
  }
}
