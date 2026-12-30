'use strict';

const { convertBody } = require('./config');

function normalizeHtmlText(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

function resolveHtmlUrl(href, baseUrl) {
  const raw = String(href == null ? '' : href).trim();
  if (!raw || raw.startsWith('#') || /^javascript:/i.test(raw)) {
    return null;
  }

  try {
    const url = new URL(raw, baseUrl);
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

function buildStructuredPage(doc, finalUrl, rawHtml) {
  const documentUrl = String(finalUrl || '');
  const baseElement = doc && typeof doc.querySelector === 'function'
    ? doc.querySelector('base[href]')
    : null;
  const baseHref = baseElement ? baseElement.getAttribute('href') : '';
  const baseUrl = resolveHtmlUrl(baseHref, documentUrl) || documentUrl;
  const queryAll = (selector) => {
    if (!doc || typeof doc.querySelectorAll !== 'function') {
      return [];
    }
    return Array.from(doc.querySelectorAll(selector) || []);
  };
  const textOf = (node) => normalizeHtmlText(node && node.textContent);
  const attr = (node, name) => {
    if (!node || typeof node.getAttribute !== 'function') {
      return '';
    }
    return node.getAttribute(name) || '';
  };

  let bodyText = '';
  if (doc && doc.body) {
    let clone = null;
    try {
      clone = typeof doc.body.cloneNode === 'function' ? doc.body.cloneNode(true) : null;
    } catch {
      clone = null;
    }
    if (clone && typeof clone.querySelectorAll === 'function') {
      for (const element of Array.from(clone.querySelectorAll('script,style,noscript,template,svg') || [])) {
        if (element && typeof element.remove === 'function') {
          element.remove();
        }
      }
      bodyText = textOf(clone);
    } else {
      bodyText = textOf(doc.body);
    }
  }

  const meta = queryAll('meta').map((element) => ({
    name: attr(element, 'name') || attr(element, 'property') || attr(element, 'http-equiv'),
    content: attr(element, 'content')
  })).filter((item) => item.name && item.content);

  const headings = queryAll('h1,h2,h3,h4,h5,h6').map((element) => ({
    tag: String(element.tagName || '').toLowerCase(),
    text: textOf(element),
    id: attr(element, 'id')
  })).filter((item) => item.text);

  const links = queryAll('a[href]').map((element) => {
    const href = attr(element, 'href');
    return {
      text: textOf(element),
      href,
      url: resolveHtmlUrl(href, baseUrl) || '',
      rel: attr(element, 'rel'),
      title: attr(element, 'title'),
      ariaLabel: attr(element, 'aria-label')
    };
  }).filter((item) => item.url);

  const images = queryAll('img[src]').map((element) => ({
    alt: attr(element, 'alt'),
    src: attr(element, 'src'),
    url: resolveHtmlUrl(attr(element, 'src'), baseUrl) || '',
    title: attr(element, 'title')
  }));

  const tables = queryAll('table').map((table) => {
    const rows = Array.from(table.querySelectorAll('tr') || []);
    const firstRow = rows[0] || null;
    const headers = firstRow
      ? Array.from(firstRow.children || [])
          .filter((cell) => String(cell.tagName || '').toLowerCase() === 'th')
          .map((cell) => textOf(cell))
      : [];
    const dataRows = rows
      .filter((row) => row !== firstRow || headers.length === 0)
      .map((row) => Array.from(row.children || [])
        .filter((cell) => ['td', 'th'].includes(String(cell.tagName || '').toLowerCase()))
        .map((cell) => textOf(cell)))
      .filter((cells) => cells.length > 0);
    return {
      caption: textOf(table.querySelector ? table.querySelector('caption') : null),
      headers,
      rows: dataRows
    };
  }).filter((table) => table.headers.length || table.rows.length);

  const lists = queryAll('ul,ol').map((list) => ({
    tag: String(list.tagName || '').toLowerCase(),
    items: Array.from(list.children || [])
      .filter((child) => String(child.tagName || '').toLowerCase() === 'li')
      .map((child) => textOf(child))
      .filter(Boolean)
  })).filter((list) => list.items.length);

  const forms = queryAll('form').map((form) => ({
    action: resolveHtmlUrl(attr(form, 'action'), baseUrl) || attr(form, 'action'),
    method: (attr(form, 'method') || 'GET').toUpperCase(),
    fields: Array.from(form.querySelectorAll('input,select,textarea') || []).map((field) => ({
      tag: String(field.tagName || '').toLowerCase(),
      name: attr(field, 'name'),
      type: attr(field, 'type'),
      value: attr(field, 'value'),
      placeholder: attr(field, 'placeholder')
    })).filter((field) => field.name)
  }));

  const canonicalElement = doc && typeof doc.querySelector === 'function'
    ? doc.querySelector('link[rel~="canonical"][href]')
    : null;

  return {
    url: documentUrl,
    title: normalizeHtmlText(doc && doc.title),
    lang: attr(doc && doc.documentElement, 'lang'),
    canonicalUrl: canonicalElement ? resolveHtmlUrl(attr(canonicalElement, 'href'), baseUrl) || '' : '',
    meta,
    headings,
    text: bodyText,
    links,
    images,
    tables,
    lists,
    forms,
    htmlLength: String(rawHtml || '').length
  };
}

function inferHtmlNextUrl(doc, finalUrl) {
  if (!doc || typeof doc.querySelectorAll !== 'function') {
    return null;
  }

  const queryAll = (selector) => Array.from(doc.querySelectorAll(selector) || []);
  const candidates = [
    ...queryAll('link[rel~="next"][href]'),
    ...queryAll('a[rel~="next"][href]')
  ];
  for (const candidate of candidates) {
    const url = resolveHtmlUrl(candidate.getAttribute('href'), finalUrl);
    if (url) {
      return url;
    }
  }

  const nextTextPattern = /^(下一页|下页|后一页|next|next page|›|»|>|>>|→)$/i;
  for (const anchor of queryAll('a[href]')) {
    const ariaDisabled = String(anchor.getAttribute('aria-disabled') || '').toLowerCase();
    const className = typeof anchor.getAttribute === 'function' ? anchor.getAttribute('class') || '' : '';
    if (ariaDisabled === 'true' || /\bdisabled\b/i.test(className)) {
      continue;
    }
    const text = normalizeHtmlText(anchor.textContent);
    const title = normalizeHtmlText(anchor.getAttribute('title'));
    const ariaLabel = normalizeHtmlText(anchor.getAttribute('aria-label'));
    const matches = nextTextPattern.test(text)
      || /下一页|下页|后一页|\bnext\b/i.test(title)
      || /下一页|下页|后一页|\bnext\b/i.test(ariaLabel);
    if (!matches) {
      continue;
    }
    const url = resolveHtmlUrl(anchor.getAttribute('href'), finalUrl);
    if (url) {
      return url;
    }
  }

  return null;
}

function defaultHtmlListExtraction(doc, finalUrl, structured, nextUrl) {
  const groups = [];
  if (doc && typeof doc.querySelectorAll === 'function') {
    for (const parent of Array.from(doc.querySelectorAll('body *') || [])) {
      const children = Array.from(parent.children || []).filter((child) => {
        const tag = String(child.tagName || '').toLowerCase();
        if (['script', 'style', 'template', 'noscript'].includes(tag)) {
          return false;
        }
        return normalizeHtmlText(child.textContent).length >= 2
          && typeof child.querySelector === 'function'
          && Boolean(child.querySelector('a[href]'));
      });
      if (children.length < 2) {
        continue;
      }

      const signatureGroups = new Map();
      for (const child of children) {
        const signature = `${String(child.tagName || '').toLowerCase()}|${String(child.getAttribute('class') || '').trim()}`;
        if (!signatureGroups.has(signature)) {
          signatureGroups.set(signature, []);
        }
        signatureGroups.get(signature).push(child);
      }

      for (const members of signatureGroups.values()) {
        if (members.length < 2) {
          continue;
        }
        const items = members.map((member) => {
          const link = member.querySelector('a[href]');
          const href = link ? link.getAttribute('href') : '';
          return {
            text: normalizeHtmlText(member.textContent).slice(0, 1000),
            detailUrl: resolveHtmlUrl(href, finalUrl) || ''
          };
        });
        const linkCount = items.filter((item) => item.detailUrl).length;
        if (linkCount === 0) {
          continue;
        }
        groups.push({
          score: items.length * 2 + linkCount,
          items
        });
      }
    }
  }

  groups.sort((left, right) => right.score - left.score);
  if (groups.length && groups[0].items.length >= 2) {
    return { items: groups[0].items, nextUrl: nextUrl || null };
  }

  const seen = new Set();
  const items = (structured && structured.links ? structured.links : [])
    .filter((link) => link.url && link.text)
    .filter((link) => {
      if (seen.has(link.url)) {
        return false;
      }
      seen.add(link.url);
      return true;
    })
    .map((link) => ({ text: link.text, detailUrl: link.url }));
  return { items, nextUrl: nextUrl || null };
}

function serializeJsonValue(value) {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new Error('解析结果必须可序列化为 JSON');
  }
  return JSON.parse(serialized);
}

function getValueByPath(value, dataPath) {
  const segments = String(dataPath == null ? '' : dataPath)
    .trim()
    .replace(/^\$\.?/, '')
    .split('.')
    .map((segment) => segment.trim())
    .filter(Boolean);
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

function resolveHtmlDetailTarget(item, detail, baseUrl) {
  const idValue = detail.idField ? getValueByPath(item, detail.idField) : undefined;
  const id = idValue == null || String(idValue).trim() === '' ? null : String(idValue);

  let rawUrl = '';
  if (detail.urlTemplate) {
    if (!id) {
      return { id: null, url: null, error: 'MISSING_ID' };
    }
    rawUrl = detail.urlTemplate.split('{{id}}').join(encodeURIComponent(id));
  } else {
    const fieldValue = getValueByPath(item, detail.urlField);
    if (fieldValue && typeof fieldValue === 'object') {
      rawUrl = fieldValue.url || fieldValue.href || '';
    } else if (fieldValue != null) {
      rawUrl = String(fieldValue);
    }
  }

  if (!String(rawUrl || '').trim()) {
    return { id, url: null, error: 'MISSING_DETAIL_URL' };
  }

  const url = resolveHtmlUrl(rawUrl, baseUrl);
  if (!url) {
    return { id, url: null, error: 'INVALID_DETAIL_URL' };
  }
  return { id, url, error: null };
}

function buildHelperSource() {
  return [
    normalizeHtmlText,
    resolveHtmlUrl,
    buildStructuredPage,
    inferHtmlNextUrl,
    defaultHtmlListExtraction,
    serializeJsonValue
  ].map((fn) => fn.toString()).join('\n');
}

function buildCaptureParseSource(script) {
  const scriptLiteral = script ? `(\n${script}\n)` : 'null';
  return `
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const structured = buildStructuredPage(doc, baseUrl, html);
      const autoNextUrl = inferHtmlNextUrl(doc, baseUrl);
      structured.nextUrl = autoNextUrl;

      let extracted = null;
      let extractionMode = 'default';
      let scriptError = null;

      if (payload.hasScript) {
        extractionMode = 'script';
        try {
          const parser = ${scriptLiteral};
          if (typeof parser !== 'function') {
            throw new Error('解析脚本必须是函数表达式，例如 (ctx) => ({ items: [] })');
          }
          const context = {
            stage: payload.stage,
            url: baseUrl,
            html,
            doc,
            structured,
            data: structured,
            title: structured.title,
            text: structured.text,
            meta: structured.meta,
            headings: structured.headings,
            links: structured.links,
            images: structured.images,
            tables: structured.tables,
            lists: structured.lists,
            forms: structured.forms,
            nextUrl: autoNextUrl,
            index: payload.index,
            page: payload.index,
            item: payload.item,
            resolveUrl: (href) => resolveHtmlUrl(href, baseUrl),
            select: (selector) => doc.querySelector(selector),
            selectAll: (selector) => Array.from(doc.querySelectorAll(selector) || [])
          };
          let result = await parser(context);
          if (payload.stage === 'list') {
            if (Array.isArray(result)) {
              result = { items: result };
            }
            if (!result || typeof result !== 'object' || Array.isArray(result)) {
              throw new Error('列表解析脚本需返回 { items: [...] } 或数组');
            }
            if (!Array.isArray(result.items)) {
              throw new Error('列表解析脚本的 items 必须是数组');
            }
            if (result.nextUrl) {
              const resolvedNextUrl = resolveHtmlUrl(result.nextUrl, baseUrl);
              if (!resolvedNextUrl) {
                throw new Error('列表解析脚本返回的 nextUrl 不是有效的 HTTP(S) 地址');
              }
              result.nextUrl = resolvedNextUrl;
            }
          } else if (result === undefined) {
            throw new Error('详情解析脚本需要返回数据');
          }
          extracted = serializeJsonValue(result);
        } catch (error) {
          scriptError = {
            name: error && error.name ? error.name : 'Error',
            message: error && error.message ? error.message : String(error),
            stack: error && error.stack ? String(error.stack).slice(0, 2000) : ''
          };
        }
      } else if (payload.stage === 'list') {
        extracted = serializeJsonValue(defaultHtmlListExtraction(doc, baseUrl, structured, autoNextUrl));
      } else {
        extracted = serializeJsonValue(structured);
      }

      return {
        response: responseMeta,
        html,
        structured,
        extracted,
        extractionMode,
        scriptError
      };`;
}

function buildHtmlCaptureExpression(requestConfig, options = {}) {
  const method = String(requestConfig.method || 'GET').toUpperCase();
  const bodyType = requestConfig.bodyType || 'json';
  const preparedBody = !['GET', 'HEAD'].includes(method) && requestConfig.body
    ? convertBody(requestConfig.body, bodyType)
    : '';
  const script = String(options.script || '').trim().replace(/;+\s*$/, '');
  const payload = {
    request: {
      apiUrl: requestConfig.apiUrl,
      method,
      queryParams: requestConfig.queryParams || [],
      headers: requestConfig.headers || [],
      body: preparedBody,
      bodyType,
      timeoutMs: requestConfig.timeoutMs
    },
    stage: options.stage === 'detail' ? 'detail' : 'list',
    index: options.index == null ? 1 : Number(options.index),
    item: options.item === undefined ? null : options.item,
    hasScript: Boolean(script)
  };

  const helperSource = buildHelperSource();

  return `(async () => {
    const payload = ${JSON.stringify(payload)};
    ${helperSource}

    const request = payload.request;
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

      const responseMeta = {
        ok: res.ok,
        status: res.status,
        statusText: res.statusText,
        url: res.url,
        contentType: res.headers.get('content-type') || '',
        headers: Array.from(res.headers.entries()),
        request: requestSnapshot
      };

      if (!res.ok) {
        return {
          response: { ...responseMeta, text: (await res.text()).slice(0, 4000) },
          html: '',
          structured: null,
          extracted: null,
          extractionMode: null,
          scriptError: null
        };
      }

      const html = await res.text();
      if (!String(html || '').trim()) {
        return {
          response: responseMeta,
          html: '',
          structured: null,
          extracted: null,
          extractionMode: null,
          scriptError: null
        };
      }

      const baseUrl = res.url || url.toString();
      ${buildCaptureParseSource(script)}
    } catch (error) {
      return {
        response: {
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
        },
        html: '',
        structured: null,
        extracted: null,
        extractionMode: null,
        scriptError: null
      };
    } finally {
      clearTimeout(timer);
    }
  })()`;
}

function buildHtmlRenderedCaptureExpression(options = {}) {
  const script = String(options.script || '').trim().replace(/;+\s*$/, '');
  const payload = {
    stage: options.stage === 'detail' ? 'detail' : 'list',
    index: options.index == null ? 1 : Number(options.index),
    item: options.item === undefined ? null : options.item,
    hasScript: Boolean(script)
  };
  return `(async () => {
    const payload = ${JSON.stringify(payload)};
    ${buildHelperSource()}

    const html = document.documentElement ? document.documentElement.outerHTML : '';
    const baseUrl = location.href;
    let status = 200;
    try {
      const entries = typeof performance !== 'undefined' && performance.getEntriesByType
        ? performance.getEntriesByType('navigation')
        : [];
      const navigation = entries && entries[0];
      if (navigation && typeof navigation.responseStatus === 'number' && navigation.responseStatus > 0) {
        status = navigation.responseStatus;
      }
    } catch (error) {
      status = 200;
    }
    const responseMeta = {
      ok: status >= 200 && status < 400,
      status,
      statusText: '',
      url: baseUrl,
      contentType: 'text/html',
      headers: []
    };
    ${buildCaptureParseSource(script)}
  })()`;
}

function buildHtmlParseExpression(payload = {}) {
  const script = String(payload.script || '').trim().replace(/;+\s*$/, '');
  const embedded = {
    baseUrl: String(payload.baseUrl || ''),
    stage: payload.stage === 'detail' ? 'detail' : 'list',
    index: payload.index == null ? 1 : Number(payload.index),
    item: payload.item === undefined ? null : payload.item,
    hasScript: Boolean(script)
  };
  const html = String(payload.html == null ? '' : payload.html);
  return `(async () => {
    const payload = ${JSON.stringify(embedded)};
    ${buildHelperSource()}

    const html = ${JSON.stringify(html)};
    const baseUrl = payload.baseUrl;
    const responseMeta = {
      ok: true,
      status: 200,
      statusText: '',
      url: baseUrl,
      contentType: 'text/html',
      headers: []
    };
    ${buildCaptureParseSource(script)}
  })()`;
}

module.exports = {
  buildHtmlRenderedCaptureExpression,
  buildHtmlParseExpression,
  buildHtmlCaptureExpression,
  buildStructuredPage,
  defaultHtmlListExtraction,
  inferHtmlNextUrl,
  normalizeHtmlText,
  resolveHtmlDetailTarget,
  resolveHtmlUrl
};
