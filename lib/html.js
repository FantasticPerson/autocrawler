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

function normalizeCharsetLabel(value) {
  const label = String(value || '').trim().toLowerCase().replace(/^["'\s]+|["'\s]+$/g, '');
  if (!label) {
    return '';
  }
  if (['gb2312', 'gbk', 'gb_2312-80', 'gb2312-80', 'x-gbk', 'cp936', 'ms936'].includes(label)) {
    return 'gb18030';
  }
  if (label === 'utf8') {
    return 'utf-8';
  }
  return label;
}

function getCharsetFromContentType(contentType) {
  const match = String(contentType || '').match(/charset\s*=\s*["']?\s*([a-z0-9_\-]+)/i);
  return match ? normalizeCharsetLabel(match[1]) : '';
}

function detectCharsetFromBytes(bytes) {
  if (!bytes || bytes.length < 4) {
    return '';
  }
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return 'utf-8';
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return 'utf-16le';
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return 'utf-16be';
  }
  let head = '';
  const limit = Math.min(bytes.length, 4096);
  for (let index = 0; index < limit; index += 1) {
    head += String.fromCharCode(bytes[index]);
  }
  let match = head.match(/<meta[^>]+charset\s*=\s*["']?\s*([a-z0-9_\-]+)/i);
  if (match) {
    return normalizeCharsetLabel(match[1]);
  }
  match = head.match(/<\?xml[^>]+encoding\s*=\s*["']([a-z0-9_\-]+)["']/i);
  if (match) {
    return normalizeCharsetLabel(match[1]);
  }
  return '';
}

function decodeResponseBuffer(buffer, contentType) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const candidates = [];
  const headerCharset = getCharsetFromContentType(contentType);
  if (headerCharset) {
    candidates.push(headerCharset);
  }
  const metaCharset = detectCharsetFromBytes(bytes);
  if (metaCharset && !candidates.includes(metaCharset)) {
    candidates.push(metaCharset);
  }
  if (!candidates.includes('utf-8')) {
    candidates.push('utf-8');
  }
  for (const label of candidates) {
    try {
      return new TextDecoder(label, { fatal: false }).decode(bytes);
    } catch (error) {
      // 浏览器不支持的字符集标签继续尝试下一个候选。
    }
  }
  return '';
}

async function readResponseText(res) {
  const contentType = res && res.headers && typeof res.headers.get === 'function'
    ? (res.headers.get('content-type') || '')
    : '';
  if (res && typeof res.arrayBuffer === 'function') {
    try {
      const buffer = await res.arrayBuffer();
      return decodeResponseBuffer(buffer, contentType);
    } catch (error) {
      // 特殊响应或测试替身不支持 arrayBuffer 时回退 text()。
    }
  }
  return res.text();
}

function resolveFrameUrl(value, baseUrl) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) {
    return '';
  }
  try {
    const resolved = new URL(raw, baseUrl || undefined);
    if (!['http:', 'https:'].includes(resolved.protocol)) {
      return '';
    }
    resolved.hash = '';
    return resolved.toString();
  } catch (error) {
    return '';
  }
}

function rewriteFrameRelativeUrls(container, baseUrl) {
  if (!container || !baseUrl || typeof container.querySelectorAll !== 'function') {
    return;
  }
  const attributes = [
    ['a[href]', 'href'],
    ['area[href]', 'href'],
    ['img[src]', 'src'],
    ['source[src]', 'src'],
    ['form[action]', 'action']
  ];
  for (const [selector, name] of attributes) {
    let nodes = [];
    try {
      nodes = Array.from(container.querySelectorAll(selector) || []);
    } catch (error) {
      nodes = [];
    }
    for (const node of nodes) {
      if (!node || typeof node.getAttribute !== 'function' || typeof node.setAttribute !== 'function') {
        continue;
      }
      const resolved = resolveFrameUrl(node.getAttribute(name), baseUrl);
      if (resolved) {
        node.setAttribute(name, resolved);
      }
    }
  }
}

async function inlineFetchedFrames(html, pageUrl, options = {}) {
  const maxDepth = options.maxDepth == null ? 3 : options.maxDepth;
  const maxFrames = options.maxFrames == null ? 20 : options.maxFrames;
  const timeoutMs = options.timeoutMs || 15000;
  const frames = [];
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let frameCount = 0;
  let inlinedCount = 0;

  async function processDocument(currentDoc, currentUrl, depth) {
    if (depth > maxDepth) {
      return;
    }
    let iframes = [];
    try {
      iframes = Array.from(currentDoc.querySelectorAll('iframe[src], iframe[data-src], iframe[srcdoc]') || []);
    } catch (error) {
      iframes = [];
    }
    for (const iframe of iframes) {
      const rawSrc = iframe.getAttribute('src') || iframe.getAttribute('data-src') || '';
      const srcdoc = iframe.getAttribute('srcdoc') || '';
      const frameUrl = resolveFrameUrl(rawSrc, currentUrl);
      if (!frameUrl && !srcdoc) {
        frames.push({ src: rawSrc || null, url: null, inlined: false, reason: 'invalid-url', depth });
        continue;
      }
      if (frameCount >= maxFrames) {
        frames.push({ src: rawSrc || null, url: frameUrl || null, inlined: false, reason: 'max-frames', depth });
        continue;
      }
      frameCount += 1;

      let frameHtml = '';
      let reason = '';
      if (srcdoc && !rawSrc) {
        frameHtml = srcdoc;
      } else {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const response = await fetch(frameUrl, { credentials: 'include', signal: controller.signal });
          if (!response.ok) {
            reason = 'HTTP ' + response.status;
          } else {
            frameHtml = await readResponseText(response);
          }
        } catch (error) {
          if (error && error.name === 'AbortError') {
            reason = 'timeout';
          } else {
            reason = error && error.message ? error.message : String(error);
          }
        } finally {
          clearTimeout(timer);
        }
      }

      if (!frameHtml) {
        frames.push({ src: rawSrc || null, url: frameUrl || null, inlined: false, reason: reason || 'empty', depth });
        continue;
      }

      const frameDoc = new DOMParser().parseFromString(frameHtml, 'text/html');
      await processDocument(frameDoc, frameUrl || currentUrl, depth + 1);
      const wrapper = currentDoc.createElement('div');
      wrapper.setAttribute('data-iframe-src', frameUrl || rawSrc || 'srcdoc');
      wrapper.setAttribute('data-iframe-inlined', 'true');
      wrapper.innerHTML = frameDoc.body ? frameDoc.body.innerHTML : frameHtml;
      rewriteFrameRelativeUrls(wrapper, frameUrl || currentUrl);
      iframe.replaceWith(wrapper);
      inlinedCount += 1;
      frames.push({ src: rawSrc || null, url: frameUrl || null, inlined: true, depth });
    }
  }

  await processDocument(doc, pageUrl, 0);
  return {
    html: inlinedCount > 0 && doc.documentElement ? doc.documentElement.outerHTML : html,
    frames
  };
}

function collectRenderedFrameHtml(rootDocument, externalFrames) {
  const frames = [];
  const rootElement = rootDocument && rootDocument.documentElement;
  if (!rootElement || typeof rootElement.cloneNode !== 'function' || typeof rootDocument.querySelectorAll !== 'function') {
    return {
      html: rootElement && rootElement.outerHTML ? rootElement.outerHTML : '',
      frames
    };
  }
  const maxDepth = 4;
  const external = Array.isArray(externalFrames) ? externalFrames : [];
  const usedExternal = new Set();
  const docUrlOf = (doc) => {
    try {
      return doc && doc.URL ? String(doc.URL) : '';
    } catch (error) {
      return '';
    }
  };
  const findExternalFrame = (frameUrl) => {
    if (!frameUrl) {
      return null;
    }
    for (let index = 0; index < external.length; index += 1) {
      if (usedExternal.has(index)) {
        continue;
      }
      const candidate = external[index];
      if (!candidate) {
        continue;
      }
      if (resolveFrameUrl(candidate.url || '', '') === frameUrl) {
        usedExternal.add(index);
        return candidate;
      }
    }
    for (let index = 0; index < external.length; index += 1) {
      if (usedExternal.has(index)) {
        continue;
      }
      const candidate = external[index];
      const candidateUrl = candidate ? resolveFrameUrl(candidate.url || '', '') : '';
      if (candidateUrl && candidateUrl.split('?')[0] === frameUrl.split('?')[0]) {
        usedExternal.add(index);
        return candidate;
      }
    }
    return null;
  };

  const inlineNestedExternalFrames = (docNode, docUrl, depth) => {
    if (!docNode || depth > maxDepth) {
      return;
    }
    let iframes = [];
    try {
      iframes = Array.from(docNode.querySelectorAll('iframe') || []);
    } catch (error) {
      iframes = [];
    }
    for (const frameNode of iframes) {
      const rawSrc = frameNode.getAttribute('src') || '';
      const nestedUrl = resolveFrameUrl(rawSrc, docUrl);
      if (!nestedUrl) {
        continue;
      }
      const nested = findExternalFrame(nestedUrl);
      if (!nested || !nested.html) {
        continue;
      }
      const nestedParsed = new DOMParser().parseFromString(nested.html, 'text/html');
      inlineNestedExternalFrames(nestedParsed, nested.url || nestedUrl, depth + 1);
      const nestedWrapper = rootDocument.createElement('div');
      nestedWrapper.setAttribute('data-iframe-src', nested.url || nestedUrl);
      nestedWrapper.setAttribute('data-iframe-inlined', 'true');
      nestedWrapper.innerHTML = nestedParsed.body ? nestedParsed.body.innerHTML : nested.html;
      rewriteFrameRelativeUrls(nestedWrapper, nested.url || nestedUrl);
      frameNode.replaceWith(nestedWrapper);
      frames.push({ src: rawSrc || null, url: nested.url || nestedUrl, inlined: true, depth });
    }
    let remaining = [];
    try {
      remaining = Array.from(docNode.querySelectorAll('iframe') || []);
    } catch (error) {
      remaining = [];
    }
    for (const frameNode of remaining) {
      const rawSrc = frameNode.getAttribute('src') || null;
      const url = resolveFrameUrl(rawSrc || '', docUrl) || null;
      frames.push({ src: rawSrc, url, inlined: false, reason: 'cross-origin', depth });
    }
  };

  const inlineDocument = (liveDoc, cloneRoot, depth) => {
    let liveFrames = [];
    let cloneFrames = [];
    try {
      liveFrames = Array.from(liveDoc.querySelectorAll('iframe') || []);
      cloneFrames = Array.from(cloneRoot.querySelectorAll('iframe') || []);
    } catch (error) {
      liveFrames = [];
      cloneFrames = [];
    }
    const baseUrl = docUrlOf(liveDoc) || (typeof location !== 'undefined' ? location.href : '');
    const total = Math.min(liveFrames.length, cloneFrames.length);
    for (let index = 0; index < total; index += 1) {
      const liveFrame = liveFrames[index];
      const cloneFrame = cloneFrames[index];
      const rawSrc = liveFrame && typeof liveFrame.getAttribute === 'function'
        ? liveFrame.getAttribute('src') || ''
        : '';
      let frameUrl = resolveFrameUrl(rawSrc, baseUrl);
      if (!frameUrl && liveFrame) {
        try {
          if (liveFrame.src) {
            frameUrl = resolveFrameUrl(liveFrame.src, baseUrl);
          }
        } catch (error) {
          frameUrl = '';
        }
      }
      let childDoc = null;
      let reason = '';
      try {
        childDoc = liveFrame ? liveFrame.contentDocument || null : null;
      } catch (error) {
        childDoc = null;
        reason = 'cross-origin';
      }
      let wrapper = null;
      let inlinedUrl = frameUrl;
      if (childDoc && childDoc.documentElement) {
        if (depth >= maxDepth) {
          reason = 'max-depth';
        } else {
          const childClone = childDoc.documentElement.cloneNode(true);
          inlineDocument(childDoc, childClone, depth + 1);
          let childBody = childClone;
          try {
            childBody = childClone.querySelector('body') || childClone;
          } catch (error) {
            childBody = childClone;
          }
          wrapper = rootDocument.createElement('div');
          wrapper.setAttribute('data-iframe-src', docUrlOf(childDoc) || frameUrl || rawSrc);
          wrapper.setAttribute('data-iframe-inlined', 'true');
          wrapper.innerHTML = childBody.innerHTML || '';
          rewriteFrameRelativeUrls(wrapper, docUrlOf(childDoc) || frameUrl);
          inlinedUrl = docUrlOf(childDoc) || frameUrl;
        }
      } else {
        const external = findExternalFrame(frameUrl);
        if (external && external.html) {
          const parsed = new DOMParser().parseFromString(external.html, 'text/html');
          const externalUrl = external.url || frameUrl;
          inlineNestedExternalFrames(parsed, externalUrl, depth + 1);
          wrapper = rootDocument.createElement('div');
          wrapper.setAttribute('data-iframe-src', externalUrl || rawSrc);
          wrapper.setAttribute('data-iframe-inlined', 'true');
          wrapper.innerHTML = parsed.body ? parsed.body.innerHTML : external.html;
          rewriteFrameRelativeUrls(wrapper, externalUrl);
          inlinedUrl = externalUrl;
        } else if (external && external.error) {
          reason = String(external.error);
        } else if (!reason) {
          reason = childDoc ? 'empty-frame' : 'cross-origin-or-not-ready';
        }
      }
      if (wrapper) {
        cloneFrame.replaceWith(wrapper);
        frames.push({ src: rawSrc || null, url: inlinedUrl || null, inlined: true, depth });
      } else {
        frames.push({ src: rawSrc || null, url: frameUrl || rawSrc || null, inlined: false, reason: reason || 'unavailable', depth });
      }
    }
  };

  const rootClone = rootElement.cloneNode(true);
  inlineDocument(rootDocument, rootClone, 0);
  return { html: rootClone.outerHTML || '', frames };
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
    normalizeCharsetLabel,
    getCharsetFromContentType,
    detectCharsetFromBytes,
    decodeResponseBuffer,
    readResponseText,
    resolveFrameUrl,
    rewriteFrameRelativeUrls,
    buildStructuredPage,
    inferHtmlNextUrl,
    defaultHtmlListExtraction,
    serializeJsonValue,
    inlineFetchedFrames,
    collectRenderedFrameHtml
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
      const contextWarnings = [];

      if (payload.hasScript) {
        extractionMode = 'script';
        try {
          const parser = ${scriptLiteral};
          if (typeof parser !== 'function') {
            throw new Error('解析脚本必须是函数表达式，例如 (ctx) => ({ items: [] })');
          }
          const baseContext = {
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
          const context = new Proxy(baseContext, {
            get(target, property, receiver) {
              if (typeof property === 'string' && !(property in target)) {
                if (!contextWarnings.includes(property)) {
                  contextWarnings.push(property);
                }
                return undefined;
              }
              return Reflect.get(target, property, receiver);
            }
          });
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
        scriptError,
        scriptWarnings: contextWarnings,
        frames: typeof frames !== 'undefined' && Array.isArray(frames) ? frames : []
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
          response: { ...responseMeta, text: (await readResponseText(res)).slice(0, 4000) },
          html: '',
          structured: null,
          extracted: null,
          extractionMode: null,
          scriptError: null,
          scriptWarnings: [],
          frames: []
        };
      }

      let html = await readResponseText(res);
      if (!String(html || '').trim()) {
        return {
          response: responseMeta,
          html: '',
          structured: null,
          extracted: null,
          extractionMode: null,
          scriptError: null,
          scriptWarnings: [],
          frames: []
        };
      }

      const baseUrl = res.url || url.toString();
      let frames = [];
      try {
        const frameResult = await inlineFetchedFrames(html, baseUrl, {
          timeoutMs: Math.min(Number(request.timeoutMs) || 15000, 10000)
        });
        if (frameResult) {
          if (frameResult.html) {
            html = frameResult.html;
          }
          if (Array.isArray(frameResult.frames)) {
            frames = frameResult.frames;
          }
        }
      } catch (error) {
        frames = [];
      }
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
        scriptError: null,
        scriptWarnings: [],
        frames: []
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
    hasScript: Boolean(script),
    externalFrames: Array.isArray(options.externalFrames) ? options.externalFrames : []
  };
  return `(async () => {
    const payload = ${JSON.stringify(payload)};
    ${buildHelperSource()}

    const frameResult = typeof collectRenderedFrameHtml === 'function'
      ? collectRenderedFrameHtml(document, payload.externalFrames)
      : { html: document.documentElement ? document.documentElement.outerHTML : '', frames: [] };
    const html = frameResult && frameResult.html != null
      ? frameResult.html
      : (document.documentElement ? document.documentElement.outerHTML : '');
    const frames = frameResult && Array.isArray(frameResult.frames) ? frameResult.frames : [];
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
    const frames = [];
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
  collectRenderedFrameHtml,
  decodeResponseBuffer,
  detectCharsetFromBytes,
  defaultHtmlListExtraction,
  getCharsetFromContentType,
  inferHtmlNextUrl,
  normalizeCharsetLabel,
  normalizeHtmlText,
  readResponseText,
  resolveHtmlDetailTarget,
  resolveHtmlUrl
};
