'use strict';

const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');

const cdp = require('./cdp');
const { resolveOutputDir, validateConfig } = require('./config');

const RESPONSE_PREVIEW_LIMIT = 120000;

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
  const request = {
    apiUrl: config.apiUrl,
    method: config.method,
    queryParams: config.queryParams,
    headers: config.headers,
    body: config.body,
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
        headers['Content-Type'] = 'application/json';
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);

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
        text
      };
    } catch (error) {
      return {
        ok: false,
        status: 0,
        statusText: '',
        url: url.toString(),
        contentType: '',
        headers: [],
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

  try {
    log('检查公安浏览器 CDP 连接...');
    const browser = await cdp.getBrowserVersion({ port });
    log(`已连接浏览器：${browser.browser}`);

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

    log(`调用接口：${config.method} ${config.apiUrl}`);
    const response = await cdp.evaluate(client, buildRequestExpression(config));

    if (!response) {
      throw new CrawlError('接口没有返回内容', 'REQUEST_FAILED');
    }

    if (response.error) {
      throw new CrawlError(`接口请求失败：${response.error}`, 'REQUEST_FAILED', { response });
    }

    if (isAuthResponse(response, config.loginKeywords)) {
      throw new CrawlError(`接口返回 ${response.status}，登录态可能已经失效，请重新登录`, 'AUTH_REQUIRED', {
        page: snapshot,
        response: {
          status: response.status,
          statusText: response.statusText,
          url: response.url,
          contentType: response.contentType,
          preview: String(response.text || '').slice(0, RESPONSE_PREVIEW_LIMIT)
        }
      });
    }

    if (!response.ok) {
      throw new CrawlError(`接口返回 HTTP ${response.status} ${response.statusText || ''}`.trim(), 'HTTP_ERROR', {
        response: {
          status: response.status,
          statusText: response.statusText,
          url: response.url,
          contentType: response.contentType,
          preview: String(response.text || '').slice(0, RESPONSE_PREVIEW_LIMIT)
        }
      });
    }

    const finishedAt = new Date();
    const durationMs = finishedAt.getTime() - startedAt.getTime();
    const parsed = parseJsonIfPossible(String(response.text || ''));
    const requestSummary = {
      pageUrl: config.pageUrl,
      apiUrl: config.apiUrl,
      method: config.method,
      queryParams: config.queryParams.filter((item) => item.key),
      headers: redactHeaders(config.headers.filter((item) => item.key)),
      bodyBytes: config.body ? Buffer.byteLength(config.body, 'utf8') : 0
    };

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
      }
    };

    const outputFile = await saveResult(config, payload);
    log(`接口返回 HTTP ${response.status}，${parsed.isJson ? 'JSON' : '文本'} 数据已保存`);
    log(`结果文件：${outputFile}`);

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

    if (createdTarget) {
      await cdp.closeTarget({ port, target });
    }
  }
}

module.exports = {
  CrawlError,
  buildRequestExpression,
  isAuthResponse,
  isAuthSnapshot,
  matchesKeywords,
  runCrawl
};
