'use strict';

const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');

const cdp = require('./cdp');
const { convertBody, looksLikeJson, resolveOutputDir, validateConfig } = require('./config');
const { uploadCrawlResult } = require('./ftp');
const {
  buildHtmlCaptureExpression,
  buildHtmlRenderedCaptureExpression,
  buildHtmlParseExpression,
  decodeResponseBuffer,
  detectCharsetFromBytes,
  getCharsetFromContentType,
  normalizeCharsetLabel,
  readResponseText,
  resolveHtmlDetailTarget,
  resolveHtmlUrl
} = require('./html');

const RESPONSE_TEXT_HELPER_SOURCE = [
  normalizeCharsetLabel,
  getCharsetFromContentType,
  detectCharsetFromBytes,
  decodeResponseBuffer,
  readResponseText
].map((fn) => fn.toString()).join('\n');

const RESPONSE_PREVIEW_LIMIT = 120000;
const keptTargets = new Map();

class CrawlError extends Error {
  constructor(message, code = 'CRAWL_FAILED', details = {}) {
    super(message);
    this.name = 'CrawlError';
    this.code = code;
    this.details = details;
  }
}

function createTaskStoppedError() {
  return new CrawlError('任务已停止', 'TASK_STOPPED');
}

function throwIfStopped(signal) {
  if (signal && signal.aborted) {
    throw createTaskStoppedError();
  }
}

function sleepWithSignal(signal, sleepFn, ms) {
  if (!signal) {
    return sleepFn(ms);
  }
  throwIfStopped(signal);
  return new Promise((resolve, reject) => {
    let timer = null;
    const onAbort = () => {
      cleanup();
      reject(createTaskStoppedError());
    };
    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
    };
    timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    if (typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function isStoppedError(error) {
  return Boolean(error && error.code === 'TASK_STOPPED');
}

function getRetryCount(config) {
  const value = Number(config && config.retryCount);
  return Number.isFinite(value) ? Math.min(5, Math.max(0, Math.round(value))) : 2;
}

function getRetryDelayMs(config) {
  const value = Number(config && config.retryDelayMs);
  return Number.isFinite(value) ? Math.min(10000, Math.max(0, Math.round(value))) : 800;
}

function isRetryableError(error) {
  if (!error) {
    return false;
  }
  const code = error.code || '';
  if (['AUTH_REQUIRED', 'HTML_SCRIPT_ERROR', 'VALIDATION_ERROR', 'TASK_STOPPED', 'CDP_UNAVAILABLE'].includes(code)) {
    return false;
  }
  if (code === 'REQUEST_FAILED' || code === 'HTML_RENDER_FAILED') {
    return true;
  }
  if (code === 'HTTP_ERROR') {
    const responseStatus = error.details && error.details.response
      ? Number(error.details.response.status)
      : 0;
    return responseStatus >= 500 || responseStatus === 408 || responseStatus === 429;
  }
  return /超时|timeout|ECONN|socket|Failed to fetch|NetworkError|Load failed/i.test(String(error.message || ''));
}

async function withRetries(task, {
  retries = 0,
  delayMs = 0,
  signal,
  sleepFn = cdp.sleep,
  log = () => {},
  label = '请求'
} = {}) {
  const attempts = Math.max(1, retries + 1);
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    throwIfStopped(signal);
    try {
      return await task(attempt);
    } catch (error) {
      lastError = error;
      if (isStoppedError(error) || (signal && signal.aborted)) {
        throw createTaskStoppedError();
      }
      if (attempt >= attempts || !isRetryableError(error)) {
        throw error;
      }
      const message = error && error.message ? error.message : String(error);
      log(`${label}失败（${message}），${delayMs > 0 ? `${delayMs}ms 后` : ''}第 ${attempt} 次重试...`);
      if (delayMs > 0) {
        await sleepWithSignal(signal, sleepFn, delayMs);
      }
    }
  }
  throw lastError;
}

function getUrlOrigin(value) {
  try {
    return new URL(String(value || '')).origin;
  } catch (error) {
    return '';
  }
}

function pad(value) {
  return String(value).padStart(2, '0');
}

function formatFileStamp(date) {
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate())
  ].join('') + '-' + [pad(date.getHours()), pad(date.getMinutes()), pad(date.getSeconds())].join('');
}

function matchesKeywords(text, keywords) {
  const haystack = String(text || '').toLowerCase();
  return (keywords || []).some((keyword) => {
    const needle = String(keyword || '').trim().toLowerCase();
    return needle && haystack.includes(needle);
  });
}

function isAuthSnapshot(snapshot, keywords) {
  return matchesKeywords(`${snapshot.url || ''} ${snapshot.title || ''}`, keywords);
}

function isAuthResponse(response, keywords) {
  if (!response) {
    return false;
  }

  if (response.status === 401 || response.status === 403) {
    return true;
  }

  const contentType = String(response.contentType || '').toLowerCase();
  if (contentType.includes('text/html')) {
    return matchesKeywords(String(response.text || '').slice(0, 4000), keywords);
  }

  return false;
}

function buildRequestExpression(config) {
  const method = String(config.method || 'GET').toUpperCase();
  const bodyType = config.bodyType || 'json';
  const preparedBody = !['GET', 'HEAD'].includes(method) && config.body
    ? convertBody(config.body, bodyType)
    : '';
  const request = {
    apiUrl: config.apiUrl,
    method: config.method,
    queryParams: config.queryParams,
    headers: config.headers,
    body: preparedBody,
    bodyType,
    timeoutMs: config.timeoutMs
  };

  return `(async () => {
    const request = ${JSON.stringify(request)};
    ${RESPONSE_TEXT_HELPER_SOURCE}
    const url = new URL(request.apiUrl, location.href);

    for (const item of request.queryParams) {
      if (item.key) {
        url.searchParams.append(item.key, item.value == null ? '' : String(item.value));
      }
    }

    const headers = {};
    for (const item of request.headers) {
      if (item.key) {
        headers[item.key] = item.value == null ? '' : String(item.value);
      }
    }

    const method = request.method.toUpperCase();
    let body;
    if (!['GET', 'HEAD'].includes(method) && request.body) {
      body = request.body;
      const hasContentType = Object.keys(headers).some((key) => key.toLowerCase() === 'content-type');
      if (!hasContentType) {
        const defaultContentTypes = {
          json: 'application/json',
          form: 'application/x-www-form-urlencoded',
          text: 'text/plain;charset=UTF-8'
        };
        headers['Content-Type'] = defaultContentTypes[request.bodyType] || defaultContentTypes.json;
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);
    const requestSnapshot = {
      method,
      url: url.toString(),
      headers,
      body: body || ''
    };

    try {
      const res = await fetch(url.toString(), {
        method,
        headers,
        body,
        credentials: 'include',
        signal: controller.signal
      });

      const text = await readResponseText(res);
      return {
        ok: res.ok,
        status: res.status,
        statusText: res.statusText,
        url: res.url,
        contentType: res.headers.get('content-type') || '',
        headers: Array.from(res.headers.entries()),
        text,
        request: requestSnapshot
      };
    } catch (error) {
      return {
        ok: false,
        status: 0,
        statusText: '',
        url: url.toString(),
        contentType: '',
        headers: [],
        request: requestSnapshot,
        error: error && error.name === 'AbortError'
          ? '请求超时（' + request.timeoutMs + 'ms）'
          : String(error)
      };
    } finally {
      clearTimeout(timer);
    }
  })()`;
}

function parseJsonIfPossible(text) {
  try {
    return { isJson: true, value: JSON.parse(text) };
  } catch {
    return { isJson: false, value: text };
  }
}

function redactHeaders(headers) {
  return (headers || []).map((item) => ({
    key: item.key,
    value: /authorization|cookie|token|secret|password/i.test(item.key) ? '***' : item.value
  }));
}

function toRequestPreview(request) {
  if (!request || typeof request !== 'object') {
    return null;
  }

  const headers = Array.isArray(request.headers)
    ? request.headers
    : Object.entries(request.headers || {}).map(([key, value]) => ({ key, value }));

  return {
    method: String(request.method || '').toUpperCase(),
    url: String(request.url || ''),
    headers: redactHeaders(headers.filter((item) => item && item.key)),
    body: request.body == null ? '' : String(request.body)
  };
}

function getByPath(value, dataPath) {
  const segments = String(dataPath == null ? '' : dataPath)
    .trim()
    .replace(/^\$\.?/, '')
    .split('.')
    .map((segment) => segment.trim())
    .filter((segment) => segment !== '');

  if (!segments.length) {
    return value;
  }

  let current = value;
  for (const segment of segments) {
    if (current == null) {
      return undefined;
    }
    current = current[segment];
  }
  return current;
}

function extractListItems(data, listPath) {
  const items = getByPath(data, listPath);
  if (!Array.isArray(items)) {
    throw new CrawlError(
      listPath
        ? `列表响应中未找到数组：${listPath}`
        : '列表响应根节点不是数组，请填写列表数据路径',
      'LIST_PARSE_FAILED'
    );
  }
  return items;
}

function applyIdPlaceholder(value, id) {
  if (value == null) {
    return value;
  }
  return String(value).split('{{id}}').join(String(id));
}

function escapeJsonLiteral(value) {
  return String(value).replace(/[\\"\u0000-\u001f]/g, (char) => {
    switch (char) {
      case '\\':
        return '\\\\';
      case '"':
        return '\\"';
      case '\n':
        return '\\n';
      case '\r':
        return '\\r';
      case '\t':
        return '\\t';
      default:
        return `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`;
    }
  });
}

function buildDetailRequestConfig(detail, timeoutMs, id) {
  const bodyType = detail.bodyType || 'json';
  const placeholderValue = looksLikeJson(detail.body) ? escapeJsonLiteral(id) : String(id);
  const replacedBody = applyIdPlaceholder(detail.body, placeholderValue);
  const body = ['GET', 'HEAD'].includes(detail.method)
    ? ''
    : convertBody(replacedBody, bodyType);

  return {
    apiUrl: applyIdPlaceholder(detail.apiUrl, id),
    method: detail.method,
    queryParams: detail.queryParams.map((item) => ({
      key: applyIdPlaceholder(item.key, id),
      value: applyIdPlaceholder(item.value, id)
    })),
    headers: detail.headers.map((item) => ({
      key: applyIdPlaceholder(item.key, id),
      value: applyIdPlaceholder(item.value, id)
    })),
    body,
    bodyType,
    timeoutMs
  };
}

function replacePaginationPlaceholders(value, page, pageSize) {
  if (value == null) {
    return value;
  }
  return String(value)
    .split('{{page}}').join(String(page))
    .split('{{pageSize}}').join(String(pageSize));
}

function parsePaginationTotal(value) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      return null;
    }
    const number = Number(trimmed);
    return Number.isSafeInteger(number) ? number : null;
  }
  return null;
}

function updateUrlPaginationParams(apiUrl, pageUrl, pagination, page, pageSize) {
  let url;
  try {
    url = new URL(apiUrl, pageUrl || 'http://localhost');
  } catch {
    return apiUrl;
  }

  let changed = false;
  if (pagination.pageParam && url.searchParams.has(pagination.pageParam)) {
    url.searchParams.set(pagination.pageParam, String(page));
    changed = true;
  }
  if (pagination.pageSizeParam && url.searchParams.has(pagination.pageSizeParam)) {
    url.searchParams.set(pagination.pageSizeParam, String(pageSize));
    changed = true;
  }
  return changed ? url.toString() : apiUrl;
}

function updateJsonBodyPagination(body, pagination, page, pageSize) {
  const converted = convertBody(body, 'json');
  if (!converted) {
    return '';
  }

  const parsed = JSON.parse(converted);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return converted;
  }

  const updateField = (key, value) => {
    if (!key || !Object.prototype.hasOwnProperty.call(parsed, key)) {
      return;
    }
    if (typeof parsed[key] === 'number') {
      parsed[key] = value;
    } else if (typeof parsed[key] === 'string') {
      parsed[key] = String(value);
    }
  };

  updateField(pagination.pageParam, page);
  updateField(pagination.pageSizeParam, pageSize);
  return JSON.stringify(parsed);
}

function buildPageRequestConfig(config, pageNumber) {
  const pagination = config.pagination || {};
  const page = Number(pageNumber);
  const pageSize = Number(pagination.pageSize) || 10;
  const method = String(config.method || 'GET').toUpperCase();
  const paginationValues = {
    pageParam: String(pagination.pageParam || 'page').trim(),
    pageSizeParam: String(pagination.pageSizeParam || '').trim()
  };

  let apiUrl = String(replacePaginationPlaceholders(config.apiUrl || '', page, pageSize));
  apiUrl = updateUrlPaginationParams(apiUrl, config.pageUrl, paginationValues, page, pageSize);

  const queryParams = (config.queryParams || []).map((item) => {
    const next = {
      key: replacePaginationPlaceholders(item.key, page, pageSize),
      value: replacePaginationPlaceholders(item.value, page, pageSize)
    };
    const key = String(next.key || '').trim();
    if (paginationValues.pageParam && key === paginationValues.pageParam) {
      next.value = String(page);
    }
    if (paginationValues.pageSizeParam && key === paginationValues.pageSizeParam) {
      next.value = String(pageSize);
    }
    return next;
  });

  const headers = (config.headers || []).map((item) => {
    const next = {
      key: replacePaginationPlaceholders(item.key, page, pageSize),
      value: replacePaginationPlaceholders(item.value, page, pageSize)
    };
    const key = String(next.key || '').trim();
    if (paginationValues.pageParam && key === paginationValues.pageParam) {
      next.value = String(page);
    }
    if (paginationValues.pageSizeParam && key === paginationValues.pageSizeParam) {
      next.value = String(pageSize);
    }
    return next;
  });

  let body = '';
  if (!['GET', 'HEAD'].includes(method) && config.body) {
    const bodyType = config.bodyType || 'json';
    const replaced = replacePaginationPlaceholders(config.body, page, pageSize);
    if (bodyType === 'json') {
      body = updateJsonBodyPagination(replaced, paginationValues, page, pageSize);
    } else if (bodyType === 'form') {
      const params = new URLSearchParams(convertBody(replaced, 'form'));
      if (paginationValues.pageParam && params.has(paginationValues.pageParam)) {
        params.set(paginationValues.pageParam, String(page));
      }
      if (paginationValues.pageSizeParam && params.has(paginationValues.pageSizeParam)) {
        params.set(paginationValues.pageSizeParam, String(pageSize));
      }
      body = params.toString();
    } else {
      body = replaced;
    }
  }

  return {
    apiUrl,
    method,
    queryParams,
    headers,
    body,
    bodyType: config.bodyType || 'json',
    timeoutMs: config.timeoutMs
  };
}

function summarizeRequest(requestConfig, pageUrl, sentRequest) {
  const preview = toRequestPreview(sentRequest);
  const configuredHeaders = redactHeaders((requestConfig.headers || []).filter((item) => item.key));
  const body = preview ? preview.body : (requestConfig.body || '');

  return {
    pageUrl,
    apiUrl: requestConfig.apiUrl,
    url: preview ? preview.url : '',
    method: preview && preview.method ? preview.method : requestConfig.method,
    queryParams: (requestConfig.queryParams || []).filter((item) => item.key),
    headers: preview ? preview.headers : configuredHeaders,
    bodyType: requestConfig.bodyType || 'json',
    bodyBytes: body ? Buffer.byteLength(body, 'utf8') : 0,
    body
  };
}

function toResponsePreview(response) {
  const preview = {
    status: response.status,
    statusText: response.statusText,
    url: response.url,
    contentType: response.contentType,
    preview: String(response.text || '').slice(0, RESPONSE_PREVIEW_LIMIT)
  };
  if (response.error) {
    preview.error = response.error;
  }
  return preview;
}

async function requestListPage({ client, config, pageNumber, snapshot, log, signal }) {
  throwIfStopped(signal);
  const paginated = Boolean(config.pagination.enabled);
  const pageRequestConfig = paginated ? buildPageRequestConfig(config, pageNumber) : config;
  const pageContext = paginated ? { pageNumber } : {};

  if (paginated) {
    log(`请求第 ${pageNumber} 页：${pageRequestConfig.method} ${pageRequestConfig.apiUrl}`);
  } else {
    log(`调用接口：${config.method} ${config.apiUrl}`);
  }

  const startedAt = Date.now();
  const retries = getRetryCount(config);
  const retryDelayMs = getRetryDelayMs(config);
  let response = null;
  for (let attempt = 1; attempt <= retries + 1; attempt += 1) {
    throwIfStopped(signal);
    try {
      response = await cdp.evaluate(client, buildRequestExpression(pageRequestConfig), { signal });
    } catch (error) {
      if (isStoppedError(error) || (signal && signal.aborted)) {
        throw createTaskStoppedError();
      }
      if (attempt > retries) {
        throw error;
      }
      log(`${paginated ? `第 ${pageNumber} 页` : ''}接口请求失败（${error && error.message ? error.message : String(error)}），${retryDelayMs}ms 后第 ${attempt} 次重试...`);
      if (retryDelayMs > 0) {
        await sleepWithSignal(signal, cdp.sleep, retryDelayMs);
      }
      continue;
    }
    if ((!response || response.error) && attempt <= retries) {
      const reason = (response && response.error) || '没有返回内容';
      log(`${paginated ? `第 ${pageNumber} 页` : ''}接口请求失败（${reason}），${retryDelayMs}ms 后第 ${attempt} 次重试...`);
      if (retryDelayMs > 0) {
        await sleepWithSignal(signal, cdp.sleep, retryDelayMs);
      }
      continue;
    }
    break;
  }
  const durationMs = Date.now() - startedAt;

  if (!response) {
    throw new CrawlError(
      paginated ? `第 ${pageNumber} 页接口没有返回内容` : '接口没有返回内容',
      'REQUEST_FAILED',
      paginated ? pageContext : undefined
    );
  }

  pageContext.request = toRequestPreview(response.request);
  pageContext.response = toResponsePreview(response);

  if (response.error) {
    throw new CrawlError(
      paginated ? `第 ${pageNumber} 页接口请求失败：${response.error}` : `接口请求失败：${response.error}`,
      'REQUEST_FAILED',
      paginated ? pageContext : {
        response: pageContext.response,
        request: pageContext.request
      }
    );
  }

  if (response.request && response.request.url) {
    log(`实际请求${paginated ? `（第 ${pageNumber} 页）` : ''}：${response.request.method} ${response.request.url}`);
  }

  if (isAuthResponse(response, config.loginKeywords)) {
    throw new CrawlError(
      paginated
        ? `第 ${pageNumber} 页接口返回 ${response.status}，登录态可能已经失效，请重新登录`
        : `接口返回 ${response.status}，登录态可能已经失效，请重新登录`,
      'AUTH_REQUIRED',
      {
        ...(paginated ? pageContext : {}),
        page: snapshot,
        response: pageContext.response,
        request: pageContext.request
      }
    );
  }

  if (!response.ok) {
    throw new CrawlError(
      `${paginated ? `第 ${pageNumber} 页` : ''}接口返回 HTTP ${response.status} ${response.statusText || ''}`.trim(),
      'HTTP_ERROR',
      paginated ? pageContext : {
        response: pageContext.response,
        request: pageContext.request
      }
    );
  }

  return {
    response,
    parsed: parseJsonIfPossible(String(response.text || '')),
    requestSummary: summarizeRequest(pageRequestConfig, config.pageUrl, response.request),
    pageRequestConfig,
    durationMs
  };
}

async function collectDetails({
  items,
  detail,
  timeoutMs,
  loginKeywords,
  pageUrl,
  pageSnapshot,
  log = () => {},
  fetchDetail,
  sleep = cdp.sleep,
  signal,
  retryCount = 0,
  retryDelayMs = 0
}) {
  throwIfStopped(signal);
  const total = items.length;
  const results = new Array(total);
  const workerCount = Math.min(Math.max(1, detail.concurrency), Math.max(1, total));
  const progressStep = Math.max(1, Math.ceil(total / 10));

  let nextIndex = 0;
  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  let skipped = 0;
  let abortError = null;

  const reportProgress = () => {
    if (processed === total || processed % progressStep === 0) {
      log(`详情采集进度：${processed}/${total}（成功 ${succeeded}，失败 ${failed}，跳过 ${skipped}）`);
    }
  };

  const worker = async () => {
    while (!abortError) {
      throwIfStopped(signal);
      const index = nextIndex;
      nextIndex += 1;
      if (index >= total) {
        return;
      }

      const item = items[index];
      const rawId = getByPath(item, detail.idField);
      const hasId = rawId != null && String(rawId).trim() !== '';

      if (!hasId) {
        skipped += 1;
        processed += 1;
        results[index] = {
          index: index + 1,
          id: null,
          ok: false,
          error: {
            code: 'MISSING_ID',
            message: `列表项中未找到 ID 字段：${detail.idField}`
          }
        };
        log(`跳过第 ${index + 1} 条：未找到 ID 字段 ${detail.idField}`);
        reportProgress();
        continue;
      }

      const id = String(rawId);
      let detailRequest = null;
      const itemStartedAt = Date.now();

      try {
        detailRequest = buildDetailRequestConfig(detail, timeoutMs, id);
        const response = await withRetries(async () => {
          const result = await fetchDetail(detailRequest);
          if (!result) {
            throw new CrawlError('详情接口没有返回内容', 'REQUEST_FAILED');
          }
          if (result.error) {
            throw new CrawlError(`详情接口请求失败：${result.error}`, 'REQUEST_FAILED', {
              response: toResponsePreview(result),
              request: toRequestPreview(result.request)
            });
          }
          if (!result.ok && (Number(result.status) >= 500 || [408, 429].includes(Number(result.status)))) {
            throw new CrawlError(`详情接口返回 HTTP ${result.status} ${result.statusText || ''}`.trim(), 'HTTP_ERROR', {
              response: toResponsePreview(result)
            });
          }
          return result;
        }, {
          retries: retryCount,
          delayMs: retryDelayMs,
          signal,
          sleepFn: sleep,
          log,
          label: `详情 #${index + 1}（${id}）`
        });
        if (abortError) {
          return;
        }
        if (!response) {
          throw new CrawlError('详情接口没有返回内容', 'REQUEST_FAILED');
        }
        if (response.error) {
          throw new CrawlError(`详情接口请求失败：${response.error}`, 'REQUEST_FAILED', {
            response: toResponsePreview(response),
            request: toRequestPreview(response.request)
          });
        }
        if (isAuthResponse(response, loginKeywords)) {
          throw new CrawlError(
            `详情接口返回 ${response.status}，登录态可能已经失效，请重新登录`,
            'AUTH_REQUIRED',
            {
              page: pageSnapshot,
              response: toResponsePreview(response),
              request: toRequestPreview(response.request)
            }
          );
        }

        const parsed = parseJsonIfPossible(String(response.text || ''));
        const durationMs = Date.now() - itemStartedAt;
        const requestSummary = summarizeRequest(detailRequest, pageUrl, response.request);

        if (!response.ok) {
          const message = `详情接口返回 HTTP ${response.status} ${response.statusText || ''}`.trim();
          failed += 1;
          results[index] = {
            index: index + 1,
            id,
            ok: false,
            status: response.status,
            durationMs,
            request: requestSummary,
            response: {
              status: response.status,
              statusText: response.statusText,
              url: response.url,
              contentType: response.contentType,
              isJson: parsed.isJson,
              preview: String(response.text || '').slice(0, RESPONSE_PREVIEW_LIMIT)
            },
            error: {
              code: 'HTTP_ERROR',
              message
            }
          };
          log(`详情 #${index + 1}（${id}）失败：${message}`);
        } else {
          succeeded += 1;
          results[index] = {
            index: index + 1,
            id,
            ok: true,
            status: response.status,
            durationMs,
            request: requestSummary,
            response: {
              status: response.status,
              statusText: response.statusText,
              url: response.url,
              contentType: response.contentType,
              headers: response.headers || [],
              isJson: parsed.isJson,
              data: parsed.value
            }
          };
        }
      } catch (error) {
        if (abortError) {
          return;
        }
        if (isStoppedError(error) || (signal && signal.aborted)) {
          abortError = createTaskStoppedError();
          throw abortError;
        }
        if (error && error.code === 'AUTH_REQUIRED') {
          abortError = error;
          throw error;
        }

        const message = error && error.message ? error.message : String(error);
        failed += 1;
        results[index] = {
          index: index + 1,
          id,
          ok: false,
          durationMs: Date.now() - itemStartedAt,
          request: detailRequest ? summarizeRequest(detailRequest, pageUrl) : undefined,
          error: {
            code: (error && error.code) || 'REQUEST_FAILED',
            message
          }
        };
        log(`详情 #${index + 1}（${id}）失败：${message}`);
      }

      processed += 1;
      reportProgress();

      if (detail.delayMs > 0 && !abortError) {
        await sleepWithSignal(signal, sleep, detail.delayMs);
      }
    }
  };

  if (total > 0) {
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  }

  if (abortError) {
    throw abortError;
  }

  return {
    total,
    succeeded,
    failed,
    skipped,
    items: results
  };
}

function isHtmlAuthFailure(response, structured, keywords) {
  if (!response) {
    return false;
  }
  if (response.status === 401 || response.status === 403) {
    return true;
  }
  return isAuthSnapshot({
    url: response.url || (structured && structured.url) || '',
    title: structured && structured.title ? structured.title : ''
  }, keywords);
}

function summarizeHtmlStructure(structured) {
  if (!structured || typeof structured !== 'object') {
    return null;
  }
  return {
    url: structured.url || '',
    title: structured.title || '',
    lang: structured.lang || '',
    canonicalUrl: structured.canonicalUrl || '',
    nextUrl: structured.nextUrl || null,
    htmlLength: structured.htmlLength || 0,
    meta: structured.meta || [],
    headings: structured.headings || [],
    text: String(structured.text || '').slice(0, 4000),
    links: (structured.links || []).slice(0, 100),
    images: (structured.images || []).slice(0, 50),
    tables: structured.tables || [],
    lists: structured.lists || [],
    forms: structured.forms || []
  };
}

function toHtmlResponsePreview(capture) {
  const response = capture && capture.response ? capture.response : {};
  const previewPayload = {
    status: response.status,
    statusText: response.statusText,
    url: response.url,
    contentType: response.contentType,
    structure: summarizeHtmlStructure(capture && capture.structured),
    extracted: capture ? capture.extracted : null
  };
  if (response.error) {
    previewPayload.error = response.error;
  }
  const preview = JSON.stringify(previewPayload, null, 2);
  return {
    status: response.status,
    statusText: response.statusText,
    url: response.url,
    contentType: response.contentType,
    preview: preview.slice(0, RESPONSE_PREVIEW_LIMIT),
    previewTruncated: preview.length > RESPONSE_PREVIEW_LIMIT
  };
}

function normalizeUrlForDedupe(value) {
  try {
    const url = new URL(String(value || ''));
    url.hash = '';
    return url.toString();
  } catch {
    return String(value || '');
  }
}

function buildHtmlListRequestConfig(config, pageNumber, nextUrl) {
  if (nextUrl) {
    return {
      apiUrl: nextUrl,
      method: 'GET',
      queryParams: [],
      headers: config.headers,
      body: '',
      bodyType: 'json',
      timeoutMs: config.timeoutMs
    };
  }

  const pagination = config.html.pagination;
  if (pagination.enabled && pagination.mode === 'template') {
    return buildPageRequestConfig({
      ...config,
      pagination: {
        enabled: true,
        pageParam: pagination.pageParam,
        pageSizeParam: '',
        pageSize: 1,
        startPage: pagination.startPage
      }
    }, pageNumber);
  }

  return {
    apiUrl: config.apiUrl,
    method: config.method,
    queryParams: config.queryParams,
    headers: config.headers,
    body: config.body,
    bodyType: config.bodyType,
    timeoutMs: config.timeoutMs
  };
}

async function requestHtmlPage({
  client,
  config,
  snapshot,
  requestConfig,
  script,
  stage,
  index,
  item,
  pageNumber,
  log = () => {},
  sleep = cdp.sleep,
  signal
}) {
  throwIfStopped(signal);
  const startedAt = Date.now();
  let capture;
  try {
    capture = await withRetries(
      () => (config.html.render.enabled
        ? captureRenderedHtmlPage({ client, config, requestConfig, script, stage, index, item, pageNumber, log, sleep, signal })
        : cdp.evaluate(
            client,
            buildHtmlCaptureExpression(requestConfig, { script, stage, index, item }),
            { signal }
          )),
      {
        retries: getRetryCount(config),
        delayMs: getRetryDelayMs(config),
        signal,
        sleepFn: sleep,
        log,
        label: `HTML ${stage === 'detail' ? '详情' : '列表'}页请求`
      }
    );
  } catch (error) {
    if (error instanceof CrawlError) {
      throw error;
    }
    if (isStoppedError(error) || (signal && signal.aborted)) {
      throw createTaskStoppedError();
    }
    const message = error && error.message ? error.message : String(error);
    const isSyntaxError = /SyntaxError/i.test(message);
    throw new CrawlError(
      isSyntaxError ? `解析脚本语法错误：${message}` : `HTML 页面请求失败：${message}`,
      isSyntaxError ? 'HTML_SCRIPT_ERROR' : 'REQUEST_FAILED',
      {
        ...(pageNumber != null ? { pageNumber } : {}),
        stage,
        request: toRequestPreview(requestConfig)
      }
    );
  }
  const durationMs = Date.now() - startedAt;
  const response = capture && capture.response;
  if (!response) {
    throw new CrawlError('HTML 页面没有返回内容', 'REQUEST_FAILED', {
      ...(pageNumber != null ? { pageNumber } : {}),
      stage
    });
  }

  const requestPreview = toRequestPreview(response.request);
  if (response.error) {
    throw new CrawlError(`HTML 页面请求失败：${response.error}`, 'REQUEST_FAILED', {
      ...(pageNumber != null ? { pageNumber } : {}),
      stage,
      request: requestPreview,
      response: toResponsePreview(response)
    });
  }

  if (isHtmlAuthFailure(response, capture.structured, config.loginKeywords)) {
    throw new CrawlError(
      `HTML 页面返回 ${response.status || '登录页'}，登录态可能已经失效，请重新登录`,
      'AUTH_REQUIRED',
      {
        ...(pageNumber != null ? { pageNumber } : {}),
        stage,
        page: snapshot,
        request: requestPreview,
        response: capture.structured ? toHtmlResponsePreview(capture) : toResponsePreview(response)
      }
    );
  }

  if (!response.ok) {
    throw new CrawlError(
      `HTML 页面返回 HTTP ${response.status} ${response.statusText || ''}`.trim(),
      'HTTP_ERROR',
      {
        ...(pageNumber != null ? { pageNumber } : {}),
        stage,
        request: requestPreview,
        response: toResponsePreview(response)
      }
    );
  }

  if (!capture.html) {
    throw new CrawlError('HTML 页面内容为空', 'HTML_EMPTY_RESPONSE', {
      ...(pageNumber != null ? { pageNumber } : {}),
      stage,
      request: requestPreview,
      response: toHtmlResponsePreview(capture)
    });
  }

  if (capture.scriptError) {
    const error = new CrawlError(
      `HTML ${stage === 'detail' ? '详情' : '列表'}解析脚本执行失败：${capture.scriptError.message}`,
      'HTML_SCRIPT_ERROR',
      {
        ...(pageNumber != null ? { pageNumber } : {}),
        stage,
        scriptError: capture.scriptError,
        request: requestPreview,
        response: toHtmlResponsePreview(capture)
      }
    );
    error.capture = capture;
    throw error;
  }

  if (response.request && response.request.url) {
    log(`实际请求 HTML：${response.request.method} ${response.request.url}`);
  }

  const stageLabel = stage === 'detail' ? '详情' : '列表';
  if (capture && Array.isArray(capture.frames) && capture.frames.length) {
    const inlinedCount = capture.frames.filter((frame) => frame && frame.inlined).length;
    const failedFrames = capture.frames.filter((frame) => frame && !frame.inlined);
    if (inlinedCount > 0) {
      log(`HTML ${stageLabel}页已内联 ${inlinedCount} 个 iframe`);
    }
    if (failedFrames.length) {
      const detail = failedFrames
        .slice(0, 3)
        .map((frame) => `${frame.url || frame.src || '未知地址'}（${frame.reason || '不可访问'}）`)
        .join('；');
      log(`HTML ${stageLabel}页有 ${failedFrames.length} 个 iframe 未内联：${detail}`);
    }
  }
  if (capture && Array.isArray(capture.scriptWarnings) && capture.scriptWarnings.length) {
    log(`HTML ${stageLabel}解析脚本访问了 ctx 中不存在的字段：${capture.scriptWarnings.join('、')}`);
  }

  return {
    capture,
    response,
    durationMs,
    requestSummary: summarizeRequest(requestConfig, config.pageUrl, response.request)
  };
}

function buildHtmlRenderTargetUrl(requestConfig, baseUrl) {
  const url = new URL(String(requestConfig.apiUrl || ''), baseUrl);
  for (const item of requestConfig.queryParams || []) {
    if (item && item.key) {
      url.searchParams.append(item.key, item.value == null ? '' : String(item.value));
    }
  }
  return url.toString();
}

async function captureRenderedHtmlPage({
  client,
  config,
  requestConfig,
  script,
  stage,
  index,
  item,
  pageNumber,
  log = () => {},
  sleep = cdp.sleep,
  signal
}) {
  throwIfStopped(signal);
  const render = config.html.render;
  const selector = stage === 'detail' ? render.detailSelector : render.selector;
  const targetUrl = buildHtmlRenderTargetUrl(requestConfig, config.pageUrl);
  await cdp.navigate(client, targetUrl, {
    timeoutMs: config.timeoutMs,
    waitAfterLoadMs: 0,
    signal
  });

  let stability;
  try {
    stability = await cdp.waitForStablePage(client, {
      selector,
      stableMs: render.stableMs,
      timeoutMs: render.timeoutMs,
      pollMs: render.pollMs,
      evaluate: cdp.evaluate,
      sleep,
      signal,
      externalProbe: () => cdp.probeExternalFrames(client, selector)
    });
  } catch (error) {
    if (isStoppedError(error) || (signal && signal.aborted)) {
      throw createTaskStoppedError();
    }
    throw new CrawlError(
      `等待页面稳定失败：${error && error.message ? error.message : String(error)}`,
      'HTML_RENDER_FAILED',
      {
        ...(pageNumber != null ? { pageNumber } : {}),
        stage,
        url: targetUrl
      }
    );
  }
  if (!stability.settled) {
    const reason = selector && stability.selectorFound === false
      ? `等待选择器 ${selector} 未出现`
      : `等待页面稳定超时（${render.timeoutMs}ms）`;
    log(`${reason}，使用当前页面内容继续解析：${targetUrl}`);
  }

  let externalFrames = [];
  throwIfStopped(signal);
  try {
    externalFrames = await cdp.getExternalFrameContents(client);
  } catch (error) {
    if (isStoppedError(error) || (signal && signal.aborted)) {
      throw createTaskStoppedError();
    }
    log(`读取跨域 iframe 失败：${error && error.message ? error.message : String(error)}`);
  }

  const capture = await cdp.evaluate(
    client,
    buildHtmlRenderedCaptureExpression({ script, stage, index, item, externalFrames }),
    { signal }
  );
  if (capture && capture.response) {
    capture.response.request = {
      method: 'GET',
      url: targetUrl,
      headers: {},
      body: ''
    };
  }
  if (capture) {
    capture.render = {
      settled: stability.settled,
      timedOut: stability.timedOut,
      selector,
      stableMs: render.stableMs,
      timeoutMs: render.timeoutMs,
      pollMs: render.pollMs,
      samples: stability.samples,
      waitMs: stability.durationMs
    };
  }
  return capture;
}

function extractHtmlListPage(capture, pageNumber) {
  const extracted = capture && capture.extracted;
  if (!extracted || typeof extracted !== 'object' || !Array.isArray(extracted.items)) {
    throw new CrawlError('HTML 列表解析结果缺少 items 数组', 'HTML_LIST_PARSE_FAILED', {
      ...(pageNumber != null ? { pageNumber } : {})
    });
  }

  const explicitHasNext = typeof extracted.hasNext === 'boolean' ? extracted.hasNext : null;
  let nextUrl = null;
  const candidates = [
    extracted.nextUrl,
    capture.structured ? capture.structured.nextUrl : null
  ];
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    try {
      const resolved = new URL(String(candidate), capture.response.url);
      if (['http:', 'https:'].includes(resolved.protocol)) {
        nextUrl = resolved.toString();
        break;
      }
    } catch {
      // 忽略非法下一页地址，继续尝试其他候选。
    }
  }

  const totalPages = extracted.totalPages == null
    ? null
    : parsePaginationTotal(extracted.totalPages);

  return {
    items: extracted.items,
    nextUrl,
    explicitHasNext,
    totalPages
  };
}

function buildHtmlPageRecord(pageEntry, saveRaw = false) {
  const result = pageEntry.result;
  const capture = result.capture;
  const response = result.response;
  const structured = capture.structured;
  const responseRecord = {
    status: response.status,
    statusText: response.statusText,
    url: response.url,
    contentType: response.contentType,
    headers: response.headers || [],
    title: structured ? structured.title : '',
    nextUrl: structured ? structured.nextUrl || null : null,
    extracted: capture.extracted,
    ...(Array.isArray(capture.frames) && capture.frames.length ? { frames: capture.frames } : {}),
    ...(Array.isArray(capture.scriptWarnings) && capture.scriptWarnings.length
      ? { warnings: capture.scriptWarnings }
      : {})
  };
  if (saveRaw) {
    responseRecord.structured = capture.structured;
    responseRecord.html = capture.html;
  }
  return {
    page: pageEntry.page,
    url: response.url,
    status: response.status,
    statusText: response.statusText,
    durationMs: result.durationMs,
    itemCount: pageEntry.parsed.items.length,
    request: result.requestSummary,
    ...(capture.render ? { render: capture.render } : {}),
    response: responseRecord
  };
}

function buildHtmlPaginationBusiness(paginationPayload) {
  return {
    enabled: true,
    mode: paginationPayload.mode,
    maxPages: paginationPayload.maxPages,
    totalPages: paginationPayload.totalPages,
    requestedPages: paginationPayload.requestedPages,
    stopReason: paginationPayload.stopReason,
    itemCount: paginationPayload.itemCount
  };
}

function buildHtmlDetailBusiness(detailResult) {
  return {
    total: detailResult.total,
    succeeded: detailResult.succeeded,
    failed: detailResult.failed,
    skipped: detailResult.skipped,
    items: detailResult.items.map((item) => {
      if (!item.ok) {
        return { index: item.index, id: item.id, ok: false, error: item.error };
      }
      const response = item.response || null;
      const structured = response && response.structured ? response.structured : null;
      return {
        index: item.index,
        id: item.id,
        ok: true,
        extracted: response ? response.extracted : null,
        ...(structured ? { structured } : {}),
        ...(Array.isArray(item.frames) && item.frames.length ? { frames: item.frames } : {}),
        ...(Array.isArray(item.warnings) && item.warnings.length ? { warnings: item.warnings } : {}),
        ...(item.attachments ? { attachments: item.attachments } : {})
      };
    })
  };
}

function buildHtmlDetailRaw(detailResult, config) {
  return {
    enabled: true,
    urlField: config.html.detail.urlField,
    urlTemplate: config.html.detail.urlTemplate,
    idField: config.html.detail.idField,
    concurrency: config.html.render.enabled ? 1 : config.html.detail.concurrency,
    intervalMs: config.html.intervalMs,
    total: detailResult.total,
    succeeded: detailResult.succeeded,
    failed: detailResult.failed,
    skipped: detailResult.skipped,
    items: detailResult.items
  };
}

function collectHtmlAttachmentFiles(detailResult) {
  const files = [];
  if (!detailResult || !Array.isArray(detailResult.items)) {
    return files;
  }
  for (const item of detailResult.items) {
    if (!item || !Array.isArray(item.attachments)) {
      continue;
    }
    for (const attachment of item.attachments) {
      if (attachment && attachment.ok && attachment.file && !files.includes(attachment.file)) {
        files.push(attachment.file);
      }
    }
  }
  return files;
}

const ATTACHMENT_MIME_EXTENSIONS = {
  'application/pdf': '.pdf',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/zip': '.zip',
  'application/x-rar-compressed': '.rar',
  'text/plain': '.txt',
  'text/csv': '.csv'
};

function getAttachmentEntries(value) {
  if (value == null) {
    return [];
  }
  const list = Array.isArray(value) ? value : [value];
  const entries = [];
  for (const item of list) {
    if (typeof item === 'string') {
      if (item.trim()) {
        entries.push({ url: item.trim(), name: '' });
      }
      continue;
    }
    if (item && typeof item === 'object') {
      const rawUrl = item.url || item.href || item.src || item.downloadUrl || '';
      if (!rawUrl) {
        continue;
      }
      entries.push({
        url: String(rawUrl).trim(),
        name: String(item.name || item.filename || item.fileName || item.title || '').trim()
      });
    }
  }
  return entries;
}

function buildAttachmentDownloadExpression(url, maxBytes, options = {}) {
  const referrer = String(options.referrer || '');
  const loginKeywords = Array.isArray(options.loginKeywords) ? options.loginKeywords : [];
  return `(async () => {
    const targetUrl = ${JSON.stringify(url)};
    const maxBytes = ${Number(maxBytes)};
    const referrer = ${JSON.stringify(referrer)};
    const loginKeywords = ${JSON.stringify(loginKeywords)};
    ${RESPONSE_TEXT_HELPER_SOURCE}
    const matchesLoginKeywords = (text) => {
      const haystack = String(text || '').toLowerCase();
      return loginKeywords.some((keyword) => {
        const needle = String(keyword || '').trim().toLowerCase();
        return Boolean(needle) && haystack.includes(needle);
      });
    };
    try {
      const fetchOptions = { credentials: 'include' };
      if (referrer) {
        fetchOptions.referrer = referrer;
        fetchOptions.referrerPolicy = 'unsafe-url';
      }
      const res = await fetch(targetUrl, fetchOptions);
      const contentType = res.headers.get('content-type') || '';
      const contentDisposition = res.headers.get('content-disposition') || '';
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          statusText: res.statusText,
          contentType,
          contentDisposition,
          authRequired: res.status === 401 || res.status === 403,
          error: 'HTTP ' + res.status + (res.statusText ? ' ' + res.statusText : '')
        };
      }
      const declaredLength = Number(res.headers.get('content-length') || 0);
      if (declaredLength > 0 && declaredLength > maxBytes) {
        return {
          ok: false,
          status: res.status,
          contentType,
          contentDisposition,
          sizeBytes: declaredLength,
          tooLarge: true,
          error: '附件大小超过上限 ' + Math.round(maxBytes / 1024 / 1024) + ' MB'
        };
      }
      const buffer = await res.arrayBuffer();
      if (buffer.byteLength > maxBytes) {
        return {
          ok: false,
          status: res.status,
          contentType,
          contentDisposition,
          sizeBytes: buffer.byteLength,
          tooLarge: true,
          error: '附件大小超过上限 ' + Math.round(maxBytes / 1024 / 1024) + ' MB'
        };
      }
      if (String(contentType).toLowerCase().includes('text/html')) {
        const htmlText = decodeResponseBuffer(buffer, contentType).slice(0, 6000);
        if (matchesLoginKeywords(htmlText)) {
          return {
            ok: false,
            status: res.status,
            contentType,
            contentDisposition,
            authRequired: true,
            error: '附件链接返回登录页，登录态可能已失效'
          };
        }
      }
      let binary = '';
      const bytes = new Uint8Array(buffer);
      const chunkSize = 0x8000;
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + chunkSize));
      }
      return {
        ok: true,
        status: res.status,
        contentType,
        contentDisposition,
        sizeBytes: buffer.byteLength,
        base64: btoa(binary)
      };
    } catch (error) {
      return {
        ok: false,
        status: 0,
        error: error && error.message ? error.message : String(error)
      };
    }
  })()`;
}

function parseContentDispositionFilename(header) {
  const text = String(header || '');
  if (!text) {
    return '';
  }
  const extended = text.match(/filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i);
  if (extended) {
    try {
      return decodeURIComponent(extended[1].trim().replace(/^"|"$/g, ''));
    } catch {
      // 解析失败时退回普通 filename。
    }
  }
  const plain = text.match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;]+)/i);
  if (plain) {
    return String(plain[1] || plain[2] || '').trim().replace(/^"|"$/g, '');
  }
  return '';
}

function fileNameFromUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    const segments = url.pathname.split('/').filter(Boolean);
    const last = segments[segments.length - 1] || '';
    try {
      return decodeURIComponent(last);
    } catch {
      return last;
    }
  } catch {
    return '';
  }
}

function sanitizeAttachmentFileName(name) {
  let value = String(name == null ? '' : name).trim();
  value = value.replace(/[\u0000-\u001f\u007f]/g, '');
  value = value.replace(/[\\/:*?"<>|]/g, '_');
  value = value.replace(/^\.+/, '').replace(/\.+$/, '');
  value = value.replace(/\s+/g, ' ').trim();
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(value)) {
    value = `_${value}`;
  }
  if (value.length > 120) {
    const ext = path.extname(value).slice(0, 20);
    value = value.slice(0, 120 - ext.length) + ext;
  }
  return value;
}

function fitFileNameLength(name, maxLength) {
  const value = String(name || '');
  const limit = Math.max(20, Number(maxLength) || 120);
  if (value.length <= limit) {
    return value;
  }
  const ext = path.extname(value).slice(0, 20);
  return value.slice(0, Math.max(1, limit - ext.length)) + ext;
}

function pickAttachmentName(entry, download, resolvedUrl, index) {
  let name = sanitizeAttachmentFileName(entry.name)
    || sanitizeAttachmentFileName(parseContentDispositionFilename(download.contentDisposition))
    || sanitizeAttachmentFileName(fileNameFromUrl(resolvedUrl))
    || `attachment-${index + 1}`;
  if (!path.extname(name)) {
    const fromUrl = path.extname(fileNameFromUrl(resolvedUrl));
    const contentType = String(download.contentType || '').split(';')[0].trim().toLowerCase();
    const fromType = ATTACHMENT_MIME_EXTENSIONS[contentType] || '';
    if (fromUrl) {
      name += fromUrl;
    } else if (fromType) {
      name += fromType;
    }
  }
  return sanitizeAttachmentFileName(name) || `attachment-${index + 1}`;
}

function makeUniqueAttachmentName(desired, usedNames, maxLength = 120) {
  const limit = Math.max(20, Number(maxLength) || 120);
  const baseName = fitFileNameLength(desired, limit);
  const ext = path.extname(baseName).slice(0, 20);
  const base = ext ? baseName.slice(0, -ext.length) : baseName;
  let candidate = baseName;
  let counter = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    const suffix = ` (${counter})`;
    const stemLimit = Math.max(1, limit - ext.length - suffix.length);
    candidate = `${base.slice(0, stemLimit)}${suffix}${ext}`;
    counter += 1;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

async function downloadDetailAttachments({
  client,
  config,
  detail,
  pageUrl,
  extracted,
  detailIndex,
  runDir,
  usedNames = new Set(),
  log = () => {},
  signal
}) {
  throwIfStopped(signal);
  const attachmentsConfig = detail && detail.attachments;
  if (!attachmentsConfig || !attachmentsConfig.enabled) {
    return null;
  }
  const entries = getAttachmentEntries(getByPath(extracted, attachmentsConfig.field));
  if (!entries.length) {
    return null;
  }

  const outputRoot = path.resolve(resolveOutputDir(config.outputDir));
  const maxBytes = attachmentsConfig.maxSizeMb * 1024 * 1024;
  const targetDir = path.resolve(outputRoot, attachmentsConfig.dir, runDir);
  const maxFileNameLength = Math.max(30, Math.min(120, 240 - targetDir.length - 1));
  const results = [];

  log(`详情 #${detailIndex} 发现 ${entries.length} 个附件，开始下载`);

  for (let i = 0; i < entries.length; i += 1) {
    throwIfStopped(signal);
    const entry = entries[i];
    const resolvedUrl = resolveHtmlUrl(entry.url, pageUrl);
    if (!resolvedUrl) {
      results.push({
        name: entry.name || entry.url,
        url: entry.url,
        ok: false,
        error: { code: 'INVALID_ATTACHMENT_URL', message: '附件地址不是有效的 HTTP(S) 地址' }
      });
      log(`详情 #${detailIndex} 附件 ${i + 1}/${entries.length} 跳过：地址无效 ${entry.url}`);
      continue;
    }

    const retries = getRetryCount(config);
    const retryDelayMs = getRetryDelayMs(config);
    const pageOrigin = getUrlOrigin(pageUrl);
    const attachmentOrigin = getUrlOrigin(resolvedUrl);
    const crossOrigin = Boolean(pageOrigin && attachmentOrigin && pageOrigin !== attachmentOrigin);
    const downloadOnce = async () => {
      throwIfStopped(signal);
      if (crossOrigin) {
        return cdp.downloadUrlViaNetwork(client, resolvedUrl, {
          referrer: pageUrl,
          timeoutMs: config.timeoutMs,
          maxBytes,
          loginKeywords: config.loginKeywords,
          signal
        });
      }
      const pageDownload = await cdp.evaluate(
        client,
        buildAttachmentDownloadExpression(resolvedUrl, maxBytes, {
          referrer: pageUrl,
          loginKeywords: config.loginKeywords
        }),
        { signal }
      );
      if (pageDownload && pageDownload.ok) {
        return pageDownload;
      }
      if (pageDownload && (pageDownload.authRequired || pageDownload.tooLarge)) {
        return pageDownload;
      }
      const networkish = !pageDownload
        || pageDownload.status === 0
        || /Failed to fetch|NetworkError|Load failed|CORS/i.test(String(pageDownload.error || ''));
      if (!networkish) {
        return pageDownload;
      }
      const networkDownload = await cdp.downloadUrlViaNetwork(client, resolvedUrl, {
        referrer: pageUrl,
        timeoutMs: config.timeoutMs,
        maxBytes,
        loginKeywords: config.loginKeywords,
        signal
      });
      if (networkDownload && (networkDownload.ok || networkDownload.authRequired || networkDownload.tooLarge)) {
        return networkDownload;
      }
      return networkDownload || pageDownload;
    };

    let download = null;
    const attempts = retries + 1;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      throwIfStopped(signal);
      try {
        download = await downloadOnce();
      } catch (error) {
        if (isStoppedError(error) || (signal && signal.aborted)) {
          throw createTaskStoppedError();
        }
        download = { ok: false, status: 0, error: error && error.message ? error.message : String(error) };
      }
      if (download && download.ok) {
        break;
      }
      if (download && (download.authRequired || download.tooLarge)) {
        break;
      }
      const status = download && Number(download.status);
      const retryableStatus = !status || status >= 500 || status === 408 || status === 429;
      if (!retryableStatus || attempt >= attempts) {
        break;
      }
      const message = download && download.error ? download.error : '下载失败';
      log(`详情 #${detailIndex} 附件 ${i + 1}/${entries.length} 下载失败（${message}），${retryDelayMs}ms 后第 ${attempt} 次重试...`);
      if (retryDelayMs > 0) {
        await sleepWithSignal(signal, cdp.sleep, retryDelayMs);
      }
    }

    if (download && download.authRequired) {
      throw new CrawlError(
        '附件下载返回登录页或 401/403，登录态可能已经失效，请重新登录',
        'AUTH_REQUIRED',
        { stage: 'detail', detailIndex, attachmentIndex: i + 1, url: resolvedUrl }
      );
    }

    if (!download || !download.ok) {
      const message = download && download.error ? download.error : '附件下载失败';
      results.push({
        name: entry.name || fileNameFromUrl(resolvedUrl) || `attachment-${i + 1}`,
        url: resolvedUrl,
        ok: false,
        ...(download && download.status ? { status: download.status } : {}),
        error: {
          code: download && download.tooLarge ? 'ATTACHMENT_TOO_LARGE' : 'ATTACHMENT_DOWNLOAD_FAILED',
          message
        }
      });
      log(`详情 #${detailIndex} 附件 ${i + 1}/${entries.length} 下载失败：${message}`);
      continue;
    }

    const desiredName = pickAttachmentName(entry, download, resolvedUrl, i);
    const fileName = makeUniqueAttachmentName(desiredName, usedNames, maxFileNameLength);
    const targetPath = path.resolve(targetDir, fileName);
    if (!targetPath.startsWith(`${outputRoot}${path.sep}`)) {
      results.push({
        name: fileName,
        url: resolvedUrl,
        ok: false,
        error: { code: 'ATTACHMENT_WRITE_FAILED', message: '附件保存路径不合法' }
      });
      continue;
    }

    let fileBuffer = null;
    try {
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      fileBuffer = download.buffer
        ? download.buffer
        : Buffer.from(download.base64 || '', 'base64');
      await fs.writeFile(targetPath, fileBuffer);
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      results.push({
        name: fileName,
        url: resolvedUrl,
        ok: false,
        error: { code: 'ATTACHMENT_WRITE_FAILED', message: `附件写入失败：${message}` }
      });
      log(`详情 #${detailIndex} 附件 ${i + 1}/${entries.length} 写入失败：${message}`);
      continue;
    }

    const relativeFile = path.relative(outputRoot, targetPath).split(path.sep).join('/');
    results.push({
      name: fileName,
      url: resolvedUrl,
      file: relativeFile,
      sizeBytes: download.sizeBytes || (fileBuffer ? fileBuffer.length : 0),
      ok: true
    });
    log(`详情 #${detailIndex} 附件 ${i + 1}/${entries.length} 已保存：${relativeFile}`);
  }

  return results;
}

async function collectHtmlDetails({
  entries,
  detail,
  config,
  client,
  timeoutMs,
  loginKeywords,
  pageUrl,
  pageSnapshot,
  log = () => {},
  fetchDetail,
  sleep = cdp.sleep,
  signal,
  retryCount = 0,
  retryDelayMs = 0
}) {
  throwIfStopped(signal);
  const total = entries.length;
  const results = new Array(total);
  const renderMode = Boolean(config && config.html && config.html.render && config.html.render.enabled);
  const effectiveConcurrency = renderMode ? 1 : Math.max(1, detail.concurrency);
  const workerCount = Math.min(effectiveConcurrency, Math.max(1, total));
  const progressStep = Math.max(1, Math.ceil(total / 10));

  let nextIndex = 0;
  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  let skipped = 0;
  let abortError = null;
  const intervalMs = config.html.intervalMs;
  const saveRaw = Boolean(config.html.saveRaw);
  const attachmentsEnabled = Boolean(detail.attachments && detail.attachments.enabled);
  const attachmentRunDir = attachmentsEnabled
    ? `${formatFileStamp(new Date())}-${crypto.randomBytes(2).toString('hex')}`
    : '';
  const attachmentUsedNames = new Set();

  const reportProgress = () => {
    if (processed === total || processed % progressStep === 0) {
      log(`HTML 详情采集进度：${processed}/${total}（成功 ${succeeded}，失败 ${failed}，跳过 ${skipped}）`);
    }
  };

  const worker = async () => {
    while (!abortError) {
      throwIfStopped(signal);
      const index = nextIndex;
      nextIndex += 1;
      if (index >= total) {
        return;
      }

      const entry = entries[index] || {};
      const item = entry.item;
      const sourceUrl = entry.sourceUrl || pageUrl;
      const target = resolveHtmlDetailTarget(item, detail, sourceUrl);
      if (target.error) {
        skipped += 1;
        processed += 1;
        const message = target.error === 'MISSING_ID'
          ? `列表项中未找到 ID 字段：${detail.idField}`
          : target.error === 'INVALID_DETAIL_URL'
            ? '详情 URL 格式不正确'
            : `列表项中未找到详情 URL 字段：${detail.urlField}`;
        results[index] = {
          index: index + 1,
          id: target.id,
          url: null,
          ok: false,
          error: {
            code: target.error,
            message
          }
        };
        log(`跳过第 ${index + 1} 条：${message}`);
        reportProgress();
        continue;
      }

      const itemStartedAt = Date.now();
      let requestSummary = null;
      try {
        const detailRequest = {
          apiUrl: target.url,
          method: 'GET',
          queryParams: [],
          headers: config.headers || [],
          body: '',
          bodyType: 'json',
          timeoutMs
        };
        const result = await withRetries(
          () => fetchDetail(detailRequest, { index: index + 1, item }),
          {
            retries: retryCount,
            delayMs: retryDelayMs,
            signal,
            sleepFn: sleep,
            log,
            label: `HTML 详情 #${index + 1}（${target.id || target.url}）`
          }
        );
        if (abortError) {
          return;
        }
        requestSummary = result.requestSummary;
        succeeded += 1;
        const responseRecord = {
          status: result.response.status,
          statusText: result.response.statusText,
          url: result.response.url,
          contentType: result.response.contentType,
          headers: result.response.headers || [],
          extracted: result.capture.extracted,
          structured: result.capture.structured
        };
        if (saveRaw) {
          responseRecord.html = result.capture.html;
        }
        let attachmentResults = null;
        if (attachmentsEnabled) {
          attachmentResults = await downloadDetailAttachments({
            client,
            config,
            detail,
            pageUrl: result.response.url || target.url,
            extracted: result.capture.extracted,
            detailIndex: index + 1,
            runDir: attachmentRunDir,
            usedNames: attachmentUsedNames,
            log,
            signal
          });
        }
        const frameReport = Array.isArray(result.capture.frames) ? result.capture.frames : [];
        const scriptWarnings = Array.isArray(result.capture.scriptWarnings)
          ? result.capture.scriptWarnings
          : [];
        results[index] = {
          index: index + 1,
          id: target.id,
          url: target.url,
          ok: true,
          status: result.response.status,
          durationMs: result.durationMs,
          request: requestSummary,
          response: responseRecord,
          ...(frameReport.length ? { frames: frameReport } : {}),
          ...(scriptWarnings.length ? { warnings: scriptWarnings } : {}),
          ...(attachmentResults && attachmentResults.length ? { attachments: attachmentResults } : {})
        };
      } catch (error) {
        if (abortError) {
          return;
        }
        if (isStoppedError(error) || (signal && signal.aborted)) {
          abortError = createTaskStoppedError();
          throw abortError;
        }
        if (error && error.code === 'AUTH_REQUIRED') {
          abortError = error;
          throw error;
        }

        const message = error && error.message ? error.message : String(error);
        const details = error && error.details ? error.details : {};
        const capture = error && error.capture ? error.capture : null;
        failed += 1;
        results[index] = {
          index: index + 1,
          id: target.id,
          url: target.url,
          ok: false,
          status: details.response ? details.response.status : (capture && capture.response ? capture.response.status : null),
          durationMs: Date.now() - itemStartedAt,
          request: details.request || requestSummary || undefined,
          response: details.response
            ? {
                ...details.response,
                ...(capture
                  ? {
                      extracted: capture.extracted,
                      ...(saveRaw ? { structured: capture.structured, html: capture.html } : {})
                    }
                  : {})
              }
            : undefined,
          error: {
            code: (error && error.code) || 'DETAIL_FAILED',
            message
          }
        };
        log(`HTML 详情 #${index + 1}（${target.id || target.url}）失败：${message}`);
      }

      processed += 1;
      reportProgress();
      if (intervalMs > 0 && !abortError) {
        await sleep(intervalMs);
      }
    }
  };

  if (total > 0) {
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  }

  if (abortError) {
    throw abortError;
  }

  return {
    total,
    succeeded,
    failed,
    skipped,
    items: results
  };
}

async function collectHtmlMode({ client, config, snapshot, log, sleep, signal }) {
  throwIfStopped(signal);
  const htmlConfig = config.html;
  const pagination = htmlConfig.pagination;
  const intervalMs = htmlConfig.intervalMs;
  const templateMode = pagination.enabled && pagination.mode === 'template';
  const firstPageNumber = templateMode ? pagination.startPage : 1;

  log(
    pagination.enabled
      ? templateMode
        ? `开始抓取 HTML 列表页（页码模板，起始页 ${firstPageNumber}，最大 ${pagination.maxPages} 页）`
        : `开始抓取 HTML 列表页（自动识别下一页，最大 ${pagination.maxPages} 页）`
      : '开始抓取 HTML 列表页'
  );
  if (htmlConfig.render.enabled) {
    log(`已启用渲染抓取：每页导航后等待页面稳定（稳定 ${htmlConfig.render.stableMs}ms，超时 ${htmlConfig.render.timeoutMs}ms）再抓取整个页面 HTML`);
  }

  const firstRequestConfig = buildHtmlListRequestConfig(config, firstPageNumber, null);
  const firstPageResult = await requestHtmlPage({
    client,
    config,
    snapshot,
    requestConfig: firstRequestConfig,
    script: htmlConfig.listScript,
    stage: 'list',
    index: firstPageNumber,
    pageNumber: firstPageNumber,
    log,
    sleep,
    signal
  });
  const firstParsed = extractHtmlListPage(firstPageResult.capture, firstPageNumber);
  const pages = [{
    page: firstPageNumber,
    result: firstPageResult,
    parsed: firstParsed
  }];
  let stopReason = pagination.enabled ? 'completed' : 'disabled';
  let totalPages = firstParsed.totalPages;
  let latestParsed = firstParsed;

  if (pagination.enabled) {
    const visited = new Set([
      normalizeUrlForDedupe(firstPageResult.response.url || firstRequestConfig.apiUrl)
    ]);

    while (true) {
      throwIfStopped(signal);
      if (pages.length >= pagination.maxPages) {
        stopReason = 'max-pages';
        log(`已达到最大页数 ${pagination.maxPages}，停止分页`);
        break;
      }
      if (totalPages != null && pages.length >= totalPages) {
        stopReason = 'total-pages';
        log(`已达到脚本返回的总页数 ${totalPages}，停止分页`);
        break;
      }
      if (latestParsed.explicitHasNext === false) {
        stopReason = 'script-stop';
        break;
      }

      if (templateMode) {
        const pageNumber = pagination.startPage + pages.length;
        if (intervalMs > 0) {
          await sleep(intervalMs);
        }
        log(`抓取第 ${pageNumber} 页 HTML 列表（第 ${pages.length + 1}/${pagination.maxPages} 页）`);
        let pageResult;
        try {
          pageResult = await requestHtmlPage({
            client,
            config,
            snapshot,
            requestConfig: buildHtmlListRequestConfig(config, pageNumber, null),
            script: htmlConfig.listScript,
            stage: 'list',
            index: pageNumber,
            pageNumber,
            log,
            sleep,
            signal
          });
        } catch (error) {
          if (error instanceof CrawlError) {
            error.details = {
              ...(error.details || {}),
              pageNumber,
              ...(totalPages != null ? { totalPages } : {})
            };
          }
          throw error;
        }
        const parsed = extractHtmlListPage(pageResult.capture, pageNumber);
        if (parsed.totalPages != null) {
          totalPages = parsed.totalPages;
        }
        pages.push({ page: pageNumber, result: pageResult, parsed });
        latestParsed = parsed;
        continue;
      }

      if (!latestParsed.nextUrl) {
        stopReason = 'no-next';
        log('未找到下一页链接，分页结束');
        break;
      }
      const nextDedupe = normalizeUrlForDedupe(latestParsed.nextUrl);
      if (visited.has(nextDedupe)) {
        stopReason = 'duplicate';
        log('下一页地址与已抓取页面重复，分页结束');
        break;
      }

      const pageNumber = pages.length + 1;
      if (intervalMs > 0) {
        await sleep(intervalMs);
      }
      log(`抓取第 ${pageNumber} 页 HTML 列表`);
      let pageResult;
      try {
        pageResult = await requestHtmlPage({
          client,
          config,
          snapshot,
          requestConfig: buildHtmlListRequestConfig(config, pageNumber, latestParsed.nextUrl),
          script: htmlConfig.listScript,
          stage: 'list',
          index: pageNumber,
          pageNumber,
          log,
          sleep,
          signal
        });
      } catch (error) {
        if (error instanceof CrawlError) {
          error.details = {
            ...(error.details || {}),
            pageNumber,
            ...(totalPages != null ? { totalPages } : {})
          };
        }
        throw error;
      }
      visited.add(normalizeUrlForDedupe(pageResult.response.url || latestParsed.nextUrl));
      const parsed = extractHtmlListPage(pageResult.capture, pageNumber);
      pages.push({ page: pageNumber, result: pageResult, parsed });
      latestParsed = parsed;
    }
  }

  const items = pages.flatMap((entry) => entry.parsed.items);
  const detailEntries = pages.flatMap((entry) => entry.parsed.items.map((item) => ({
    item,
    sourceUrl: entry.result.response.url || config.pageUrl
  })));

  let detailResult = null;
  if (htmlConfig.detail.enabled) {
    throwIfStopped(signal);
    const detailConcurrency = htmlConfig.render.enabled ? 1 : htmlConfig.detail.concurrency;
    log(`列表共 ${items.length} 条，开始采集 HTML 详情（并发 ${detailConcurrency}，间隔 ${intervalMs}ms）`);
    if (htmlConfig.render.enabled && htmlConfig.detail.concurrency > 1) {
      log('渲染抓取模式下详情页复用同一采集标签页，按并发 1 串行采集');
    }
    if (intervalMs > 0 && items.length > 0) {
      await sleep(intervalMs);
    }
    detailResult = await collectHtmlDetails({
      entries: detailEntries,
      detail: htmlConfig.detail,
      config,
      client,
      timeoutMs: config.timeoutMs,
      loginKeywords: config.loginKeywords,
      pageUrl: config.pageUrl,
      pageSnapshot: snapshot,
      log,
      sleep,
      signal,
      retryCount: getRetryCount(config),
      retryDelayMs: getRetryDelayMs(config),
      fetchDetail: (detailRequest, detailContext) => requestHtmlPage({
        client,
        config,
        snapshot,
        requestConfig: detailRequest,
        script: htmlConfig.detail.script,
        stage: 'detail',
        index: detailContext.index,
        item: detailContext.item,
        log,
        sleep,
        signal
      })
    });
    log(`HTML 详情采集完成：成功 ${detailResult.succeeded}，失败 ${detailResult.failed}，跳过 ${detailResult.skipped}`);
  }

  const pagesPayload = pages.map((entry) => buildHtmlPageRecord(entry, htmlConfig.saveRaw));
  const paginationPayload = pagination.enabled
    ? {
        enabled: true,
        mode: pagination.mode,
        intervalMs,
        pageParam: pagination.pageParam,
        startPage: pagination.startPage,
        maxPages: pagination.maxPages,
        totalPages,
        requestedPages: pagesPayload.length,
        stopReason,
        itemCount: items.length,
        pages: pagesPayload
      }
    : null;
  const paginationSummary = paginationPayload
    ? {
        enabled: true,
        mode: pagination.mode,
        intervalMs,
        maxPages: pagination.maxPages,
        totalPages,
        requestedPages: pagesPayload.length,
        stopReason,
        itemCount: items.length,
        pages: pagesPayload.map((page) => ({
          page: page.page,
          status: page.status,
          statusText: page.statusText,
          url: page.url,
          durationMs: page.durationMs,
          itemCount: page.itemCount
        }))
      }
    : null;
  const detailSummary = detailResult
    ? {
        enabled: true,
        urlField: htmlConfig.detail.urlField,
        urlTemplate: htmlConfig.detail.urlTemplate,
        idField: htmlConfig.detail.idField,
        concurrency: htmlConfig.render.enabled ? 1 : htmlConfig.detail.concurrency,
        intervalMs,
        total: detailResult.total,
        succeeded: detailResult.succeeded,
        failed: detailResult.failed,
        skipped: detailResult.skipped,
        failures: detailResult.items
          .filter((item) => !item.ok)
          .slice(0, 20)
          .map((item) => ({
            index: item.index,
            id: item.id || item.url || '-',
            code: item.error ? item.error.code : 'DETAIL_FAILED',
            message: item.error ? item.error.message : '详情采集失败'
          }))
      }
    : null;

  return {
    firstPageResult,
    pagesPayload,
    items,
    paginationPayload,
    paginationSummary,
    detailResult,
    detailSummary,
    stopReason
  };
}

async function openDebugClient({ port }) {
  let target;
  let createdTarget = false;
  try {
    target = await cdp.createPage({ port, url: 'about:blank' });
    createdTarget = true;
  } catch (error) {
    let pages;
    try {
      pages = await cdp.listPages({ port });
    } catch {
      throw new CrawlError('无法连接公安浏览器 CDP，请确认浏览器已启动并开启远程调试', 'CDP_UNAVAILABLE');
    }
    if (!pages.length) {
      throw new CrawlError('当前没有可用标签页，请确认公安浏览器已经打开', 'CDP_UNAVAILABLE');
    }
    target = pages[0];
  }

  let client;
  try {
    client = await cdp.connectToTarget({ port, target });
  } catch (error) {
    if (createdTarget) {
      await cdp.closeTarget({ port, target });
    }
    throw error;
  }

  return {
    client,
    async close() {
      try {
        await client.close();
      } catch {
        // 关闭调试连接失败不影响结果。
      }
      if (createdTarget) {
        await cdp.closeTarget({ port, target });
      }
    }
  };
}

async function debugHtmlCapture(inputConfig, options = {}) {
  const rawConfig = inputConfig && typeof inputConfig === 'object' ? inputConfig : {};
  if (String(rawConfig.type || '').trim().toLowerCase() !== 'html') {
    throw new CrawlError('调试模式仅支持 HTML 页面采集配置', 'VALIDATION_ERROR');
  }
  const port = options.cdpPort || cdp.DEFAULT_CDP_PORT;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const stage = options.stage === 'detail' ? 'detail' : 'list';
  const rawHtml = rawConfig.html && typeof rawConfig.html === 'object' ? rawConfig.html : {};
  const rawDetail = rawHtml.detail && typeof rawHtml.detail === 'object' ? rawHtml.detail : {};
  const inputScript = options.script != null
    ? String(options.script)
    : (stage === 'detail' ? rawDetail.script : rawHtml.listScript);
  const config = validateConfig({
    ...rawConfig,
    html: {
      ...rawHtml,
      listScript: '',
      detail: { ...rawDetail, script: '' }
    }
  });

  const browser = await cdp.getBrowserVersion({ port });
  const { client, close } = await openDebugClient({ port });
  try {
    log(`打开会话页面：${config.pageUrl}`);
    await cdp.navigate(client, config.pageUrl, {
      timeoutMs: config.timeoutMs,
      waitAfterLoadMs: config.waitAfterLoadMs
    });
    const snapshot = await cdp.getPageSnapshot(client);
    if (isAuthSnapshot(snapshot, config.loginKeywords)) {
      throw new CrawlError('登录态已失效，请在公安浏览器中重新完成证书登录', 'AUTH_REQUIRED', { page: snapshot });
    }

    let requestConfig;
    const script = inputScript == null ? '' : String(inputScript);
    let index = 1;
    const item = options.item === undefined ? null : options.item;

    if (stage === 'detail') {
      const rawUrl = String(options.url == null ? '' : options.url).trim();
      if (!rawUrl) {
        throw new CrawlError('请填写要调试的详情页 URL', 'VALIDATION_ERROR');
      }
      let detailUrl;
      try {
        detailUrl = new URL(rawUrl, config.pageUrl).toString();
      } catch {
        throw new CrawlError('详情页 URL 格式不正确', 'VALIDATION_ERROR');
      }
      if (!/^https?:/i.test(detailUrl)) {
        throw new CrawlError('详情页 URL 仅支持 http 或 https', 'VALIDATION_ERROR');
      }
      requestConfig = {
        apiUrl: detailUrl,
        method: 'GET',
        queryParams: [],
        headers: config.headers,
        body: '',
        bodyType: 'json',
        timeoutMs: config.timeoutMs
      };
      index = options.index == null ? 1 : Number(options.index);
      if (!Number.isFinite(index) || index < 1) {
        index = 1;
      }
    } else {
      const pagination = config.html.pagination;
      const templateMode = pagination.enabled && pagination.mode === 'template';
      index = templateMode ? pagination.startPage : 1;
      requestConfig = buildHtmlListRequestConfig(config, index, null);
    }

    let result;
    try {
      result = await requestHtmlPage({
        client,
        config,
        snapshot,
        requestConfig,
        script,
        stage,
        index,
        item,
        pageNumber: index,
        log
      });
    } catch (error) {
      if (error instanceof CrawlError && error.code === 'HTML_SCRIPT_ERROR' && error.capture) {
        result = {
          capture: error.capture,
          response: error.capture.response,
          durationMs: 0,
          requestSummary: summarizeRequest(
            requestConfig,
            config.pageUrl,
            error.capture.response && error.capture.response.request
          )
        };
      } else {
        throw error;
      }
    }

    const capture = result.capture;
    const response = result.response;
    return {
      ok: true,
      browser,
      stage,
      page: { url: snapshot.url, title: snapshot.title },
      url: response.url,
      status: response.status,
      statusText: response.statusText,
      contentType: response.contentType,
      durationMs: result.durationMs,
      request: result.requestSummary,
      html: capture.html,
      htmlLength: capture.html ? capture.html.length : 0,
      structured: capture.structured ? summarizeHtmlStructure(capture.structured) : null,
      extracted: capture.extracted,
      extractionMode: capture.extractionMode,
      scriptError: capture.scriptError,
      scriptWarnings: capture.scriptWarnings || [],
      frames: capture.frames || [],
      render: capture.render || null
    };
  } finally {
    await close();
  }
}

async function debugHtmlParse(payload = {}, options = {}) {
  const html = String(payload.html == null ? '' : payload.html);
  if (!html.trim()) {
    throw new CrawlError('没有可解析的 HTML，请先抓取页面', 'VALIDATION_ERROR');
  }
  const port = options.cdpPort || cdp.DEFAULT_CDP_PORT;
  const { client, close } = await openDebugClient({ port });
  try {
    const expression = buildHtmlParseExpression({
      html,
      baseUrl: payload.baseUrl || '',
      script: payload.script == null ? '' : payload.script,
      stage: payload.stage === 'detail' ? 'detail' : 'list',
      index: payload.index == null ? 1 : payload.index,
      item: payload.item === undefined ? null : payload.item
    });
    let captured;
    try {
      captured = await cdp.evaluate(client, expression);
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      if (/SyntaxError/i.test(message)) {
        return {
          ok: true,
          extractionMode: 'script',
          extracted: null,
          structured: null,
          scriptError: { name: 'SyntaxError', message }
        };
      }
      throw error;
    }
    return {
      ok: true,
      extractionMode: captured.extractionMode,
      extracted: captured.extracted,
      structured: captured.structured ? summarizeHtmlStructure(captured.structured) : null,
      scriptError: captured.scriptError,
      scriptWarnings: captured.scriptWarnings || []
    };
  } finally {
    await close();
  }
}

async function saveResult(config, payload) {
  const outputDir = resolveOutputDir(config.outputDir);
  await fs.mkdir(outputDir, { recursive: true });

  const suffix = crypto.randomBytes(4).toString('hex');
  const fileName = `crawl-${formatFileStamp(new Date(payload.finishedAt))}-${suffix}.json`;
  const outputFile = path.join(outputDir, fileName);
  await fs.writeFile(outputFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return outputFile;
}

async function runCrawl(inputConfig, options = {}) {
  const config = validateConfig(inputConfig);
  const port = options.cdpPort || cdp.DEFAULT_CDP_PORT;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const signal = options.signal || null;
  const baseSleep = typeof options.sleep === 'function' ? options.sleep : cdp.sleep;
  const sleep = signal
    ? (ms) => sleepWithSignal(signal, baseSleep, ms)
    : baseSleep;
  const startedAt = new Date();

  let client;
  let target;
  let createdTarget = false;
  let reusedTarget = false;

  try {
    throwIfStopped(signal);
    log('检查公安浏览器 CDP 连接...');
    const browser = await cdp.getBrowserVersion({ port });
    log(`已连接浏览器：${browser.browser}`);

    const previousKeptTarget = keptTargets.get(port);
    if (previousKeptTarget) {
      keptTargets.delete(port);
      if (config.keepPageOpen) {
        try {
          const pages = await cdp.listPages({ port });
          const aliveTarget = pages.find((page) => page.id === previousKeptTarget.id);
          if (aliveTarget) {
            target = aliveTarget;
            reusedTarget = true;
            log('复用已保留的采集标签页');
          }
        } catch {
          // 无法读取已保留标签页时按新建处理。
        }
      } else {
        await cdp.closeTarget({ port, target: previousKeptTarget });
      }
    }

    if (!target) {
      try {
        target = await cdp.createPage({ port, url: 'about:blank' });
        createdTarget = true;
        log('已创建独立采集标签页');
      } catch (error) {
        const pages = await cdp.listPages({ port });
        if (!pages.length) {
          throw new CrawlError('当前没有可用标签页，请确认公安浏览器已经打开', 'CDP_UNAVAILABLE');
        }
        target = pages[0];
        log('创建新标签页失败，改用当前已有标签页');
      }
    }

    client = await cdp.connectToTarget({ port, target });

    log(`打开会话页面：${config.pageUrl}`);
    await cdp.navigate(client, config.pageUrl, {
      timeoutMs: config.timeoutMs,
      waitAfterLoadMs: config.waitAfterLoadMs,
      signal
    });

    throwIfStopped(signal);
    const snapshot = await cdp.getPageSnapshot(client);
    log(`当前页面：${snapshot.title || '无标题'} | ${snapshot.url}`);

    if (isAuthSnapshot(snapshot, config.loginKeywords)) {
      throw new CrawlError('登录态已失效，请在公安浏览器中重新完成证书登录', 'AUTH_REQUIRED', {
        page: snapshot
      });
    }

    if (config.type === 'html') {
      const htmlResult = await collectHtmlMode({ client, config, snapshot, log, sleep, signal });
      throwIfStopped(signal);
      const finishedAt = new Date();
      const durationMs = finishedAt.getTime() - startedAt.getTime();
      const firstPage = htmlResult.pagesPayload[0];
      const firstCapture = htmlResult.firstPageResult.capture;
      const firstResponse = htmlResult.firstPageResult.response;
      const firstStructured = firstCapture.structured;
      const saveRaw = Boolean(config.html.saveRaw);
      const pageRecord = {
        url: snapshot.url,
        title: snapshot.title,
        readyState: snapshot.readyState
      };
      const payload = {
        id: options.runId || null,
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        durationMs,
        configType: 'html',
        items: htmlResult.items,
        ...(htmlResult.paginationPayload
          ? {
              pagination: saveRaw
                ? htmlResult.paginationPayload
                : buildHtmlPaginationBusiness(htmlResult.paginationPayload)
            }
          : {}),
        ...(htmlResult.detailResult
          ? {
              detail: saveRaw
                ? buildHtmlDetailRaw(htmlResult.detailResult, config)
                : buildHtmlDetailBusiness(htmlResult.detailResult)
            }
          : {}),
        ...(saveRaw
          ? {
              browser,
              page: pageRecord,
              request: htmlResult.firstPageResult.requestSummary,
              response: htmlResult.paginationPayload
                ? {
                    status: firstPage.response.status,
                    statusText: firstPage.response.statusText,
                    url: firstPage.response.url,
                    contentType: firstPage.response.contentType,
                    headers: firstPage.response.headers || [],
                    title: firstPage.response.title,
                    nextUrl: firstPage.response.nextUrl
                  }
                : firstPage.response
            }
          : {})
      };
      const outputFile = await saveResult(config, payload);
      log(
        `HTML 列表采集完成：共 ${htmlResult.items.length} 条${htmlResult.paginationPayload ? `，请求 ${htmlResult.pagesPayload.length} 页` : ''}`
      );
      if (htmlResult.detailSummary) {
        log(`HTML 详情采集完成：成功 ${htmlResult.detailSummary.succeeded}，失败 ${htmlResult.detailSummary.failed}，跳过 ${htmlResult.detailSummary.skipped}`);
      }
      log(`结果文件：${outputFile}`);

      const attachmentFiles = collectHtmlAttachmentFiles(htmlResult.detailResult);
      const ftpUpload = await uploadCrawlResult({
        ftpConfig: config.ftp,
        resultFilePath: outputFile,
        attachmentFiles,
        log
      });
      if (ftpUpload) {
        payload.ftpUpload = ftpUpload;
        await fs.writeFile(outputFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
      }

      const previewPayload = JSON.stringify({
        structure: summarizeHtmlStructure(firstStructured),
        extracted: firstCapture.extracted
      }, null, 2);

      return {
        id: options.runId || null,
        startedAt: payload.startedAt,
        finishedAt: payload.finishedAt,
        durationMs,
        browser,
        configType: 'html',
        page: pageRecord,
        request: htmlResult.firstPageResult.requestSummary,
        response: {
          status: firstResponse.status,
          statusText: firstResponse.statusText,
          url: firstResponse.url,
          contentType: firstResponse.contentType,
          headers: firstResponse.headers || [],
          isJson: false,
          title: firstStructured ? firstStructured.title : '',
          preview: previewPayload.slice(0, RESPONSE_PREVIEW_LIMIT),
          previewTruncated: previewPayload.length > RESPONSE_PREVIEW_LIMIT
        },
        listCount: htmlResult.items.length,
        pagination: htmlResult.paginationSummary,
        detail: htmlResult.detailSummary,
        ...(attachmentFiles.length ? { attachmentFiles } : {}),
        ...(ftpUpload ? { ftpUpload } : {}),
        outputFile
      };
    }

    const firstPageResult = await requestListPage({
      client,
      config,
      pageNumber: config.pagination.startPage,
      snapshot,
      log,
      signal
    });
    const response = firstPageResult.response;
    const parsed = firstPageResult.parsed;
    const requestSummary = firstPageResult.requestSummary;
    let paginationPayload = null;
    let paginationSummary = null;
    let mergedItems = config.detail.enabled ? [] : null;
    let detailResult = null;

    if (config.pagination.enabled) {
      const pagination = config.pagination;
      const pageSize = pagination.pageSize;
      const startPage = pagination.startPage;
      const pageRecords = [];

      if (!parsed.isJson) {
        throw new CrawlError(`第 ${startPage} 页列表响应不是 JSON，无法读取分页总数`, 'PAGINATION_RESPONSE_NOT_JSON', {
          pageNumber: startPage,
          request: toRequestPreview(response.request),
          response: toResponsePreview(response)
        });
      }

      const totalRaw = getByPath(parsed.value, pagination.totalPath);
      const total = parsePaginationTotal(totalRaw);
      const totalDetails = {
        pageNumber: startPage,
        totalPath: pagination.totalPath,
        request: toRequestPreview(response.request),
        response: toResponsePreview(response)
      };

      if (totalRaw == null || (typeof totalRaw === 'string' && !totalRaw.trim())) {
        throw new CrawlError(
          `分页响应中未找到总数：${pagination.totalPath}`,
          'PAGINATION_TOTAL_NOT_FOUND',
          totalDetails
        );
      }
      if (total == null) {
        throw new CrawlError(
          `分页总数不是有效的非负整数：${pagination.totalPath}`,
          'PAGINATION_TOTAL_INVALID',
          { ...totalDetails, totalValue: totalRaw }
        );
      }

      const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);
      const lastPage = startPage + totalPages - 1;
      log(`分页计算：总数 ${total}，每页 ${pageSize} 条，共 ${totalPages} 页`);

      const extractPageItems = (value, pageNumber) => {
        if (!config.detail.enabled && !config.detail.listPath) {
          return Array.isArray(value) ? value : null;
        }
        try {
          return extractListItems(value, config.detail.listPath);
        } catch (error) {
          if (error instanceof CrawlError) {
            error.details = { ...(error.details || {}), pageNumber };
          }
          throw error;
        }
      };

      const appendPageRecord = (pageNumber, pageResult, items) => {
        const pageResponse = pageResult.response;
        pageRecords.push({
          page: pageNumber,
          url: pageResponse.url,
          status: pageResponse.status,
          statusText: pageResponse.statusText,
          durationMs: pageResult.durationMs,
          itemCount: items ? items.length : null,
          request: pageResult.requestSummary,
          response: {
            status: pageResponse.status,
            statusText: pageResponse.statusText,
            url: pageResponse.url,
            contentType: pageResponse.contentType,
            headers: pageResponse.headers || [],
            isJson: pageResult.parsed.isJson,
            data: pageResult.parsed.value
          }
        });
      };

      const firstItems = extractPageItems(parsed.value, startPage);
      appendPageRecord(startPage, firstPageResult, firstItems);
      if (mergedItems && firstItems) {
        mergedItems.push(...firstItems);
      }

      for (let pageNumber = startPage + 1; pageNumber <= lastPage; pageNumber += 1) {
        throwIfStopped(signal);
        log(`开始请求第 ${pageNumber} 页（共 ${totalPages} 页）`);
        const pageResult = await requestListPage({
          client,
          config,
          pageNumber,
          snapshot,
          log,
          signal
        });

        if (!pageResult.parsed.isJson) {
          throw new CrawlError(`第 ${pageNumber} 页响应不是 JSON，无法提取列表`, 'PAGINATION_RESPONSE_NOT_JSON', {
            pageNumber,
            totalPages,
            request: toRequestPreview(pageResult.response.request),
            response: toResponsePreview(pageResult.response)
          });
        }

        const pageItems = extractPageItems(pageResult.parsed.value, pageNumber);
        appendPageRecord(pageNumber, pageResult, pageItems);
        if (mergedItems && pageItems) {
          mergedItems.push(...pageItems);
        }
      }

      const endPage = pageRecords.length ? pageRecords[pageRecords.length - 1].page : startPage;
      paginationPayload = {
        enabled: true,
        totalPath: pagination.totalPath,
        total,
        pageSize,
        startPage,
        endPage,
        totalPages,
        pageParam: pagination.pageParam,
        pageSizeParam: pagination.pageSizeParam,
        listPath: config.detail.listPath,
        requestedPages: pageRecords.length,
        pages: pageRecords,
        ...(mergedItems !== null ? { items: mergedItems } : {})
      };
      paginationSummary = {
        enabled: true,
        totalPath: pagination.totalPath,
        total,
        pageSize,
        startPage,
        endPage,
        totalPages,
        pageParam: pagination.pageParam,
        pageSizeParam: pagination.pageSizeParam,
        listPath: config.detail.listPath,
        requestedPages: pageRecords.length,
        itemCount: mergedItems === null ? null : mergedItems.length,
        pages: pageRecords.map((page) => ({
          page: page.page,
          status: page.status,
          statusText: page.statusText,
          url: page.url,
          durationMs: page.durationMs,
          itemCount: page.itemCount
        }))
      };
      log(`自动分页完成：实际请求 ${pageRecords.length} 次，合并 ${mergedItems ? mergedItems.length : 0} 条`);
    }

    if (config.detail.enabled) {
      let items;
      if (config.pagination.enabled) {
        items = mergedItems || [];
      } else {
        if (!parsed.isJson) {
          throw new CrawlError('列表响应不是 JSON，无法提取详情 ID', 'LIST_PARSE_FAILED');
        }
        items = extractListItems(parsed.value, config.detail.listPath);
      }
      log(`列表共 ${items.length} 条，开始采集详情（并发 ${config.detail.concurrency}，间隔 ${config.detail.delayMs}ms）`);
      detailResult = await collectDetails({
        items,
        detail: config.detail,
        timeoutMs: config.timeoutMs,
        loginKeywords: config.loginKeywords,
        pageUrl: config.pageUrl,
        pageSnapshot: snapshot,
        log,
        signal,
        retryCount: getRetryCount(config),
        retryDelayMs: getRetryDelayMs(config),
        fetchDetail: (detailRequest) => cdp.evaluate(client, buildRequestExpression(detailRequest), { signal })
      });
      log(`详情采集完成：成功 ${detailResult.succeeded}，失败 ${detailResult.failed}，跳过 ${detailResult.skipped}`);
    }

    const finishedAt = new Date();
    const durationMs = finishedAt.getTime() - startedAt.getTime();
    throwIfStopped(signal);

    const payload = {
      id: options.runId || null,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs,
      browser,
      page: {
        url: snapshot.url,
        title: snapshot.title,
        readyState: snapshot.readyState
      },
      request: requestSummary,
      response: {
        status: response.status,
        statusText: response.statusText,
        url: response.url,
        contentType: response.contentType,
        headers: response.headers || [],
        isJson: parsed.isJson,
        data: parsed.value
      },
      ...(paginationPayload ? { pagination: paginationPayload } : {}),
      ...(detailResult
        ? {
            detail: {
              listPath: config.detail.listPath,
              idField: config.detail.idField,
              concurrency: config.detail.concurrency,
              delayMs: config.detail.delayMs,
              total: detailResult.total,
              succeeded: detailResult.succeeded,
              failed: detailResult.failed,
              skipped: detailResult.skipped,
              items: detailResult.items
            }
          }
        : {})
    };

    const outputFile = await saveResult(config, payload);
    log(`接口返回 HTTP ${response.status}，${parsed.isJson ? 'JSON' : '文本'} 数据已保存`);
    log(`结果文件：${outputFile}`);
    const ftpUpload = await uploadCrawlResult({
      ftpConfig: config.ftp,
      resultFilePath: outputFile,
      attachmentFiles: [],
      log
    });
    if (ftpUpload) {
      payload.ftpUpload = ftpUpload;
      await fs.writeFile(outputFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    }

    const detailSummary = detailResult
      ? {
          enabled: true,
          listPath: config.detail.listPath,
          idField: config.detail.idField,
          total: detailResult.total,
          succeeded: detailResult.succeeded,
          failed: detailResult.failed,
          skipped: detailResult.skipped,
          failures: detailResult.items
            .filter((item) => !item.ok)
            .slice(0, 20)
            .map((item) => ({
              index: item.index,
              id: item.id,
              code: item.error ? item.error.code : 'DETAIL_FAILED',
              message: item.error ? item.error.message : '详情采集失败'
            }))
        }
      : null;

    return {
      id: options.runId || null,
      startedAt: payload.startedAt,
      finishedAt: payload.finishedAt,
      durationMs,
      browser,
      page: payload.page,
      request: payload.request,
      response: {
        status: payload.response.status,
        statusText: payload.response.statusText,
        url: payload.response.url,
        contentType: payload.response.contentType,
        headers: payload.response.headers,
        isJson: parsed.isJson,
        preview: String(response.text || '').slice(0, RESPONSE_PREVIEW_LIMIT),
        previewTruncated: String(response.text || '').length > RESPONSE_PREVIEW_LIMIT
      },
      pagination: paginationSummary,
      detail: detailSummary,
      ...(ftpUpload ? { ftpUpload } : {}),
      outputFile
    };
  } catch (error) {
    if (isStoppedError(error) || (signal && signal.aborted)) {
      throw createTaskStoppedError();
    }
    if (error instanceof CrawlError) {
      throw error;
    }

    const message = error && error.message ? error.message : String(error);
    if (/ECONNREFUSED|connect.*9222|CDP 超时|连接 CDP|attach|websocket/i.test(message)) {
      throw new CrawlError(
        '无法连接公安浏览器 9222 端口。请确认公安浏览器已启动、远端调试端口已开启，并完成人工证书登录。',
        'CDP_UNAVAILABLE',
        { cause: message }
      );
    }

    throw new CrawlError(message, 'CRAWL_FAILED');
  } finally {
    if (client) {
      try {
        await client.close();
      } catch {
        // 断开连接失败时继续尝试关闭本次创建的标签页。
      }
    }

    if (config.keepPageOpen) {
      if (createdTarget || reusedTarget) {
        keptTargets.set(port, target);
        log('采集标签页已保留，可在业务浏览器中按 F12 查看 Network');
      }
    } else if (createdTarget) {
      await cdp.closeTarget({ port, target });
    }
  }
}

module.exports = {
  CrawlError,
  buildDetailRequestConfig,
  buildHtmlListRequestConfig,
  buildPageRequestConfig,
  buildRequestExpression,
  collectDetails,
  collectHtmlDetails,
  debugHtmlCapture,
  debugHtmlParse,
  extractHtmlListPage,
  extractListItems,
  getByPath,
  isAuthResponse,
  isAuthSnapshot,
  matchesKeywords,
  parsePaginationTotal,
  runCrawl,
  toRequestPreview
};
