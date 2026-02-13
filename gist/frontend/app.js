/* ===== Constants ===== */
const API_BASE = '/api';
const DEBOUNCE_MS = 300;
const PAGE_SIZE = 20;

const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const SECONDS_PER_DAY = 86400;
const SECONDS_PER_WEEK = 604800;

/* ===== State ===== */
let lastKey = null;
let isLoading = false;

/* ===== DOM References ===== */
const form = document.getElementById('article-form');
const urlInput = document.getElementById('url-input');
const errorDiv = document.getElementById('error-message');
const searchInput = document.getElementById('search-input');
const articleList = document.getElementById('article-list');
const loadingDiv = document.getElementById('loading');
const loadMoreBtn = document.getElementById('load-more-btn');

/* ===== Initialization ===== */
function init() {
  form.addEventListener('submit', submitArticle);
  searchInput.addEventListener('input', debounce(handleSearch, DEBOUNCE_MS));
  loadMoreBtn.addEventListener('click', () => loadArticles(true));
  loadArticles();
}

document.addEventListener('DOMContentLoaded', init);

/* ===== Article Submission ===== */
async function submitArticle(event) {
  event.preventDefault();
  const url = urlInput.value.trim();
  if (!url) return;

  hideError();
  showLoading();
  setFormDisabled(true);

  try {
    const response = await fetch(`${API_BASE}/articles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });

    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error || `Request failed (${response.status})`);
    }

    const article = await response.json();
    const card = createArticleCard(article);
    articleList.prepend(card);
    urlInput.value = '';
    removeEmptyState();
  } catch (err) {
    showError(err.message);
  } finally {
    hideLoading();
    setFormDisabled(false);
  }
}

/* ===== Load Articles ===== */
async function loadArticles(append = false) {
  if (isLoading) return;
  isLoading = true;

  if (!append) showLoading();

  try {
    let endpoint = `${API_BASE}/articles?limit=${PAGE_SIZE}`;
    if (append && lastKey) {
      endpoint += `&lastKey=${encodeURIComponent(lastKey)}`;
    }

    const response = await fetch(endpoint);
    if (!response.ok) throw new Error(`Failed to load articles (${response.status})`);

    const data = await response.json();
    const articles = data.articles || [];
    lastKey = data.lastKey || null;

    if (!append) articleList.innerHTML = '';
    renderArticles(articles);
    toggleLoadMoreButton(lastKey !== null);

    if (!append && articles.length === 0) showEmptyState();
  } catch (err) {
    showError(err.message);
  } finally {
    isLoading = false;
    hideLoading();
  }
}

/* ===== Search ===== */
function handleSearch() {
  const query = searchInput.value.trim();
  if (!query) {
    loadArticles();
    return;
  }
  searchArticles(query);
}

async function searchArticles(query) {
  if (isLoading) return;
  isLoading = true;
  showLoading();

  try {
    const endpoint = `${API_BASE}/search?q=${encodeURIComponent(query)}`;
    const response = await fetch(endpoint);
    if (!response.ok) throw new Error(`Search failed (${response.status})`);

    const data = await response.json();
    const articles = data.articles || [];

    articleList.innerHTML = '';
    renderArticles(articles);
    toggleLoadMoreButton(false);

    if (articles.length === 0) showEmptyState('No results found.');
  } catch (err) {
    showError(err.message);
  } finally {
    isLoading = false;
    hideLoading();
  }
}

/* ===== Article Card Builder ===== */
function createArticleCard(article) {
  const card = document.createElement('div');
  card.className = 'article-card';

  const title = document.createElement('h3');
  title.textContent = article.title || 'Untitled';

  const summary = document.createElement('p');
  summary.className = 'summary';
  summary.textContent = article.summary || '';

  const meta = buildMetaRow(article);

  card.append(title, summary, meta);
  return card;
}

function buildMetaRow(article) {
  const meta = document.createElement('div');
  meta.className = 'meta';

  if (article.domain) {
    const domain = document.createElement('span');
    domain.textContent = article.domain;
    meta.appendChild(domain);
  }

  if (article.createdAt) {
    const date = document.createElement('span');
    date.textContent = formatRelativeDate(article.createdAt);
    meta.appendChild(date);
  }

  if (article.url) {
    try {
      const parsed = new URL(article.url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        const link = document.createElement('a');
        link.href = article.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'Read Original';
        meta.appendChild(link);
      }
    } catch {
      // Invalid URL — skip the link
    }
  }

  return meta;
}

/* ===== Relative Date Formatting ===== */
function formatRelativeDate(isoString) {
  const now = Date.now();
  const then = new Date(isoString).getTime();
  const secondsAgo = Math.floor((now - then) / 1000);

  if (secondsAgo < SECONDS_PER_MINUTE) return 'just now';
  if (secondsAgo < SECONDS_PER_HOUR) return pluralize(Math.floor(secondsAgo / SECONDS_PER_MINUTE), 'minute');
  if (secondsAgo < SECONDS_PER_DAY) return pluralize(Math.floor(secondsAgo / SECONDS_PER_HOUR), 'hour');
  if (secondsAgo < SECONDS_PER_WEEK * 4) return pluralize(Math.floor(secondsAgo / SECONDS_PER_DAY), 'day');

  const weeksAgo = Math.floor(secondsAgo / SECONDS_PER_WEEK);
  if (weeksAgo < 8) return pluralize(weeksAgo, 'week');

  return new Date(isoString).toLocaleDateString();
}

function pluralize(count, unit) {
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

/* ===== Rendering Helpers ===== */
function renderArticles(articles) {
  const fragment = document.createDocumentFragment();
  for (const article of articles) {
    fragment.appendChild(createArticleCard(article));
  }
  articleList.appendChild(fragment);
}

function showEmptyState(message = 'No articles yet. Paste a URL above to get started.') {
  const empty = document.createElement('div');
  empty.className = 'empty-state';
  empty.textContent = message;
  articleList.appendChild(empty);
}

function removeEmptyState() {
  const empty = articleList.querySelector('.empty-state');
  if (empty) empty.remove();
}

/* ===== Error Display ===== */
function showError(message) {
  errorDiv.textContent = message;
  errorDiv.hidden = false;
}

function hideError() {
  errorDiv.textContent = '';
  errorDiv.hidden = true;
}

/* ===== Loading Display ===== */
function showLoading() {
  loadingDiv.hidden = false;
}

function hideLoading() {
  loadingDiv.hidden = true;
}

/* ===== UI Toggles ===== */
function setFormDisabled(disabled) {
  urlInput.disabled = disabled;
  form.querySelector('button').disabled = disabled;
}

function toggleLoadMoreButton(visible) {
  loadMoreBtn.hidden = !visible;
}

/* ===== Utilities ===== */
function debounce(fn, delay) {
  let timer;
  return function (...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), delay);
  };
}
