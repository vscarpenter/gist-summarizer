import { BedrockRuntimeClient, InvokeModelCommand } from "@aws-sdk/client-bedrock-runtime";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb";
import crypto from "crypto";

const MAX_CONTENT_LENGTH = 6000;
const FETCH_TIMEOUT_MS = 10_000;
const BEDROCK_MAX_TOKENS = 300;

const bedrockClient = new BedrockRuntimeClient();
const dynamoClient = DynamoDBDocumentClient.from(new DynamoDBClient());

const corsHeaders = {
  "Access-Control-Allow-Origin": process.env.ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function respond(statusCode, body) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json", ...corsHeaders },
    body: JSON.stringify(body),
  };
}

function parseAndValidateUrl(body) {
  const parsed = JSON.parse(body || "{}");
  const urlString = parsed.url;

  if (!urlString) {
    return { error: "Invalid URL. Please provide a valid HTTP or HTTPS URL." };
  }

  try {
    const url = new URL(urlString);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return { error: "Invalid URL. Please provide a valid HTTP or HTTPS URL." };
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
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; GistBot/1.0; +https://gist-summarizer.example.com)",
      },
    });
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
  // Try to narrow down to the main content area first
  const articleMatch = html.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
  const mainMatch = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
  const contentHtml = articleMatch?.[1] || mainMatch?.[1] || html;

  const cleaned = contentHtml
    // Remove elements that are never useful content
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<nav[\s\S]*?<\/nav>/gi, "")
    .replace(/<footer[\s\S]*?<\/footer>/gi, "")
    .replace(/<header[\s\S]*?<\/header>/gi, "")
    // Strip remaining HTML tags
    .replace(/<[^>]+>/g, " ")
    // Collapse whitespace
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
  if (event.requestContext?.http?.method === "OPTIONS" || event.httpMethod === "OPTIONS") {
    return respond(200, {});
  }

  const validation = parseAndValidateUrl(event.body);
  if (validation.error) {
    return respond(400, { error: validation.error });
  }

  let html;
  try {
    html = await fetchArticleHtml(validation.url);
  } catch {
    return respond(502, { error: "Could not fetch article" });
  }

  const title = extractTitle(html);
  const content = extractTextContent(html);

  let summary;
  try {
    summary = await summarizeWithBedrock(title, content);
  } catch {
    return respond(502, { error: "Summarization failed" });
  }

  try {
    const article = buildArticleRecord(validation.url, title, summary);
    await storeArticle(article);
    return respond(201, article);
  } catch (error) {
    return respond(500, { error: error.message });
  }
}
