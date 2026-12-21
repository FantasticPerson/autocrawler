'use strict';

const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');

const cdp = require('./cdp');
const { convertBody, looksLikeJson, resolveOutputDir, validateConfig } = require('./config');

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

      const text = await res.text();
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

async function requestListPage({ client, config, pageNumber, snapshot, log }) {
  const paginated = Boolean(config.pagination.enabled);
  const pageRequestConfig = paginated ? buildPageRequestConfig(config, pageNumber) : config;
  const pageContext = paginated ? { pageNumber } : {};

  if (paginated) {
    log(`请求第 ${pageNumber} 页：${pageRequestConfig.method} ${pageRequestConfig.apiUrl}`);
  } else {
    log(`调用接口：${config.method} ${config.apiUrl}`);
  }

  const startedAt = Date.now();
  const response = await cdp.evaluate(client, buildRequestExpression(pageRequestConfig));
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
  sleep = cdp.sleep
}) {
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
        const response = await fetchDetail(detailRequest);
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
        await sleep(detail.delayMs);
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
  const startedAt = new Date();

  let client;
  let target;
  let createdTarget = false;
  let reusedTarget = false;

  try {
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
      waitAfterLoadMs: config.waitAfterLoadMs
    });

    const snapshot = await cdp.getPageSnapshot(client);
    log(`当前页面：${snapshot.title || '无标题'} | ${snapshot.url}`);

    if (isAuthSnapshot(snapshot, config.loginKeywords)) {
      throw new CrawlError('登录态已失效，请在公安浏览器中重新完成证书登录', 'AUTH_REQUIRED', {
        page: snapshot
      });
    }

    const firstPageResult = await requestListPage({
      client,
      config,
      pageNumber: config.pagination.startPage,
      snapshot,
      log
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
        log(`开始请求第 ${pageNumber} 页（共 ${totalPages} 页）`);
        const pageResult = await requestListPage({
          client,
          config,
          pageNumber,
          snapshot,
          log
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
        fetchDetail: (detailRequest) => cdp.evaluate(client, buildRequestExpression(detailRequest))
      });
      log(`详情采集完成：成功 ${detailResult.succeeded}，失败 ${detailResult.failed}，跳过 ${detailResult.skipped}`);
    }

    const finishedAt = new Date();
    const durationMs = finishedAt.getTime() - startedAt.getTime();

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
      outputFile
    };
  } catch (error) {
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
  buildPageRequestConfig,
  buildRequestExpression,
  collectDetails,
  extractListItems,
  getByPath,
  isAuthResponse,
  isAuthSnapshot,
  matchesKeywords,
  parsePaginationTotal,
  runCrawl,
  toRequestPreview
};
