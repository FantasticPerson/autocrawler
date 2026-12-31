'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const cdp = require('../lib/cdp');
const {
  CONFIG_TYPES,
  DEFAULT_HTML_CONFIG,
  createConfig,
  createDefaultConfig,
  normalizeConfig,
  saveConfig,
  updateConfig,
  validateConfig
} = require('../lib/config');
const {
  buildHtmlCaptureExpression,
  buildHtmlParseExpression,
  buildHtmlRenderedCaptureExpression,
  buildStructuredPage,
  collectRenderedFrameHtml,
  decodeResponseBuffer,
  defaultHtmlListExtraction,
  inferHtmlNextUrl,
  normalizeHtmlText,
  resolveHtmlDetailTarget,
  resolveHtmlUrl
} = require('../lib/html');
const { debugHtmlCapture, debugHtmlParse, runCrawl } = require('../lib/crawler');

async function createTempConfigPaths(prefix) {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const dir = await fs.mkdtemp(path.join(tmpRoot, prefix));
  return {
    dir,
    configPath: path.join(dir, 'config.json'),
    configsPath: path.join(dir, 'configs.json')
  };
}

function makeNode(tagName, attrs = {}, options = {}) {
  const children = options.children || [];
  return {
    tagName: tagName.toUpperCase(),
    children,
    textContent: options.text == null ? '' : options.text,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? String(attrs[name]) : '';
    },
    querySelector: options.querySelector || (() => null),
    querySelectorAll: options.querySelectorAll || (() => []),
    cloneNode: options.cloneNode || (() => makeNode(tagName, attrs, { text: options.text }))
  };
}

function fakeQueryDocument(selectorMap) {
  return {
    querySelector(selector) {
      return (selectorMap[selector] || [])[0] || null;
    },
    querySelectorAll(selector) {
      return selectorMap[selector] || [];
    }
  };
}

function minimalHtmlDocument({ title = '列表页', bodyText = '正文', nextHref = '/list?page=2' } = {}) {
  const nextAnchor = makeNode('A', { href: nextHref, rel: 'next' }, { text: '下一页' });
  const bodyClone = { textContent: bodyText, querySelectorAll: () => [] };
  return {
    title,
    documentElement: makeNode('HTML', { lang: 'zh-CN' }),
    body: {
      textContent: bodyText,
      cloneNode: () => bodyClone
    },
    querySelector() {
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'a[rel~="next"][href]') {
        return [nextAnchor];
      }
      if (selector === 'a[href]') {
        return [nextAnchor];
      }
      return [];
    }
  };
}

function resolveMockUrl(value) {
  return new URL(value, 'https://example.test/home').toString();
}

function parseHtmlPayload(expression) {
  const match = String(expression).match(/const payload = (\{.*\});\n\s+function normalizeHtmlText/);
  assert.ok(match, 'HTML 捕获表达式应包含 payload JSON');
  return JSON.parse(match[1]);
}

function installCrawlMocks(evaluate) {
  const originals = {
    getBrowserVersion: cdp.getBrowserVersion,
    createPage: cdp.createPage,
    connectToTarget: cdp.connectToTarget,
    navigate: cdp.navigate,
    getPageSnapshot: cdp.getPageSnapshot,
    evaluate: cdp.evaluate,
    closeTarget: cdp.closeTarget,
    listPages: cdp.listPages
  };

  cdp.getBrowserVersion = async () => ({ browser: 'Test Chrome', protocolVersion: '1.3' });
  cdp.createPage = async () => ({ id: 'mock-target' });
  cdp.connectToTarget = async () => ({ close: async () => {} });
  cdp.navigate = async () => {};
  cdp.getPageSnapshot = async () => ({
    url: 'https://example.test/home',
    title: '首页',
    readyState: 'complete'
  });
  cdp.evaluate = evaluate;
  cdp.closeTarget = async () => {};
  cdp.listPages = async () => [];

  return () => {
    Object.assign(cdp, originals);
  };
}

function makeHtmlCapture({
  request,
  url,
  html = '<html><body>测试页面</body></html>',
  structured,
  extracted,
  responseOverrides = {},
  scriptError = null
}) {
  const fullUrl = url || resolveMockUrl(request.apiUrl);
  const ok = responseOverrides.ok == null ? true : Boolean(responseOverrides.ok);
  const status = responseOverrides.status || 200;
  const headersObject = Object.fromEntries(
    (request.headers || [])
      .filter((item) => item && item.key)
      .map((item) => [item.key, item.value == null ? '' : String(item.value)])
  );
  const response = {
    ok,
    status,
    statusText: responseOverrides.statusText || (ok ? 'OK' : 'Error'),
    url: fullUrl,
    contentType: 'text/html; charset=utf-8',
    headers: [['content-type', 'text/html; charset=utf-8']],
    request: {
      method: request.method,
      url: fullUrl,
      headers: headersObject,
      body: request.body || ''
    },
    ...responseOverrides
  };
  if (!ok) {
    response.text = '<html><body>请求失败</body></html>';
  }

  const defaultStructured = {
    url: fullUrl,
    title: '测试页面',
    lang: 'zh-CN',
    canonicalUrl: '',
    nextUrl: extracted && extracted.nextUrl ? resolveMockUrl(extracted.nextUrl) : null,
    htmlLength: html.length,
    meta: [],
    headings: [],
    text: '正文',
    links: [],
    images: [],
    tables: [],
    lists: [],
    forms: []
  };

  return {
    response,
    html: ok ? html : '',
    structured: ok ? (structured || defaultStructured) : null,
    extracted: ok ? extracted : null,
    extractionMode: ok ? 'script' : null,
    scriptError
  };
}

test('配置类型默认 api，支持创建 HTML 配置且类型不可修改', async () => {
  const legacy = normalizeConfig({ pageUrl: 'https://example.test/home', apiUrl: '/api/list' });
  assert.equal(legacy.type, 'api');
  assert.deepEqual([...CONFIG_TYPES], ['api', 'html']);
  assert.equal(legacy.headers[0].value, 'application/json');

  const htmlDefault = createDefaultConfig('html');
  assert.equal(htmlDefault.type, 'html');
  assert.match(htmlDefault.headers[0].value, /text\/html/);
  assert.deepEqual(htmlDefault.html, DEFAULT_HTML_CONFIG);
  assert.throws(() => createDefaultConfig('xml'), (error) => error.code === 'VALIDATION_ERROR');
  assert.throws(
    () => validateConfig({ type: 'xml', pageUrl: 'https://example.test/home', apiUrl: '/list' }),
    /不支持的配置类型/
  );

  const paths = await createTempConfigPaths('html-config-type-test-');
  try {
    const created = await createConfig({ name: 'SSR 列表', type: 'html' }, paths);
    assert.equal(created.config.type, 'html');
    assert.equal(created.config.apiUrl, '');
    assert.equal(created.configs.find((entry) => entry.id === created.activeId).type, 'html');

    await assert.rejects(
      () => updateConfig(created.configId, {
        config: { type: 'api', pageUrl: 'https://example.test/home', apiUrl: '/list' }
      }, paths),
      (error) => error.code === 'CONFIG_TYPE_IMMUTABLE'
    );
    await assert.rejects(
      () => saveConfig({ type: 'api', pageUrl: 'https://example.test/home', apiUrl: '/list' }, paths),
      (error) => error.code === 'CONFIG_TYPE_IMMUTABLE'
    );

    const renamed = await updateConfig(created.configId, { name: 'SSR 列表（改名）' }, paths);
    assert.equal(renamed.config.type, 'html');
    const mirror = JSON.parse(await fs.readFile(paths.configPath, 'utf8'));
    assert.equal(mirror.type, 'html');
  } finally {
    await fs.rm(paths.dir, { recursive: true, force: true });
  }
});

test('HTML 渲染抓取配置默认值、参数校验与渲染模式页码模板约束', () => {
  const defaultHtml = createDefaultConfig('html');
  assert.deepEqual(defaultHtml.html.render, {
    enabled: false,
    selector: '',
    detailSelector: '',
    stableMs: 800,
    timeoutMs: 15000,
    pollMs: 200
  });

  const base = {
    type: 'html',
    pageUrl: 'https://example.test/home',
    apiUrl: '/list?page={{page}}',
    method: 'GET',
    headers: [{ key: 'Accept', value: 'text/html' }],
    html: {
      render: { enabled: true, selector: '.list', stableMs: 500, timeoutMs: 5000, pollMs: 100 }
    }
  };
  const validated = validateConfig(base);
  assert.equal(validated.html.render.enabled, true);
  assert.equal(validated.html.render.selector, '.list');

  assert.throws(
    () => validateConfig({ ...base, html: { render: { enabled: true, stableMs: 50 } } }),
    /页面稳定判定时长/
  );
  assert.throws(
    () => validateConfig({ ...base, html: { render: { enabled: true, timeoutMs: 100 } } }),
    /页面稳定等待超时/
  );
  assert.throws(
    () => validateConfig({ ...base, html: { render: { enabled: true, pollMs: 10 } } }),
    /页面稳定检测间隔/
  );

  assert.throws(
    () => validateConfig({
      ...base,
      apiUrl: '/list',
      method: 'POST',
      body: '{"page":"{{page}}"}',
      html: {
        render: { enabled: true },
        pagination: { enabled: true, mode: 'template', pageParam: 'page' }
      }
    }),
    /体现页码/
  );

  const queryPageConfig = validateConfig({
    ...base,
    apiUrl: '/list',
    queryParams: [{ key: 'pageNo', value: '1' }],
    html: {
      render: { enabled: true },
      pagination: { enabled: true, mode: 'template', pageParam: 'pageNo' }
    }
  });
  assert.equal(queryPageConfig.html.pagination.mode, 'template');
});

test('渲染抓取表达式在页面上下文读取 DOM、结构化并执行解析脚本', async () => {
  const html = '<html><body>渲染后的列表</body></html>';
  const run = (options, overrides = {}) => vm.runInNewContext(
    buildHtmlRenderedCaptureExpression(options),
    {
      URL,
      location: { href: overrides.url || 'https://example.test/list?page=2' },
      document: { documentElement: { outerHTML: html } },
      performance: {
        getEntriesByType: () => overrides.navigation === undefined
          ? [{ responseStatus: 200 }]
          : overrides.navigation
      },
      DOMParser: class {
        parseFromString() {
          return overrides.document || minimalHtmlDocument({ nextHref: '/list?page=3' });
        }
      }
    }
  );

  const withScript = await run({
    script: '(ctx) => ({ items: [{ url: ctx.url, title: ctx.title, next: ctx.nextUrl }], nextUrl: ctx.nextUrl })',
    stage: 'list',
    index: 2
  });
  assert.equal(withScript.response.status, 200);
  assert.equal(withScript.response.ok, true);
  assert.equal(withScript.response.url, 'https://example.test/list?page=2');
  assert.equal(withScript.response.contentType, 'text/html');
  assert.equal(withScript.html, html);
  assert.equal(withScript.structured.title, '列表页');
  assert.deepEqual(JSON.parse(JSON.stringify(withScript.extracted)), {
    items: [{
      url: 'https://example.test/list?page=2',
      title: '列表页',
      next: 'https://example.test/list?page=3'
    }],
    nextUrl: 'https://example.test/list?page=3'
  });
  assert.equal(withScript.extractionMode, 'script');
  assert.equal(withScript.scriptError, null);

  const noNavigationStatus = await run({ stage: 'list' }, { navigation: [{}] });
  assert.equal(noNavigationStatus.response.status, 200);
  assert.equal(noNavigationStatus.response.ok, true);
  assert.ok(Array.isArray(noNavigationStatus.extracted.items));

  const scriptFailure = await run({
    script: '(ctx) => { throw new Error("渲染脚本爆炸") }',
    stage: 'list'
  });
  assert.equal(scriptFailure.extracted, null);
  assert.equal(scriptFailure.scriptError.message, '渲染脚本爆炸');
});

test('页面稳定等待：DOM 持续不变返回稳定，持续变化超时，非法选择器报错', async () => {
  const sequence = [
    { readyState: 'interactive', signature: '10:1', selectorFound: true, selectorInvalid: false },
    { readyState: 'complete', signature: '10:1', selectorFound: true, selectorInvalid: false }
  ];
  let index = 0;
  const settled = await cdp.waitForStablePage({}, {
    stableMs: 0,
    timeoutMs: 1000,
    pollMs: 1,
    sleep: async () => {},
    evaluate: async () => sequence[Math.min(index++, sequence.length - 1)]
  });
  assert.equal(settled.settled, true);
  assert.equal(settled.timedOut, false);
  assert.equal(index, 2);

  let tick = 0;
  const timedOut = await cdp.waitForStablePage({}, {
    stableMs: 50,
    timeoutMs: 60,
    pollMs: 5,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5))),
    evaluate: async () => ({
      readyState: 'complete',
      signature: `10:${tick++}`,
      selectorFound: true,
      selectorInvalid: false
    })
  });
  assert.equal(timedOut.settled, false);
  assert.equal(timedOut.timedOut, true);

  let waitingSelector = 0;
  const selectorSettled = await cdp.waitForStablePage({}, {
    selector: '.list-item',
    stableMs: 0,
    timeoutMs: 1000,
    pollMs: 1,
    sleep: async () => {},
    evaluate: async () => {
      waitingSelector += 1;
      return {
        readyState: 'complete',
        signature: '10:1',
        selectorFound: waitingSelector >= 3,
        selectorInvalid: false
      };
    }
  });
  assert.equal(selectorSettled.settled, true);
  assert.ok(waitingSelector >= 4);

  await assert.rejects(
    () => cdp.waitForStablePage({}, {
      selector: 'a[[',
      stableMs: 0,
      timeoutMs: 100,
      pollMs: 1,
      sleep: async () => {},
      evaluate: async () => ({
        readyState: 'complete',
        signature: '1:1',
        selectorFound: false,
        selectorInvalid: true
      })
    }),
    /选择器不合法/
  );
});

test('HTML 渲染抓取按页导航、等待页面稳定后抓取整个页面并分页合并', async () => {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const outputDir = await fs.mkdtemp(path.join(tmpRoot, 'html-render-test-'));

  const navigated = [];
  let probeCalls = 0;
  let currentUrl = 'https://example.test/home';
  let currentHtml = '<html><body>首页</body></html>';
  let currentDoc = minimalHtmlDocument({ title: '首页', nextHref: '' });

  const restore = installCrawlMocks(async (client, expression) => {
    if (expression.includes('selectorInvalid')) {
      probeCalls += 1;
      return {
        readyState: 'complete',
        signature: `${currentHtml.length}:1`,
        selectorFound: true,
        selectorInvalid: false
      };
    }
    return vm.runInNewContext(expression, {
      URL,
      location: { href: currentUrl },
      document: { documentElement: { outerHTML: currentHtml } },
      performance: { getEntriesByType: () => [{ responseStatus: 200 }] },
      DOMParser: class {
        parseFromString() {
          return currentDoc;
        }
      }
    });
  });
  const originalNavigate = cdp.navigate;
  cdp.navigate = async (client, url) => {
    navigated.push(url);
    currentUrl = url;
    if (url.includes('page=2')) {
      currentHtml = '<html><body>列表第二页</body></html>';
      currentDoc = minimalHtmlDocument({ title: '列表第二页', nextHref: '' });
    } else if (url.includes('/list')) {
      currentHtml = '<html><body>列表第一页</body></html>';
      currentDoc = minimalHtmlDocument({ title: '列表第一页', nextHref: '/list?page=2' });
    }
  };

  try {
    const result = await runCrawl({
      type: 'html',
      pageUrl: 'https://example.test/home',
      apiUrl: '/list',
      method: 'GET',
      headers: [{ key: 'Accept', value: 'text/html' }],
      outputDir,
      timeoutMs: 5000,
      waitAfterLoadMs: 0,
      html: {
        intervalMs: 0,
        listScript: '(ctx) => ({ items: [{ id: ctx.url, next: ctx.nextUrl }], nextUrl: ctx.nextUrl })',
        saveRaw: true,
        render: { enabled: true, selector: '', stableMs: 100, timeoutMs: 2000, pollMs: 50 },
        pagination: { enabled: true, mode: 'auto', maxPages: 5 },
        detail: { enabled: false }
      }
    });

    assert.deepEqual(navigated, [
      'https://example.test/home',
      'https://example.test/list',
      'https://example.test/list?page=2'
    ]);
    assert.ok(probeCalls >= 4);
    assert.equal(result.listCount, 2);
    assert.equal(result.pagination.mode, 'auto');
    assert.equal(result.pagination.stopReason, 'no-next');

    const saved = JSON.parse(await fs.readFile(result.outputFile, 'utf8'));
    assert.equal(saved.items[0].id, 'https://example.test/list');
    assert.equal(saved.items[1].id, 'https://example.test/list?page=2');
    assert.equal(saved.pagination.pages.length, 2);
    assert.equal(saved.pagination.pages[0].render.settled, true);
    assert.equal(saved.pagination.pages[1].render.settled, true);
    assert.match(saved.pagination.pages[0].response.html, /列表第一页/);
    assert.match(saved.pagination.pages[1].response.html, /列表第二页/);
  } finally {
    cdp.navigate = originalNavigate;
    restore();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('HTML 渲染抓取等待稳定超时后仍抓取当前页面继续解析', async () => {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const outputDir = await fs.mkdtemp(path.join(tmpRoot, 'html-render-timeout-test-'));

  let tick = 0;
  const restore = installCrawlMocks(async (client, expression) => {
    if (expression.includes('selectorInvalid')) {
      tick += 1;
      return {
        readyState: 'complete',
        signature: `10:${tick}`,
        selectorFound: true,
        selectorInvalid: false
      };
    }
    return vm.runInNewContext(expression, {
      URL,
      location: { href: 'https://example.test/list' },
      document: { documentElement: { outerHTML: '<html><body>仍在渲染</body></html>' } },
      performance: { getEntriesByType: () => [{ responseStatus: 200 }] },
      DOMParser: class {
        parseFromString() {
          return minimalHtmlDocument({ title: '仍在渲染', nextHref: '' });
        }
      }
    });
  });

  try {
    const result = await runCrawl({
      type: 'html',
      pageUrl: 'https://example.test/home',
      apiUrl: '/list',
      method: 'GET',
      headers: [{ key: 'Accept', value: 'text/html' }],
      outputDir,
      timeoutMs: 5000,
      waitAfterLoadMs: 0,
      html: {
        intervalMs: 0,
        listScript: '(ctx) => ({ items: [{ id: ctx.title }] })',
        saveRaw: true,
        render: { enabled: true, stableMs: 100, timeoutMs: 500, pollMs: 100 },
        pagination: { enabled: true, mode: 'auto', maxPages: 1 },
        detail: { enabled: false }
      }
    });

    assert.equal(result.listCount, 1);
    const saved = JSON.parse(await fs.readFile(result.outputFile, 'utf8'));
    assert.equal(saved.items[0].id, '仍在渲染');
    assert.equal(saved.pagination.pages[0].render.settled, false);
    assert.equal(saved.pagination.pages[0].render.timedOut, true);
  } finally {
    restore();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('校验 HTML 列表页面、脚本、分页与详情配置', () => {
  const base = {
    type: 'html',
    pageUrl: 'https://example.test/home',
    apiUrl: '/list',
    method: 'GET'
  };

  const valid = validateConfig({
    ...base,
    queryParams: [{ key: 'page', value: '1' }],
    html: {
      intervalMs: 500,
      listScript: '(ctx) => ({ items: ctx.links });',
      pagination: { enabled: true, mode: 'template', pageParam: 'page', startPage: 1, maxPages: 5 },
      detail: {
        enabled: true,
        urlField: 'detailUrl',
        urlTemplate: '/detail/{{id}}',
        idField: 'id',
        script: 'async (ctx) => ({ title: ctx.title })',
        concurrency: 2
      }
    }
  });
  assert.equal(valid.type, 'html');
  assert.match(valid.headers[0].value, /text\/html/);
  assert.equal(valid.html.pagination.mode, 'template');
  assert.equal(valid.html.detail.urlTemplate, '/detail/{{id}}');
  assert.equal(validateConfig({ pageUrl: 'https://example.test/home', apiUrl: '/api/list' }).type, 'api');

  assert.throws(
    () => validateConfig({ ...base, apiUrl: '' }),
    /列表页面 URL/
  );
  assert.throws(
    () => validateConfig({ ...base, html: { listScript: 'ctx => {' } }),
    /列表解析脚本/
  );
  assert.throws(
    () => validateConfig({ ...base, html: { intervalMs: 60001 } }),
    /爬取间隔/
  );
  assert.throws(
    () => validateConfig({ ...base, html: { pagination: { enabled: true, mode: 'auto', maxPages: 1001 } } }),
    /最大页数/
  );
  assert.throws(
    () => validateConfig({ ...base, html: { pagination: { enabled: true, mode: 'template', pageParam: 'page' } } }),
    /HTML 页码模板分页/
  );
  assert.throws(
    () => validateConfig({ ...base, html: { detail: { enabled: true, urlField: 'detailUrl', urlTemplate: '/detail/1' } } }),
    /详情 URL 模板/
  );
  assert.throws(
    () => validateConfig({ ...base, html: { detail: { enabled: true, urlField: 'detailUrl', urlTemplate: 'http://[/{{id}}' } } }),
    /详情 URL 模板格式不正确/
  );
  assert.throws(
    () => validateConfig({ ...base, html: { detail: { enabled: true, urlField: 'detailUrl', concurrency: 11 } } }),
    /详情并发数/
  );
  assert.throws(
    () => validateConfig({ ...base, html: { detail: { enabled: true, urlField: 'detailUrl', script: '(ctx) => {' } } }),
    /详情解析脚本/
  );
});

test('HTML 文本、地址解析、详情目标与下一页识别', () => {
  assert.equal(normalizeHtmlText('  第一行\n\t第二行  '), '第一行 第二行');
  assert.equal(resolveHtmlUrl('/detail/1', 'https://example.test/list'), 'https://example.test/detail/1');
  assert.equal(resolveHtmlUrl('javascript:alert(1)', 'https://example.test/list'), null);
  assert.equal(resolveHtmlUrl('#anchor', 'https://example.test/list'), null);
  assert.equal(resolveHtmlUrl('mailto:a@example.test', 'https://example.test/list'), null);

  const baseUrl = 'https://example.test/list?page=2';
  const defaultDetail = { urlField: 'detailUrl', urlTemplate: '', idField: 'id' };
  assert.deepEqual(
    resolveHtmlDetailTarget({ id: '7', detailUrl: '/detail/7' }, defaultDetail, baseUrl),
    { id: '7', url: 'https://example.test/detail/7', error: null }
  );
  assert.deepEqual(
    resolveHtmlDetailTarget(
      { record: { id: '8', link: { href: 'detail/8' } } },
      { ...defaultDetail, urlField: 'record.link', idField: 'record.id' },
      baseUrl
    ),
    { id: '8', url: 'https://example.test/detail/8', error: null }
  );
  assert.equal(
    resolveHtmlDetailTarget(
      { link: { url: 'https://example.test/absolute' } },
      { ...defaultDetail, urlField: 'link' },
      baseUrl
    ).url,
    'https://example.test/absolute'
  );
  assert.equal(
    resolveHtmlDetailTarget(
      { record: { id: 'a/b' } },
      { ...defaultDetail, urlTemplate: '/detail/{{id}}', idField: 'record.id' },
      baseUrl
    ).url,
    'https://example.test/detail/a%2Fb'
  );
  assert.equal(
    resolveHtmlDetailTarget({}, { ...defaultDetail, urlTemplate: '/detail/{{id}}' }, baseUrl).error,
    'MISSING_ID'
  );
  assert.equal(
    resolveHtmlDetailTarget({ id: '9' }, defaultDetail, baseUrl).error,
    'MISSING_DETAIL_URL'
  );
  assert.equal(
    resolveHtmlDetailTarget({ id: '10', detailUrl: 'javascript:alert(1)' }, defaultDetail, baseUrl).error,
    'INVALID_DETAIL_URL'
  );

  const relNext = makeNode('A', { href: '/list?page=2', rel: 'next' }, { text: '' });
  const textNext = makeNode('A', { href: '/list?page=3' }, { text: '下一页' });
  const relDocument = fakeQueryDocument({
    'a[rel~="next"][href]': [relNext],
    'a[href]': [textNext]
  });
  assert.equal(
    inferHtmlNextUrl(relDocument, 'https://example.test/list'),
    'https://example.test/list?page=2'
  );

  const disabledNext = makeNode('A', { href: '/list?page=2', class: 'btn disabled', 'aria-disabled': 'true' }, { text: '下一页' });
  const activeNext = makeNode('A', { href: '/list?page=3', 'aria-disabled': 'false' }, { text: '下一页' });
  const textDocument = fakeQueryDocument({ 'a[href]': [disabledNext, activeNext] });
  assert.equal(
    inferHtmlNextUrl(textDocument, 'https://example.test/list'),
    'https://example.test/list?page=3'
  );
  assert.equal(inferHtmlNextUrl(fakeQueryDocument({}), 'https://example.test/list'), null);
});

test('HTML 页面默认结构化为对象并保留表格、列表、表单和链接', () => {
  const base = makeNode('BASE', { href: 'https://example.test/app/' });
  const canonical = makeNode('LINK', { rel: 'canonical', href: '/canonical' });
  const meta = makeNode('META', { name: 'description', content: '页面描述' });
  const heading = makeNode('H1', { id: 'top' }, { text: ' 主标题 \n 内容 ' });
  const link = makeNode('A', { href: 'item/1' }, { text: ' 条目 一 ' });
  const nextLink = makeNode('A', { href: '?page=2', rel: 'next' }, { text: '下一页' });
  const image = makeNode('IMG', { src: '/img/a.png', alt: '图' });
  const caption = makeNode('CAPTION', {}, { text: '表格' });
  const th1 = makeNode('TH', {}, { text: '名称' });
  const th2 = makeNode('TH', {}, { text: '时间' });
  const td1 = makeNode('TD', {}, { text: 'A' });
  const td2 = makeNode('TD', {}, { text: '2026' });
  const row1 = makeNode('TR', {}, { children: [th1, th2] });
  const row2 = makeNode('TR', {}, { children: [td1, td2] });
  const table = makeNode('TABLE', {}, {
    children: [row1, row2],
    querySelector: (selector) => (selector === 'caption' ? caption : null),
    querySelectorAll: (selector) => (selector === 'tr' ? [row1, row2] : [])
  });
  const listItem1 = makeNode('LI', {}, { text: '列表一' });
  const listItem2 = makeNode('LI', {}, { text: '列表二' });
  const list = makeNode('UL', {}, { children: [listItem1, listItem2] });
  const input = makeNode('INPUT', { name: 'q', type: 'search', value: 'abc', placeholder: '搜索' });
  const form = makeNode('FORM', { action: '/search', method: 'post' }, {
    children: [input],
    querySelectorAll: (selector) => (selector === 'input,select,textarea' ? [input] : [])
  });

  const selectors = {
    meta: [meta],
    'h1,h2,h3,h4,h5,h6': [heading],
    'a[href]': [link, nextLink],
    'img[src]': [image],
    table: [table],
    'ul,ol': [list],
    form: [form]
  };
  const bodyClone = {
    textContent: ' 正文 \n 内容 ',
    querySelectorAll: () => []
  };
  const document = {
    title: ' 测试页 ',
    documentElement: makeNode('HTML', { lang: 'zh-CN' }),
    body: {
      textContent: ' 正文 \n 内容 ',
      cloneNode: () => bodyClone
    },
    querySelector(selector) {
      if (selector === 'base[href]') {
        return base;
      }
      if (selector === 'link[rel~="canonical"][href]') {
        return canonical;
      }
      return null;
    },
    querySelectorAll(selector) {
      return selectors[selector] || [];
    }
  };

  const structured = buildStructuredPage(document, 'https://example.test/list', '<html>raw</html>');
  assert.equal(structured.url, 'https://example.test/list');
  assert.equal(structured.title, '测试页');
  assert.equal(structured.lang, 'zh-CN');
  assert.equal(structured.canonicalUrl, 'https://example.test/canonical');
  assert.equal(structured.htmlLength, 16);
  assert.deepEqual(structured.meta, [{ name: 'description', content: '页面描述' }]);
  assert.deepEqual(structured.headings, [{ tag: 'h1', text: '主标题 内容', id: 'top' }]);
  assert.equal(structured.text, '正文 内容');
  assert.equal(structured.links[0].url, 'https://example.test/app/item/1');
  assert.equal(structured.links[1].url, 'https://example.test/app/?page=2');
  assert.equal(structured.images[0].url, 'https://example.test/img/a.png');
  assert.deepEqual(structured.tables[0], {
    caption: '表格',
    headers: ['名称', '时间'],
    rows: [['A', '2026']]
  });
  assert.deepEqual(structured.lists[0], { tag: 'ul', items: ['列表一', '列表二'] });
  assert.equal(structured.forms[0].action, 'https://example.test/search');
  assert.equal(structured.forms[0].method, 'POST');
  assert.deepEqual(structured.forms[0].fields, [{
    tag: 'input',
    name: 'q',
    type: 'search',
    value: 'abc',
    placeholder: '搜索'
  }]);
});

test('HTML 默认列表提取优先重复分组并在无分组时回退页面链接', () => {
  const makeMember = (text, href) => {
    const anchor = makeNode('A', { href }, { text });
    return makeNode('DIV', { class: 'row' }, {
      text,
      querySelector: (selector) => (selector === 'a[href]' ? anchor : null)
    });
  };
  const member1 = makeMember('条目一', '/detail/1');
  const member2 = makeMember('条目二', '/detail/2');
  const parent = makeNode('DIV', { class: 'list' }, {
    text: '条目一 条目二',
    children: [member1, member2]
  });
  const document = {
    querySelectorAll(selector) {
      return selector === 'body *' ? [parent, member1, member2] : [];
    }
  };

  const grouped = defaultHtmlListExtraction(document, 'https://example.test/list', { links: [] }, null);
  assert.deepEqual(grouped, {
    items: [
      { text: '条目一', detailUrl: 'https://example.test/detail/1' },
      { text: '条目二', detailUrl: 'https://example.test/detail/2' }
    ],
    nextUrl: null
  });

  const fallback = defaultHtmlListExtraction(
    { querySelectorAll: () => [] },
    'https://example.test/list',
    {
      links: [
        { text: 'A', url: 'https://example.test/a' },
        { text: 'A 重复', url: 'https://example.test/a' },
        { text: '', url: 'https://example.test/empty' }
      ]
    },
    'https://example.test/list?page=2'
  );
  assert.deepEqual(fallback, {
    items: [{ text: 'A', detailUrl: 'https://example.test/a' }],
    nextUrl: 'https://example.test/list?page=2'
  });
});

async function evaluateHtmlExpression(requestConfig, options, { html = '<html><body>测试</body></html>', document, captured = null } = {}) {
  const expression = buildHtmlCaptureExpression(requestConfig, options);
  const parsedDocument = document || minimalHtmlDocument();
  return vm.runInNewContext(expression, {
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    location: { href: 'https://example.test/home' },
    fetch: async (url, requestOptions) => {
      if (captured) {
        captured.push({ url, options: requestOptions });
      }
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        url,
        headers: {
          get(name) {
            return String(name).toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : '';
          },
          entries() {
            return [['content-type', 'text/html; charset=utf-8']];
          }
        },
        text: async () => html
      };
    },
    DOMParser: class {
      parseFromString() {
        return parsedDocument;
      }
    }
  });
}

test('HTML 捕获表达式在页面上下文请求、结构化并执行列表和详情脚本', async () => {
  const requestConfig = {
    apiUrl: '/list',
    method: 'GET',
    queryParams: [{ key: 'q', value: '测试' }],
    headers: [{ key: 'Accept', value: 'text/html' }],
    body: '',
    bodyType: 'json',
    timeoutMs: 5000
  };
  const captured = [];
  const html = '<html><body>列表页 HTML</body></html>';
  const result = await evaluateHtmlExpression(requestConfig, {
    script: '(ctx) => ({ items: [{ title: ctx.title, next: ctx.nextUrl, fromData: ctx.data === ctx.structured }], nextUrl: "/list?page=2" })',
    stage: 'list',
    index: 1
  }, { html, captured });

  assert.equal(captured.length, 1);
  const requestedUrl = new URL(captured[0].url);
  assert.equal(requestedUrl.pathname, '/list');
  assert.equal(requestedUrl.searchParams.get('q'), '测试');
  assert.equal(captured[0].options.credentials, 'include');
  assert.equal(captured[0].options.headers.Accept, 'text/html');
  assert.equal(result.response.status, 200);
  assert.equal(result.response.url, captured[0].url);
  assert.equal(result.html, html);
  assert.equal(result.structured.title, '列表页');
  assert.equal(result.structured.nextUrl, 'https://example.test/list?page=2');
  assert.deepEqual(JSON.parse(JSON.stringify(result.extracted)), {
    items: [{ title: '列表页', next: 'https://example.test/list?page=2', fromData: true }],
    nextUrl: 'https://example.test/list?page=2'
  });
  assert.equal(result.extractionMode, 'script');
  assert.equal(result.scriptError, null);

  const arrayResult = await evaluateHtmlExpression(requestConfig, {
    script: '(ctx) => [{ title: ctx.title }]',
    stage: 'list',
    index: 1
  });
  assert.deepEqual(JSON.parse(JSON.stringify(arrayResult.extracted)), { items: [{ title: '列表页' }] });
  assert.equal(arrayResult.structured.nextUrl, 'https://example.test/list?page=2');

  const semicolonResult = await evaluateHtmlExpression(requestConfig, {
    script: '(ctx) => ({ items: [ctx.title] });',
    stage: 'list'
  });
  assert.deepEqual(JSON.parse(JSON.stringify(semicolonResult.extracted)), { items: ['列表页'] });

  const commentResult = await evaluateHtmlExpression(requestConfig, {
    script: '(ctx) => ({ items: [ctx.title] }) // 行尾注释',
    stage: 'list'
  });
  assert.deepEqual(JSON.parse(JSON.stringify(commentResult.extracted)), { items: ['列表页'] });

  const detailResult = await evaluateHtmlExpression(requestConfig, {
    script: 'async (ctx) => ({ id: ctx.item.id, index: ctx.index, page: ctx.page, stage: ctx.stage, title: ctx.title })',
    stage: 'detail',
    index: 3,
    item: { id: '7' }
  });
  assert.deepEqual(JSON.parse(JSON.stringify(detailResult.extracted)), {
    id: '7',
    index: 3,
    page: 3,
    stage: 'detail',
    title: '列表页'
  });

  const thrown = await evaluateHtmlExpression(requestConfig, {
    script: '(ctx) => { throw new Error("脚本爆炸") }',
    stage: 'list'
  });
  assert.equal(thrown.extracted, null);
  assert.equal(thrown.scriptError.message, '脚本爆炸');

  const badShape = await evaluateHtmlExpression(requestConfig, {
    script: '(ctx) => ({ items: "bad" })',
    stage: 'list'
  });
  assert.match(badShape.scriptError.message, /items 必须是数组/);

  const badNext = await evaluateHtmlExpression(requestConfig, {
    script: '(ctx) => ({ items: [], nextUrl: "javascript:alert(1)" })',
    stage: 'list'
  });
  assert.match(badNext.scriptError.message, /nextUrl/);

  const notFunction = await evaluateHtmlExpression(requestConfig, {
    script: '123',
    stage: 'list'
  });
  assert.match(notFunction.scriptError.message, /函数表达式/);
});

test('HTML 自动分页合并列表、采集详情、写入完整结果并按配置间隔等待', async () => {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const outputDir = await fs.mkdtemp(path.join(tmpRoot, 'html-auto-pagination-test-'));
  const requests = [];
  const sleeps = [];

  const restore = installCrawlMocks(async (client, expression) => {
    const payload = parseHtmlPayload(expression);
    const request = payload.request;
    const requestUrl = resolveMockUrl(request.apiUrl);
    requests.push({ stage: payload.stage, url: requestUrl, item: payload.item });

    if (payload.stage === 'detail') {
      const pathname = new URL(requestUrl).pathname;
      const id = pathname.split('/').pop();
      return makeHtmlCapture({
        request,
        url: requestUrl,
        html: `<html><body>详情 ${id}</body></html>`,
        structured: {
          url: requestUrl,
          title: `详情 ${id}`,
          lang: 'zh-CN',
          canonicalUrl: '',
          nextUrl: null,
          htmlLength: 40,
          meta: [],
          headings: [],
          text: `详情正文 ${id}`,
          links: [],
          images: [],
          tables: [],
          lists: [],
          forms: []
        },
        extracted: { id, title: `详情 ${id}` }
      });
    }

    const page = new URL(requestUrl).searchParams.get('page') || '1';
    if (page === '1') {
      return makeHtmlCapture({
        request,
        url: requestUrl,
        html: '<html><body>列表一</body></html>',
        extracted: {
          items: [{ id: '1', detailUrl: '/detail/1' }],
          nextUrl: '/list?page=2'
        }
      });
    }
    if (page === '2') {
      return makeHtmlCapture({
        request,
        url: requestUrl,
        html: '<html><body>列表二</body></html>',
        extracted: {
          items: [{ id: '2', detailUrl: '/detail/2' }],
          nextUrl: null
        }
      });
    }
    throw new Error(`未预期 HTML 请求：${requestUrl}`);
  });

  try {
    const result = await runCrawl({
      type: 'html',
      pageUrl: 'https://example.test/home',
      apiUrl: '/list',
      method: 'GET',
      headers: [{ key: 'Accept', value: 'text/html' }],
      outputDir,
      timeoutMs: 5000,
      waitAfterLoadMs: 0,
      html: {
        intervalMs: 25,
        listScript: '(ctx) => ({ items: [] })',
        saveRaw: true,
        pagination: {
          enabled: true,
          mode: 'auto',
          pageParam: 'page',
          startPage: 1,
          maxPages: 10
        },
        detail: {
          enabled: true,
          urlField: 'detailUrl',
          urlTemplate: '',
          idField: 'id',
          script: '(ctx) => ({})',
          concurrency: 1
        }
      }
    }, {
      sleep: async (ms) => {
        sleeps.push(ms);
      }
    });

    assert.equal(result.configType, 'html');
    assert.equal(result.listCount, 2);
    assert.equal(result.pagination.mode, 'auto');
    assert.equal(result.pagination.stopReason, 'no-next');
    assert.equal(result.pagination.requestedPages, 2);
    assert.equal(result.pagination.itemCount, 2);
    assert.equal(result.detail.total, 2);
    assert.equal(result.detail.succeeded, 2);
    assert.equal(result.detail.failed, 0);
    assert.deepEqual(
      requests.filter((item) => item.stage === 'list').map((item) => item.url),
      ['https://example.test/list', 'https://example.test/list?page=2']
    );
    assert.equal(requests.filter((item) => item.stage === 'detail').length, 2);
    assert.ok(sleeps.length >= 3, '分页和详情请求之间应使用爬取间隔');
    assert.ok(sleeps.every((ms) => ms === 25));

    const saved = JSON.parse(await fs.readFile(result.outputFile, 'utf8'));
    assert.equal(saved.configType, 'html');
    assert.equal(saved.items.length, 2);
    assert.equal(saved.response.status, 200);
    assert.equal(saved.response.title, '测试页面');
    assert.equal(saved.response.extracted, undefined);
    assert.equal(saved.response.html, undefined);
    assert.equal(saved.pagination.pages[0].response.extracted.items[0].id, '1');
    assert.equal(saved.pagination.pages[0].response.html, '<html><body>列表一</body></html>');
    assert.equal(saved.pagination.pages.length, 2);
    assert.equal(saved.pagination.pages[1].response.html, '<html><body>列表二</body></html>');
    assert.equal(saved.pagination.pages[1].response.structured.title, '测试页面');
    assert.equal(saved.pagination.pages[1].response.extracted.items[0].id, '2');
    assert.equal(saved.detail.items.length, 2);
    const detailOne = saved.detail.items.find((item) => item.id === '1');
    assert.equal(detailOne.ok, true);
    assert.equal(detailOne.request.method, 'GET');
    assert.equal(detailOne.request.headers[0].key, 'Accept');
    assert.deepEqual(detailOne.response.extracted, { id: '1', title: '详情 1' });
    assert.equal(detailOne.response.structured.title, '详情 1');
    assert.equal(detailOne.response.html, '<html><body>详情 1</body></html>');
  } finally {
    restore();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('HTML 页码模板按起始页递增、最大页数和脚本停止生效', async () => {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const outputDir = await fs.mkdtemp(path.join(tmpRoot, 'html-template-pagination-test-'));
  const listRequests = [];
  let stopWithHasNextFalse = false;

  const restore = installCrawlMocks(async (client, expression) => {
    const payload = parseHtmlPayload(expression);
    const request = payload.request;
    listRequests.push(request.apiUrl);
    const pageMatch = String(request.apiUrl).match(/cursor=(\d+)/);
    const page = pageMatch ? pageMatch[1] : '1';
    return makeHtmlCapture({
      request,
      url: resolveMockUrl(request.apiUrl),
      html: `<html><body>模板页 ${page}</body></html>`,
      extracted: stopWithHasNextFalse
        ? { items: [{ id: page }], hasNext: false }
        : { items: [{ id: page }] }
    });
  });

  try {
    const baseConfig = {
      type: 'html',
      pageUrl: 'https://example.test/home',
      apiUrl: '/list?cursor={{page}}',
      method: 'GET',
      headers: [{ key: 'Accept', value: 'text/html' }],
      outputDir,
      timeoutMs: 5000,
      waitAfterLoadMs: 0,
      html: {
        intervalMs: 0,
        listScript: '(ctx) => ({ items: [] })',
        pagination: {
          enabled: true,
          mode: 'template',
          pageParam: 'page',
          startPage: 2,
          maxPages: 2
        },
        detail: { enabled: false }
      }
    };

    const result = await runCrawl(baseConfig);
    assert.deepEqual(listRequests, ['/list?cursor=2', '/list?cursor=3']);
    assert.equal(result.pagination.mode, 'template');
    assert.equal(result.pagination.stopReason, 'max-pages');
    assert.equal(result.pagination.requestedPages, 2);
    assert.equal(result.pagination.itemCount, 2);

    listRequests.length = 0;
    stopWithHasNextFalse = true;
    const scriptStopConfig = {
      ...baseConfig,
      html: {
        ...baseConfig.html,
        pagination: {
          ...baseConfig.html.pagination,
          maxPages: 5
        }
      }
    };
    const scriptStopped = await runCrawl(scriptStopConfig);
    assert.deepEqual(listRequests, ['/list?cursor=2']);
    assert.equal(scriptStopped.pagination.stopReason, 'script-stop');
    assert.equal(scriptStopped.pagination.requestedPages, 1);
  } finally {
    restore();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('HTML 详情单条失败和缺失 URL 不中断整批任务', async () => {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const outputDir = await fs.mkdtemp(path.join(tmpRoot, 'html-detail-failure-test-'));
  const detailRequests = [];

  const restore = installCrawlMocks(async (client, expression) => {
    const payload = parseHtmlPayload(expression);
    const request = payload.request;
    if (payload.stage === 'list') {
      return makeHtmlCapture({
        request,
        url: resolveMockUrl(request.apiUrl),
        html: '<html><body>列表</body></html>',
        extracted: {
          items: [
            { id: '1', detailUrl: '/detail/1' },
            { id: '2', detailUrl: '/detail/2' },
            { id: '3' }
          ]
        }
      });
    }

    const requestUrl = resolveMockUrl(request.apiUrl);
    detailRequests.push(requestUrl);
    if (requestUrl.endsWith('/detail/1')) {
      return makeHtmlCapture({
        request,
        url: requestUrl,
        html: '<html><body>正常详情</body></html>',
        extracted: { id: '1', ok: true }
      });
    }
    return makeHtmlCapture({
      request,
      url: requestUrl,
      responseOverrides: { ok: false, status: 500, statusText: 'Server Error' }
    });
  });

  try {
    const result = await runCrawl({
      type: 'html',
      pageUrl: 'https://example.test/home',
      apiUrl: '/list',
      method: 'GET',
      headers: [{ key: 'Accept', value: 'text/html' }],
      outputDir,
      timeoutMs: 5000,
      waitAfterLoadMs: 0,
      html: {
        intervalMs: 0,
        listScript: '(ctx) => ({ items: [] })',
        pagination: { enabled: false },
        detail: {
          enabled: true,
          urlField: 'detailUrl',
          urlTemplate: '',
          idField: 'id',
          script: '(ctx) => ({})',
          concurrency: 2
        }
      }
    });

    assert.equal(result.detail.total, 3);
    assert.equal(result.detail.succeeded, 1);
    assert.equal(result.detail.failed, 1);
    assert.equal(result.detail.skipped, 1);
    assert.equal(result.detail.failures.length, 2);
    assert.equal(result.detail.failures.find((item) => item.index === 2).code, 'HTTP_ERROR');
    assert.equal(result.detail.failures.find((item) => item.index === 3).code, 'MISSING_DETAIL_URL');
    assert.deepEqual(
      detailRequests.map((url) => new URL(url).pathname).sort(),
      ['/detail/1', '/detail/2', '/detail/2', '/detail/2']
    );

    const saved = JSON.parse(await fs.readFile(result.outputFile, 'utf8'));
    assert.equal(saved.detail.items.length, 3);
    assert.equal(saved.detail.items[0].ok, true);
    assert.equal(saved.detail.items[1].ok, false);
    assert.equal(saved.detail.items[1].error.code, 'HTTP_ERROR');
    assert.equal(saved.detail.items[2].id, '3');
    assert.equal(saved.detail.items[2].error.code, 'MISSING_DETAIL_URL');
  } finally {
    restore();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('HTML 详情遇到登录失效立即中止整批任务', async () => {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const outputDir = await fs.mkdtemp(path.join(tmpRoot, 'html-detail-auth-test-'));
  let detailCalls = 0;

  const restore = installCrawlMocks(async (client, expression) => {
    const payload = parseHtmlPayload(expression);
    const request = payload.request;
    if (payload.stage === 'list') {
      return makeHtmlCapture({
        request,
        url: resolveMockUrl(request.apiUrl),
        extracted: {
          items: [
            { id: '1', detailUrl: '/detail/1' },
            { id: '2', detailUrl: '/detail/2' }
          ]
        }
      });
    }
    detailCalls += 1;
    return makeHtmlCapture({
      request,
      url: resolveMockUrl(request.apiUrl),
      responseOverrides: { ok: false, status: 401, statusText: 'Unauthorized' }
    });
  });

  try {
    await assert.rejects(
      () => runCrawl({
        type: 'html',
        pageUrl: 'https://example.test/home',
        apiUrl: '/list',
        method: 'GET',
        headers: [{ key: 'Accept', value: 'text/html' }],
        outputDir,
        timeoutMs: 5000,
        waitAfterLoadMs: 0,
        html: {
          intervalMs: 0,
          listScript: '(ctx) => ({ items: [] })',
          pagination: { enabled: false },
          detail: {
            enabled: true,
            urlField: 'detailUrl',
            urlTemplate: '',
            idField: 'id',
            script: '(ctx) => ({})',
            concurrency: 1
          }
        }
      }),
      (error) => error.code === 'AUTH_REQUIRED'
        && error.details.stage === 'detail'
        && error.details.response.status === 401
    );
    assert.equal(detailCalls, 1);
  } finally {
    restore();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('HTML 解析脚本运行失败返回 HTML_SCRIPT_ERROR 与页面预览', async () => {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const outputDir = await fs.mkdtemp(path.join(tmpRoot, 'html-script-error-test-'));

  const restore = installCrawlMocks(async (client, expression) => {
    const payload = parseHtmlPayload(expression);
    return makeHtmlCapture({
      request: payload.request,
      url: resolveMockUrl(payload.request.apiUrl),
      html: '<html><body>页面仍然存在</body></html>',
      scriptError: {
        name: 'Error',
        message: '列表脚本执行失败',
        stack: 'Error: 列表脚本执行失败'
      }
    });
  });

  try {
    await assert.rejects(
      () => runCrawl({
        type: 'html',
        pageUrl: 'https://example.test/home',
        apiUrl: '/list',
        method: 'GET',
        headers: [{ key: 'Accept', value: 'text/html' }],
        outputDir,
        timeoutMs: 5000,
        waitAfterLoadMs: 0,
        html: {
          intervalMs: 0,
          listScript: '(ctx) => ({ items: [] })',
          pagination: { enabled: false },
          detail: { enabled: false }
        }
      }),
      (error) => error.code === 'HTML_SCRIPT_ERROR'
        && error.details.stage === 'list'
        && error.details.scriptError.message === '列表脚本执行失败'
        && error.details.response.status === 200
    );
  } finally {
    restore();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('HTML 渲染抓取配合页码模板按页码导航翻页', async () => {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const outputDir = await fs.mkdtemp(path.join(tmpRoot, 'html-render-template-test-'));

  const navigated = [];
  const restore = installCrawlMocks(async (client, expression) => {
    if (expression.includes('selectorInvalid')) {
      return { readyState: 'complete', signature: '10:1', selectorFound: true, selectorInvalid: false };
    }
    return vm.runInNewContext(expression, {
      URL,
      location: { href: 'https://example.test/list?page=1' },
      document: { documentElement: { outerHTML: '<html><body>模板分页</body></html>' } },
      performance: { getEntriesByType: () => [{ responseStatus: 200 }] },
      DOMParser: class {
        parseFromString() {
          return minimalHtmlDocument({ title: '模板分页', nextHref: '' });
        }
      }
    });
  });
  const originalNavigate = cdp.navigate;
  cdp.navigate = async (client, url) => {
    navigated.push(url);
  };

  try {
    const result = await runCrawl({
      type: 'html',
      pageUrl: 'https://example.test/home',
      apiUrl: '/list?page={{page}}',
      method: 'GET',
      headers: [{ key: 'Accept', value: 'text/html' }],
      outputDir,
      timeoutMs: 5000,
      waitAfterLoadMs: 0,
      html: {
        intervalMs: 0,
        listScript: '(ctx) => ({ items: [{ id: ctx.url }] })',
        render: { enabled: true, stableMs: 100, timeoutMs: 2000, pollMs: 50 },
        pagination: { enabled: true, mode: 'template', pageParam: 'page', startPage: 1, maxPages: 2 },
        detail: { enabled: false }
      }
    });

    assert.deepEqual(navigated, [
      'https://example.test/home',
      'https://example.test/list?page=1',
      'https://example.test/list?page=2'
    ]);
    assert.equal(result.listCount, 2);
    assert.equal(result.pagination.mode, 'template');
    assert.equal(result.pagination.stopReason, 'max-pages');
  } finally {
    cdp.navigate = originalNavigate;
    restore();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('HTML 渲染抓取列表与详情分别使用各自的等待选择器', async () => {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const outputDir = await fs.mkdtemp(path.join(tmpRoot, 'html-render-selector-test-'));

  let currentHtml = '<html><body><ul class="list"><li>条目</li></ul></body></html>';
  const logs = [];
  const restore = installCrawlMocks(async (client, expression) => {
    if (expression.includes('selectorInvalid')) {
      const match = expression.match(/const selector = (".*?");/);
      const selector = match ? JSON.parse(match[1]) : '';
      const selectorFound = !selector || currentHtml.includes(selector.slice(1));
      return {
        readyState: 'complete',
        signature: currentHtml,
        selectorFound,
        selectorInvalid: false
      };
    }
    return vm.runInNewContext(expression, {
      URL,
      location: { href: 'https://example.test/list' },
      document: { documentElement: { outerHTML: currentHtml } },
      performance: { getEntriesByType: () => [{ responseStatus: 200 }] },
      DOMParser: class {
        parseFromString() {
          return minimalHtmlDocument({ title: '页面', nextHref: '' });
        }
      }
    });
  });
  const originalNavigate = cdp.navigate;
  cdp.navigate = async (client, url) => {
    currentHtml = url.includes('detail')
      ? '<html><body><h1 class="detail-title">详情</h1></body></html>'
      : '<html><body><ul class="list"><li>条目</li></ul></body></html>';
  };

  try {
    const result = await runCrawl({
      type: 'html',
      pageUrl: 'https://example.test/home',
      apiUrl: '/list',
      method: 'GET',
      headers: [{ key: 'Accept', value: 'text/html' }],
      outputDir,
      timeoutMs: 5000,
      waitAfterLoadMs: 0,
      html: {
        intervalMs: 0,
        listScript: '(ctx) => ({ items: [{ id: "1", detailUrl: "/detail.html?id=1" }] })',
        render: {
          enabled: true,
          selector: '.list',
          detailSelector: '.detail-title',
          stableMs: 100,
          timeoutMs: 600,
          pollMs: 50
        },
        pagination: { enabled: false },
        detail: {
          enabled: true,
          urlField: 'detailUrl',
          idField: 'id',
          script: '(ctx) => ({ title: ctx.title })',
          concurrency: 1
        }
      }
    }, { log: (line) => logs.push(line) });

    assert.equal(result.listCount, 1);
    assert.equal(result.detail.succeeded, 1);
    assert.equal(logs.some((line) => line.includes('等待页面稳定超时') || line.includes('未出现')), false);
  } finally {
    cdp.navigate = originalNavigate;
    restore();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('调试解析表达式在给定 HTML 上执行脚本并返回提取结果', async () => {
  const html = '<html><body>调试页面</body></html>';
  const run = (payload, overrides = {}) => vm.runInNewContext(
    buildHtmlParseExpression({
      html,
      baseUrl: 'https://example.test/list?page=3',
      ...payload
    }),
    {
      URL,
      DOMParser: class {
        parseFromString() {
          return overrides.document || minimalHtmlDocument({ nextHref: '/list?page=4' });
        }
      }
    }
  );

  const ok = await run({
    script: '(ctx) => ({ items: [{ url: ctx.url, title: ctx.title }], nextUrl: ctx.nextUrl })',
    stage: 'list',
    index: 3
  });
  assert.equal(ok.html, html);
  assert.equal(ok.response.status, 200);
  assert.equal(ok.structured.nextUrl, 'https://example.test/list?page=4');
  assert.deepEqual(JSON.parse(JSON.stringify(ok.extracted)), {
    items: [{ url: 'https://example.test/list?page=3', title: '列表页' }],
    nextUrl: 'https://example.test/list?page=4'
  });
  assert.equal(ok.scriptError, null);

  const noScript = await run({ stage: 'list' });
  assert.ok(Array.isArray(noScript.extracted.items));
  assert.equal(noScript.extractionMode, 'default');

  const detail = await run({
    script: '(ctx) => ({ id: ctx.item.id, index: ctx.index })',
    stage: 'detail',
    index: 5,
    item: { id: 'abc' }
  });
  assert.deepEqual(JSON.parse(JSON.stringify(detail.extracted)), { id: 'abc', index: 5 });

  const failed = await run({
    script: '(ctx) => { throw new Error("调试脚本爆炸") }',
    stage: 'list'
  });
  assert.equal(failed.extracted, null);
  assert.equal(failed.scriptError.message, '调试脚本爆炸');
});

test('调试抓取返回实际 HTML 与脚本结果，脚本运行失败仍保留 HTML', async () => {
  const baseConfig = {
    type: 'html',
    pageUrl: 'https://example.test/home',
    apiUrl: '/list?page=3',
    method: 'GET',
    headers: [{ key: 'Accept', value: 'text/html' }],
    timeoutMs: 5000,
    waitAfterLoadMs: 0,
    html: {
      intervalMs: 0,
      listScript: '(ctx) => ({ items: [] })',
      pagination: { enabled: false },
      detail: { enabled: false }
    }
  };

  let scriptErrorMode = false;
  let seenScript = null;
  const restore = installCrawlMocks(async (client, expression) => {
    const payload = parseHtmlPayload(expression);
    seenScript = payload.hasScript;
    return makeHtmlCapture({
      request: payload.request,
      url: resolveMockUrl(payload.request.apiUrl),
      html: '<html><body>调试列表</body></html>',
      extracted: scriptErrorMode ? null : { items: [{ id: '1' }] },
      scriptError: scriptErrorMode
        ? { name: 'Error', message: '调试脚本运行失败', stack: 'Error: 调试脚本运行失败' }
        : null
    });
  });

  try {
    const result = await debugHtmlCapture(baseConfig, {
      stage: 'list',
      script: '(ctx) => ({ items: [{ id: "1" }] })'
    });
    assert.equal(result.ok, true);
    assert.equal(result.stage, 'list');
    assert.equal(result.status, 200);
    assert.equal(result.html, '<html><body>调试列表</body></html>');
    assert.equal(result.htmlLength, '<html><body>调试列表</body></html>'.length);
    assert.equal(result.url, 'https://example.test/list?page=3');
    assert.equal(seenScript, true);
    assert.deepEqual(result.extracted, { items: [{ id: '1' }] });
    assert.equal(result.scriptError, null);

    scriptErrorMode = true;
    const failed = await debugHtmlCapture(baseConfig, {
      stage: 'list',
      script: '(ctx) => { throw new Error("调试脚本运行失败") }'
    });
    assert.equal(failed.ok, true);
    assert.equal(failed.html, '<html><body>调试列表</body></html>');
    assert.equal(failed.scriptError.message, '调试脚本运行失败');

    await assert.rejects(
      () => debugHtmlCapture(baseConfig, { stage: 'detail', url: '' }),
      /详情页 URL/
    );
    await assert.rejects(
      () => debugHtmlCapture({ ...baseConfig, type: 'api' }, { stage: 'list' }),
      /仅支持 HTML/
    );
  } finally {
    restore();
  }
});

test('调试解析接口在浏览器上下文按给定 HTML 重跑脚本并识别语法错误', async () => {
  let failWithSyntax = false;
  const restore = installCrawlMocks(async (client, expression) => {
    if (failWithSyntax) {
      throw new Error('SyntaxError: Unexpected end of input');
    }
    return vm.runInNewContext(expression, {
      URL,
      DOMParser: class {
        parseFromString() {
          return minimalHtmlDocument({ nextHref: '/list?page=3' });
        }
      }
    });
  });

  try {
    const result = await debugHtmlParse({
      html: '<html><body>调试页面</body></html>',
      baseUrl: 'https://example.test/list?page=2',
      script: '(ctx) => ({ items: [{ url: ctx.url, title: ctx.title }], nextUrl: ctx.nextUrl })',
      stage: 'list'
    });
    assert.equal(result.ok, true);
    assert.deepEqual(JSON.parse(JSON.stringify(result.extracted)), {
      items: [{ url: 'https://example.test/list?page=2', title: '列表页' }],
      nextUrl: 'https://example.test/list?page=3'
    });
    assert.equal(result.scriptError, null);
    assert.equal(result.structured.title, '列表页');

    failWithSyntax = true;
    const syntax = await debugHtmlParse({
      html: '<html><body>调试页面</body></html>',
      baseUrl: 'https://example.test/list?page=2',
      script: '(ctx) => {',
      stage: 'list'
    });
    assert.equal(syntax.ok, true);
    assert.equal(syntax.extracted, null);
    assert.equal(syntax.scriptError.name, 'SyntaxError');
    assert.match(syntax.scriptError.message, /SyntaxError/);

    await assert.rejects(
      () => debugHtmlParse({ html: '   ', script: '(ctx) => ({ items: [] })' }),
      /没有可解析的 HTML/
    );
  } finally {
    restore();
  }
});

test('HTML 渲染抓取详情页按并发 1 串行执行并复用同一采集标签页', async () => {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const outputDir = await fs.mkdtemp(path.join(tmpRoot, 'html-render-detail-serial-test-'));

  let inFlight = 0;
  let maxInFlight = 0;
  const navigated = [];
  const restore = installCrawlMocks(async (client, expression) => {
    if (expression.includes('selectorInvalid')) {
      return { readyState: 'complete', signature: '1:1', selectorFound: true, selectorInvalid: false };
    }
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      await new Promise((resolve) => setTimeout(resolve, 25));
      return await vm.runInNewContext(expression, {
        URL,
        location: { href: 'https://example.test/list' },
        document: { documentElement: { outerHTML: '<html><body>渲染页面</body></html>' } },
        performance: { getEntriesByType: () => [{ responseStatus: 200 }] },
        DOMParser: class {
          parseFromString() {
            return minimalHtmlDocument({ title: '渲染页面', nextHref: '' });
          }
        }
      });
    } finally {
      inFlight -= 1;
    }
  });
  const originalNavigate = cdp.navigate;
  cdp.navigate = async (client, url) => {
    navigated.push(url);
  };

  try {
    const result = await runCrawl({
      type: 'html',
      pageUrl: 'https://example.test/home',
      apiUrl: '/list',
      method: 'GET',
      headers: [{ key: 'Accept', value: 'text/html' }],
      outputDir,
      timeoutMs: 5000,
      waitAfterLoadMs: 0,
      html: {
        intervalMs: 0,
        listScript: '(ctx) => ({ items: [{ id: "1", detailUrl: "/detail/1" }, { id: "2", detailUrl: "/detail/2" }] })',
        render: { enabled: true, stableMs: 100, timeoutMs: 2000, pollMs: 50 },
        pagination: { enabled: true, mode: 'auto', maxPages: 1 },
        detail: {
          enabled: true,
          urlField: 'detailUrl',
          idField: 'id',
          script: '(ctx) => ({ id: ctx.item.id, url: ctx.url })',
          concurrency: 2
        }
      }
    });

    assert.equal(result.detail.total, 2);
    assert.equal(result.detail.succeeded, 2);
    assert.equal(result.detail.concurrency, 1);
    assert.equal(maxInFlight, 1);
    assert.deepEqual(navigated, [
      'https://example.test/home',
      'https://example.test/list',
      'https://example.test/detail/1',
      'https://example.test/detail/2'
    ]);
  } finally {
    cdp.navigate = originalNavigate;
    restore();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('HTML 结果默认只保存业务数据，开启 saveRaw 才带调试信息与原始内容', async () => {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const outputDir = await fs.mkdtemp(path.join(tmpRoot, 'html-save-raw-test-'));

  const restore = installCrawlMocks(async (client, expression) => {
    const payload = parseHtmlPayload(expression);
    const request = payload.request;
    const url = resolveMockUrl(request.apiUrl);
    if (payload.stage === 'detail') {
      const detailId = new URL(url).pathname.split('/').pop();
      if (detailId === 'fail') {
        return makeHtmlCapture({
          request,
          url,
          html: '<html><body>失败详情</body></html>',
          responseOverrides: { ok: false, status: 500, statusText: 'Error' }
        });
      }
      return makeHtmlCapture({
        request,
        url,
        html: '<html><body>详情原始 HTML</body></html>',
        structured: {
          url,
          title: '详情标题',
          lang: 'zh-CN',
          canonicalUrl: '',
          nextUrl: null,
          htmlLength: 30,
          meta: [],
          headings: [],
          text: '详情正文',
          links: [],
          images: [],
          tables: [],
          lists: [],
          forms: []
        },
        extracted: { title: '详情标题' }
      });
    }
    return makeHtmlCapture({
      request,
      url,
      html: '<html><body>列表原始 HTML</body></html>',
      extracted: {
        items: [
          { id: '1', detailUrl: '/detail/1' },
          { id: '2', detailUrl: '/detail/fail' }
        ]
      }
    });
  });

  const baseConfig = {
    type: 'html',
    pageUrl: 'https://example.test/home',
    apiUrl: '/list',
    method: 'GET',
    headers: [{ key: 'Accept', value: 'text/html' }],
    outputDir,
    timeoutMs: 5000,
    waitAfterLoadMs: 0,
    html: {
      intervalMs: 0,
      listScript: '(ctx) => ({ items: [] })',
      pagination: { enabled: true, mode: 'auto', maxPages: 1 },
      detail: {
        enabled: true,
        urlField: 'detailUrl',
        idField: 'id',
        script: '(ctx) => ({ title: ctx.title })',
        concurrency: 1
      }
    }
  };

  try {
    const slim = await runCrawl(baseConfig);
    const slimSaved = JSON.parse(await fs.readFile(slim.outputFile, 'utf8'));
    assert.deepEqual(
      Object.keys(slimSaved).sort(),
      ['configType', 'detail', 'durationMs', 'finishedAt', 'id', 'items', 'pagination', 'startedAt']
    );
    assert.equal(slimSaved.browser, undefined);
    assert.equal(slimSaved.page, undefined);
    assert.equal(slimSaved.request, undefined);
    assert.equal(slimSaved.response, undefined);
    assert.equal(slimSaved.items.length, 2);
    assert.deepEqual(slimSaved.pagination, {
      enabled: true,
      mode: 'auto',
      maxPages: 1,
      totalPages: null,
      requestedPages: 1,
      stopReason: 'max-pages',
      itemCount: 2
    });
    assert.deepEqual(
      Object.keys(slimSaved.detail).sort(),
      ['failed', 'items', 'skipped', 'succeeded', 'total']
    );
    assert.equal(slimSaved.detail.total, 2);
    assert.equal(slimSaved.detail.succeeded, 1);
    assert.equal(slimSaved.detail.failed, 1);
    const slimOk = slimSaved.detail.items.find((item) => item.id === '1');
    assert.equal(slimOk.index, 1);
    assert.equal(slimOk.id, '1');
    assert.equal(slimOk.ok, true);
    assert.deepEqual(slimOk.extracted, { title: '详情标题' });
    assert.equal(slimOk.structured.title, '详情标题');
    assert.equal(slimOk.structured.text, '详情正文');
    const slimFail = slimSaved.detail.items.find((item) => item.id === '2');
    assert.equal(slimFail.ok, false);
    assert.equal(slimFail.error.code, 'HTTP_ERROR');
    assert.equal(slimFail.response, undefined);
    assert.equal(slimFail.extracted, undefined);

    const raw = await runCrawl({
      ...baseConfig,
      html: { ...baseConfig.html, saveRaw: true }
    });
    const rawSaved = JSON.parse(await fs.readFile(raw.outputFile, 'utf8'));
    assert.equal(rawSaved.response.html, undefined);
    assert.equal(rawSaved.response.title, '测试页面');
    assert.equal(rawSaved.pagination.pages[0].response.html, '<html><body>列表原始 HTML</body></html>');
    assert.equal(rawSaved.pagination.pages[0].response.structured.title, '测试页面');
    assert.equal(rawSaved.page.url, 'https://example.test/home');
    assert.equal(rawSaved.request.method, 'GET');
    assert.ok(Array.isArray(rawSaved.pagination.pages));
    assert.equal(rawSaved.pagination.pages.length, 1);
    const rawOk = rawSaved.detail.items.find((item) => item.id === '1');
    assert.equal(rawOk.request.method, 'GET');
    assert.equal(rawOk.url, 'https://example.test/detail/1');
    assert.equal(rawOk.response.html, '<html><body>详情原始 HTML</body></html>');
    assert.equal(rawOk.response.structured.title, '详情标题');
    assert.deepEqual(rawOk.response.extracted, { title: '详情标题' });
  } finally {
    restore();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('HTML 详情附件配置默认值、校验与下载落盘', async () => {
  const defaultHtml = createDefaultConfig('html');
  assert.deepEqual(defaultHtml.html.detail.attachments, {
    enabled: false,
    field: 'attachments',
    dir: 'attachments',
    maxSizeMb: 50
  });

  const base = {
    type: 'html',
    pageUrl: 'https://example.test/home',
    apiUrl: '/list',
    method: 'GET',
    headers: [{ key: 'Accept', value: 'text/html' }],
    html: {
      detail: {
        enabled: true,
        urlField: 'detailUrl',
        idField: 'id',
        attachments: { enabled: true }
      }
    }
  };
  const validated = validateConfig(base);
  assert.equal(validated.html.detail.attachments.enabled, true);
  assert.equal(validated.html.detail.attachments.field, 'attachments');
  assert.equal(validated.html.detail.attachments.dir, 'attachments');
  assert.equal(validated.html.detail.attachments.maxSizeMb, 50);

  assert.throws(
    () => validateConfig({ ...base, html: { detail: { ...base.html.detail, attachments: { enabled: true, dir: '/abs/path' } } } }),
    /附件保存目录/
  );
  assert.throws(
    () => validateConfig({ ...base, html: { detail: { ...base.html.detail, attachments: { enabled: true, dir: '../escape' } } } }),
    /附件保存目录/
  );
  assert.equal(
    validateConfig({ ...base, html: { detail: { ...base.html.detail, attachments: { enabled: true, maxSizeMb: 0 } } } })
      .html.detail.attachments.maxSizeMb,
    50
  );
  assert.throws(
    () => validateConfig({ ...base, html: { detail: { ...base.html.detail, attachments: { enabled: true, maxSizeMb: 201 } } } }),
    /附件大小上限/
  );

  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const outputDir = await fs.mkdtemp(path.join(tmpRoot, 'html-attachments-test-'));

  const files = {
    'https://example.test/files/report': {
      status: 200,
      contentType: 'application/pdf',
      disposition: 'attachment; filename="report-2026.pdf"',
      body: 'PDF-CONTENT'
    },
    'https://example.test/files/raw.txt': {
      status: 200,
      contentType: 'text/plain',
      disposition: '',
      body: 'RAW-TEXT'
    },
    'https://example.test/files/404.pdf': {
      status: 404,
      statusText: 'Not Found',
      contentType: 'text/html',
      disposition: '',
      body: 'not found'
    },
    'https://example.test/files/huge.bin': {
      status: 200,
      contentType: 'application/octet-stream',
      disposition: '',
      body: 'x',
      contentLength: '999999999'
    }
  };

  const restore = installCrawlMocks(async (client, expression) => {
    if (expression.includes('btoa(')) {
      return vm.runInNewContext(expression, {
        btoa: (binary) => Buffer.from(binary, 'binary').toString('base64'),
        fetch: async (url) => {
          const file = files[url];
          if (!file) {
            throw new Error('unexpected attachment url: ' + url);
          }
          return {
            ok: file.status >= 200 && file.status < 300,
            status: file.status,
            statusText: file.statusText || 'OK',
            headers: {
              get(name) {
                const key = String(name).toLowerCase();
                if (key === 'content-type') return file.contentType || '';
                if (key === 'content-disposition') return file.disposition || '';
                if (key === 'content-length') return file.contentLength || '';
                return '';
              }
            },
            arrayBuffer: async () => Buffer.from(file.body)
          };
        }
      });
    }
    const payload = parseHtmlPayload(expression);
    const request = payload.request;
    const url = resolveMockUrl(request.apiUrl);
    if (payload.stage === 'detail') {
      return makeHtmlCapture({
        request,
        url,
        html: '<html><body>详情</body></html>',
        extracted: {
          title: '详情',
          attachments: [
            { name: '年报', url: '/files/report' },
            '/files/raw.txt',
            { name: '缺失', url: '/files/404.pdf' },
            { name: '大文件', url: '/files/huge.bin' },
            '/files/raw.txt'
          ]
        }
      });
    }
    return makeHtmlCapture({
      request,
      url,
      html: '<html><body>列表</body></html>',
      extracted: { items: [{ id: '1', detailUrl: '/detail/1' }] }
    });
  });

  try {
    const result = await runCrawl({
      type: 'html',
      pageUrl: 'https://example.test/home',
      apiUrl: '/list',
      method: 'GET',
      headers: [{ key: 'Accept', value: 'text/html' }],
      outputDir,
      timeoutMs: 5000,
      waitAfterLoadMs: 0,
      html: {
        intervalMs: 0,
        listScript: '(ctx) => ({ items: [] })',
        pagination: { enabled: false },
        detail: {
          enabled: true,
          urlField: 'detailUrl',
          idField: 'id',
          script: '(ctx) => ({})',
          concurrency: 1,
          attachments: { enabled: true, field: 'attachments', dir: 'attachments', maxSizeMb: 1 }
        }
      }
    });

    assert.equal(result.detail.succeeded, 1);
    const saved = JSON.parse(await fs.readFile(result.outputFile, 'utf8'));
    const detailItem = saved.detail.items[0];
    assert.equal(detailItem.ok, true);
    assert.equal(detailItem.attachments.length, 5);

    const [report, raw, notFound, huge, duplicate] = detailItem.attachments;
    assert.equal(report.ok, true);
    assert.equal(report.name, '年报.pdf');
    assert.equal(report.sizeBytes, 'PDF-CONTENT'.length);
    assert.match(report.file, /^attachments\/\d{8}-\d{6}-[0-9a-f]{4}\/年报\.pdf$/);
    assert.equal(await fs.readFile(path.join(outputDir, report.file), 'utf8'), 'PDF-CONTENT');

    assert.equal(raw.ok, true);
    assert.equal(raw.name, 'raw.txt');
    assert.equal(await fs.readFile(path.join(outputDir, raw.file), 'utf8'), 'RAW-TEXT');

    assert.equal(notFound.ok, false);
    assert.equal(notFound.name, '缺失');
    assert.equal(notFound.status, 404);
    assert.equal(notFound.error.code, 'ATTACHMENT_DOWNLOAD_FAILED');
    assert.match(notFound.error.message, /HTTP 404/);

    assert.equal(huge.ok, false);
    assert.equal(huge.error.code, 'ATTACHMENT_TOO_LARGE');

    assert.equal(duplicate.ok, true);
    assert.equal(duplicate.name, 'raw (2).txt');
    assert.equal(await fs.readFile(path.join(outputDir, duplicate.file), 'utf8'), 'RAW-TEXT');

    const attachmentFiles = await fs.readdir(path.join(outputDir, path.dirname(report.file)));
    assert.deepEqual(attachmentFiles.sort(), ['raw (2).txt', 'raw.txt', '年报.pdf'].sort());
  } finally {
    restore();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

function createFakeHtmlNode(tagName, attrs = {}) {
  return {
    tagName: String(tagName).toUpperCase(),
    attrs: { ...attrs },
    children: [],
    parentNode: null,
    _innerHTML: null,
    get innerHTML() {
      if (this._innerHTML != null) {
        return this._innerHTML;
      }
      return this.children.map((child) => child.outerHTML).join('');
    },
    set innerHTML(value) {
      this._innerHTML = String(value == null ? '' : value);
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? String(this.attrs[name]) : '';
    },
    setAttribute(name, value) {
      this.attrs[name] = String(value);
    },
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    replaceWith(replacement) {
      const parent = this.parentNode;
      if (!parent) {
        return;
      }
      const index = parent.children.indexOf(this);
      if (index >= 0) {
        parent.children.splice(index, 1, replacement);
      }
      replacement.parentNode = parent;
    },
    cloneNode(deep) {
      const copy = createFakeHtmlNode(this.tagName.toLowerCase(), this.attrs);
      copy._innerHTML = this._innerHTML;
      if (deep) {
        for (const child of this.children) {
          copy.appendChild(child.cloneNode(true));
        }
      }
      return copy;
    },
    querySelectorAll(selector) {
      const selectors = String(selector).split(',').map((part) => part.trim()).filter(Boolean);
      const results = [];
      const visit = (current) => {
        for (const child of current.children) {
          const tag = child.tagName.toLowerCase();
          const matched = selectors.some((raw) => {
            const parsed = raw.match(/^([a-z0-9]+)(?:\[([a-z0-9-]+)(?:="([^"]*)")?\])?$/i);
            if (!parsed || tag !== parsed[1].toLowerCase()) {
              return false;
            }
            if (!parsed[2]) {
              return true;
            }
            const value = child.getAttribute(parsed[2]);
            if (parsed[3] !== undefined) {
              return value === parsed[3];
            }
            return value !== '';
          });
          if (matched) {
            results.push(child);
          }
          visit(child);
        }
      };
      visit(this);
      return results;
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    },
    get outerHTML() {
      const attrsText = Object.entries(this.attrs)
        .map(([name, value]) => ` ${name}="${String(value).replace(/"/g, '&quot;')}"`)
        .join('');
      return `<${this.tagName.toLowerCase()}${attrsText}>${this.innerHTML}</${this.tagName.toLowerCase()}>`;
    }
  };
}

function createFakeDocument(url, rootElement) {
  return {
    URL: url,
    documentElement: rootElement,
    querySelectorAll(selector) {
      return rootElement.querySelectorAll(selector);
    },
    querySelector(selector) {
      return rootElement.querySelector(selector);
    },
    createElement(tagName) {
      return createFakeHtmlNode(tagName);
    }
  };
}

test('渲染模式 iframe 内联：同源递归、外部帧匹配与未内联标记', () => {
  const grandRoot = createFakeHtmlNode('html');
  const grandBody = createFakeHtmlNode('body');
  const grandText = createFakeHtmlNode('p');
  grandText._innerHTML = '孙级内容';
  grandBody.appendChild(grandText);
  grandRoot.appendChild(grandBody);
  const grandDoc = createFakeDocument('https://example.test/inner/nested.html', grandRoot);

  const childRoot = createFakeHtmlNode('html');
  const childBody = createFakeHtmlNode('body');
  const childText = createFakeHtmlNode('h1');
  childText._innerHTML = '同源内层';
  childBody.appendChild(childText);
  const nestedFrame = createFakeHtmlNode('iframe', { src: 'nested.html' });
  nestedFrame.contentDocument = grandDoc;
  childBody.appendChild(nestedFrame);
  childRoot.appendChild(childBody);
  const childDoc = createFakeDocument('https://example.test/inner/1', childRoot);

  const topRoot = createFakeHtmlNode('html');
  const topBody = createFakeHtmlNode('body');
  topRoot.appendChild(topBody);
  const sameFrame = createFakeHtmlNode('iframe', { src: '/inner/1' });
  sameFrame.contentDocument = childDoc;
  topBody.appendChild(sameFrame);
  const externalFrame = createFakeHtmlNode('iframe', { src: 'https://other.test/frame' });
  Object.defineProperty(externalFrame, 'contentDocument', {
    get() {
      throw new Error('Blocked a frame with origin');
    }
  });
  topBody.appendChild(externalFrame);
  const blockedFrame = createFakeHtmlNode('iframe', { src: 'https://blocked.test/none' });
  blockedFrame.contentDocument = null;
  topBody.appendChild(blockedFrame);

  const topDoc = createFakeDocument('https://example.test/detail', topRoot);
  const externalFrames = [{
    url: 'https://other.test/frame',
    html: '<html><body><h2>外部内容</h2></body></html>'
  }];
  const originalDOMParser = global.DOMParser;
  global.DOMParser = class {
    parseFromString(html) {
      const bodyMatch = String(html).match(/<body[^>]*>([\s\S]*?)<\/body>/i);
      const root = createFakeHtmlNode('html');
      const body = createFakeHtmlNode('body');
      body._innerHTML = bodyMatch ? bodyMatch[1] : String(html);
      root.appendChild(body);
      const doc = createFakeDocument('', root);
      doc.body = body;
      return doc;
    }
  };
  try {
    const result = collectRenderedFrameHtml(topDoc, externalFrames);
    assert.match(result.html, /data-iframe-src="https:\/\/example\.test\/inner\/1"/);
    assert.match(result.html, /data-iframe-inlined="true"/);
    assert.match(result.html, /同源内层/);
    assert.match(result.html, /孙级内容/);
    assert.match(result.html, /外部内容/);
    assert.match(result.html, /blocked\.test/);

    const same = result.frames.find((frame) => frame.url === 'https://example.test/inner/1');
    assert.equal(same.inlined, true);
    assert.equal(same.depth, 0);
    const nested = result.frames.find((frame) => frame.url === 'https://example.test/inner/nested.html');
    assert.equal(nested.inlined, true);
    assert.equal(nested.depth, 1);
    const external = result.frames.find((frame) => frame.url === 'https://other.test/frame');
    assert.equal(external.inlined, true);
    const blocked = result.frames.find((frame) => frame.url === 'https://blocked.test/none');
    assert.equal(blocked.inlined, false);
    assert.equal(blocked.reason, 'cross-origin-or-not-ready');
  } finally {
    if (originalDOMParser === undefined) {
      delete global.DOMParser;
    } else {
      global.DOMParser = originalDOMParser;
    }
  }
});

test('渲染模式解析脚本访问 ctx 缺失字段时返回告警', async () => {
  const html = '<html><body>渲染页面</body></html>';
  const capture = await vm.runInNewContext(
    buildHtmlRenderedCaptureExpression({
      script: '(ctx) => ({ title: ctx.title, missing: ctx.content, again: ctx.content })',
      stage: 'detail',
      index: 1
    }),
    {
      URL,
      location: { href: 'https://example.test/detail/1' },
      document: { documentElement: { outerHTML: html } },
      performance: { getEntriesByType: () => [{ responseStatus: 200 }] },
      DOMParser: class {
        parseFromString() {
          return minimalHtmlDocument({ title: '渲染详情' });
        }
      }
    }
  );
  assert.equal(capture.scriptError, null);
  assert.deepEqual(JSON.parse(JSON.stringify(capture.extracted)), { title: '渲染详情' });
  assert.deepEqual(JSON.parse(JSON.stringify(capture.scriptWarnings)), ['content']);
  assert.deepEqual(JSON.parse(JSON.stringify(capture.frames)), []);
});

test('跨域 iframe 通过 CDP target 会话与帧上下文读取', async () => {
  const calls = [];
  const client = {
    Target: {
      async getTargets() {
        return {
          targetInfos: [
            { type: 'iframe', url: 'https://other.test/oopif', targetId: 't1' },
            { type: 'page', url: 'https://example.test/detail', targetId: 'p1' }
          ]
        };
      },
      async attachToTarget(params) {
        calls.push(['attach', params.targetId]);
        return { sessionId: 'session-1' };
      },
      async detachFromTarget(params) {
        calls.push(['detach', params.sessionId]);
      }
    },
    Page: {
      async getFrameTree() {
        return {
          frameTree: {
            frame: { id: 'main', url: 'https://example.test/detail' },
            childFrames: [
              { frame: { id: 'f1', url: 'https://cross.test/inframe' } },
              { frame: { id: 'f2', url: 'https://other.test/oopif' } }
            ]
          }
        };
      },
      async createIsolatedWorld(params) {
        calls.push(['world', params.frameId]);
        return { executionContextId: 9 };
      }
    },
    Runtime: {
      async evaluate(params) {
        calls.push(['frame-eval', params.contextId]);
        return {
          result: {
            value: { url: 'https://cross.test/inframe', html: '<html><body>frame 内容</body></html>' }
          }
        };
      }
    },
    async send(method, params, sessionId) {
      calls.push(['send', method, sessionId]);
      return {
        result: {
          value: { url: 'https://other.test/oopif', html: '<html><body>oopif 内容</body></html>' }
        }
      };
    }
  };

  const results = await cdp.getExternalFrameContents(client);
  assert.equal(results.length, 2);
  assert.equal(
    results.find((item) => item.url === 'https://other.test/oopif').html,
    '<html><body>oopif 内容</body></html>'
  );
  assert.equal(
    results.find((item) => item.url === 'https://cross.test/inframe').html,
    '<html><body>frame 内容</body></html>'
  );
  assert.ok(calls.some((call) => call[0] === 'attach' && call[1] === 't1'));
  assert.ok(calls.some((call) => call[0] === 'detach' && call[1] === 'session-1'));
  assert.ok(calls.some((call) => call[0] === 'world' && call[1] === 'f1'));
  assert.ok(calls.some((call) => call[0] === 'send' && call[1] === 'Runtime.evaluate' && call[2] === 'session-1'));
  assert.deepEqual(await cdp.getExternalFrameContents({}), []);
});

test('页面稳定探针把同源 iframe DOM 变化与选择器计入判定', async () => {
  let innerHtml = '<p>加载中</p>';
  let innerReady = false;
  let lastSignature = '';
  const runProbe = (expression) => {
    const frameDoc = {
      readyState: 'complete',
      documentElement: { outerHTML: innerHtml },
      querySelector: (selector) => (selector === '.inner-ready' && innerReady ? {} : null),
      querySelectorAll: () => []
    };
    const doc = {
      readyState: 'complete',
      documentElement: { outerHTML: '<html><body>外层</body></html>' },
      querySelector: () => null,
      querySelectorAll: (selector) => (selector === 'iframe' ? [{ contentDocument: frameDoc }] : [])
    };
    const value = vm.runInNewContext(expression, { document: doc });
    lastSignature = value.signature;
    return value;
  };
  let calls = 0;
  const probe = await cdp.waitForStablePage({}, {
    selector: '.inner-ready',
    stableMs: 0,
    timeoutMs: 1000,
    pollMs: 1,
    sleep: async () => {},
    evaluate: async (client, expression) => {
      calls += 1;
      if (calls >= 2) {
        innerReady = true;
        innerHtml = '<p>已完成</p>';
      }
      return runProbe(expression);
    }
  });
  assert.equal(probe.settled, true);
  assert.equal(probe.selectorFound, true);
  assert.ok(calls >= 3);
  assert.equal(lastSignature.split('~').length, 2);
});

test('详情页 iframe 未内联与 ctx 缺失字段会写入结果并输出日志', async () => {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const outputDir = await fs.mkdtemp(path.join(tmpRoot, 'html-frame-report-test-'));
  const logs = [];
  const restore = installCrawlMocks(async (client, expression) => {
    const payload = parseHtmlPayload(expression);
    const request = payload.request;
    const url = resolveMockUrl(request.apiUrl);
    if (payload.stage === 'detail') {
      const capture = makeHtmlCapture({
        request,
        url,
        html: '<html><body><h1>详情</h1></body></html>',
        extracted: { title: '详情' }
      });
      capture.frames = [{
        src: 'https://other.test/x',
        url: 'https://other.test/x',
        inlined: false,
        reason: 'cross-origin'
      }];
      capture.scriptWarnings = ['content'];
      return capture;
    }
    return makeHtmlCapture({
      request,
      url,
      html: '<html><body>列表</body></html>',
      extracted: { items: [{ id: '1', detailUrl: '/detail/1' }] }
    });
  });

  try {
    const result = await runCrawl({
      type: 'html',
      pageUrl: 'https://example.test/home',
      apiUrl: '/list',
      method: 'GET',
      headers: [{ key: 'Accept', value: 'text/html' }],
      outputDir,
      timeoutMs: 5000,
      waitAfterLoadMs: 0,
      html: {
        intervalMs: 0,
        listScript: '(ctx) => ({ items: [] })',
        pagination: { enabled: false },
        detail: {
          enabled: true,
          urlField: 'detailUrl',
          idField: 'id',
          script: '(ctx) => ({ title: ctx.title })',
          concurrency: 1
        }
      }
    }, { log: (message) => logs.push(message) });

    const saved = JSON.parse(await fs.readFile(result.outputFile, 'utf8'));
    const item = saved.detail.items[0];
    assert.equal(item.ok, true);
    assert.ok(item.structured);
    assert.equal(item.structured.title, '测试页面');
    assert.equal(item.frames.length, 1);
    assert.equal(item.frames[0].inlined, false);
    assert.deepEqual(item.warnings, ['content']);
    assert.ok(logs.some((line) => line.includes('iframe 未内联') && line.includes('https://other.test/x')));
    assert.ok(logs.some((line) => line.includes('ctx 中不存在的字段') && line.includes('content')));
  } finally {
    restore();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('静态抓取与接口响应按 charset 与 meta 解码 GBK 内容', async () => {
  const gbkBytes = Buffer.concat([
    Buffer.from('<html><head><meta charset="gbk"><title>', 'ascii'),
    Buffer.from([0xb1, 0xea, 0xcc, 0xe2]),
    Buffer.from('</title></head><body>', 'ascii'),
    Buffer.from([0xd5, 0xfd, 0xce, 0xc4]),
    Buffer.from('</body></html>', 'ascii')
  ]);
  assert.match(decodeResponseBuffer(gbkBytes, 'text/html'), /标题/);
  assert.match(decodeResponseBuffer(gbkBytes, 'text/html; charset=gb2312'), /正文/);

  const capture = await vm.runInNewContext(
    buildHtmlCaptureExpression(
      { apiUrl: 'https://example.test/list', method: 'GET', queryParams: [], headers: [], timeoutMs: 5000 },
      { stage: 'list' }
    ),
    {
      URL,
      AbortController,
      setTimeout,
      clearTimeout,
      TextDecoder,
      location: { href: 'https://example.test/home' },
      fetch: async () => ({
        ok: true,
        status: 200,
        statusText: 'OK',
        url: 'https://example.test/list',
        headers: {
          get: (name) => (String(name).toLowerCase() === 'content-type' ? 'text/html; charset=gbk' : ''),
          entries: () => [['content-type', 'text/html; charset=gbk']]
        },
        arrayBuffer: async () => gbkBytes
      }),
      DOMParser: class {
        parseFromString() {
          return minimalHtmlDocument({ title: 'GBK 页面', nextHref: '' });
        }
      }
    }
  );
  assert.match(capture.html, /标题/);
  assert.match(capture.html, /正文/);
  assert.equal(capture.structured.title, 'GBK 页面');
});

test('不同详情的同名附件不会互相覆盖', async () => {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const outputDir = await fs.mkdtemp(path.join(tmpRoot, 'html-attachment-dedupe-test-'));
  const restore = installCrawlMocks(async (client, expression) => {
    if (expression.includes('btoa(')) {
      return vm.runInNewContext(expression, {
        btoa: (binary) => Buffer.from(binary, 'binary').toString('base64'),
        TextDecoder,
        fetch: async (url) => ({
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: {
            get: (name) => {
              const key = String(name).toLowerCase();
              if (key === 'content-type') return 'application/pdf';
              if (key === 'content-disposition') return 'attachment; filename="report.pdf"';
              return '';
            }
          },
          arrayBuffer: async () => Buffer.from(`BODY:${url}`)
        })
      });
    }
    const payload = parseHtmlPayload(expression);
    const request = payload.request;
    const url = resolveMockUrl(request.apiUrl);
    if (payload.stage === 'detail') {
      return makeHtmlCapture({
        request,
        url,
        html: '<html><body>详情</body></html>',
        extracted: { title: '详情', attachments: [{ name: '超长附件名称'.repeat(24), url: '/files/report.pdf' }] }
      });
    }
    return makeHtmlCapture({
      request,
      url,
      html: '<html><body>列表</body></html>',
      extracted: {
        items: [
          { id: '1', detailUrl: '/detail/1' },
          { id: '2', detailUrl: '/detail/2' }
        ]
      }
    });
  });

  try {
    const result = await runCrawl({
      type: 'html',
      pageUrl: 'https://example.test/home',
      apiUrl: '/list',
      method: 'GET',
      headers: [{ key: 'Accept', value: 'text/html' }],
      outputDir,
      timeoutMs: 5000,
      waitAfterLoadMs: 0,
      html: {
        intervalMs: 0,
        listScript: '(ctx) => ({ items: [] })',
        pagination: { enabled: false },
        detail: {
          enabled: true,
          urlField: 'detailUrl',
          idField: 'id',
          script: '(ctx) => ({})',
          concurrency: 1,
          attachments: { enabled: true, field: 'attachments', dir: 'attachments', maxSizeMb: 1 }
        }
      }
    });
    const saved = JSON.parse(await fs.readFile(result.outputFile, 'utf8'));
    const items = saved.detail.items;
    assert.equal(items.length, 2);
    const fileA = items[0].attachments[0].file;
    const fileB = items[1].attachments[0].file;
    assert.notEqual(fileA, fileB);
    assert.ok(path.basename(fileA).length <= 120 && fileA.endsWith('.pdf'), fileA);
    assert.ok(path.basename(fileB).length <= 120 && fileB.endsWith('.pdf'), fileB);
    assert.equal(await fs.readFile(path.join(outputDir, fileA), 'utf8'), 'BODY:https://example.test/files/report.pdf');
    assert.equal(await fs.readFile(path.join(outputDir, fileB), 'utf8'), 'BODY:https://example.test/files/report.pdf');
  } finally {
    restore();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('附件返回登录页时中止整批任务并提示重新登录', async () => {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const outputDir = await fs.mkdtemp(path.join(tmpRoot, 'html-attachment-auth-test-'));
  const restore = installCrawlMocks(async (client, expression) => {
    if (expression.includes('btoa(')) {
      return {
        ok: false,
        status: 200,
        authRequired: true,
        error: '附件链接返回登录页，登录态可能已失效'
      };
    }
    const payload = parseHtmlPayload(expression);
    const request = payload.request;
    const url = resolveMockUrl(request.apiUrl);
    if (payload.stage === 'detail') {
      return makeHtmlCapture({
        request,
        url,
        html: '<html><body>详情</body></html>',
        extracted: { title: '详情', attachments: [{ name: '年报', url: '/files/report.pdf' }] }
      });
    }
    return makeHtmlCapture({
      request,
      url,
      html: '<html><body>列表</body></html>',
      extracted: {
        items: [
          { id: '1', detailUrl: '/detail/1' },
          { id: '2', detailUrl: '/detail/2' }
        ]
      }
    });
  });

  try {
    await assert.rejects(
      () => runCrawl({
        type: 'html',
        pageUrl: 'https://example.test/home',
        apiUrl: '/list',
        method: 'GET',
        headers: [{ key: 'Accept', value: 'text/html' }],
        outputDir,
        timeoutMs: 5000,
        waitAfterLoadMs: 0,
        html: {
          intervalMs: 0,
          listScript: '(ctx) => ({ items: [] })',
          pagination: { enabled: false },
          detail: {
            enabled: true,
            urlField: 'detailUrl',
            idField: 'id',
            script: '(ctx) => ({})',
            concurrency: 1,
            attachments: { enabled: true, field: 'attachments', dir: 'attachments', maxSizeMb: 1 }
          }
        }
      }),
      (error) => error.code === 'AUTH_REQUIRED'
    );
  } finally {
    restore();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('跨域 iframe 内部再嵌套跨域 iframe 时递归内联', () => {
  const topRoot = createFakeHtmlNode('html');
  const topBody = createFakeHtmlNode('body');
  topRoot.appendChild(topBody);
  const outerFrame = createFakeHtmlNode('iframe', { src: 'https://outer.test/a' });
  Object.defineProperty(outerFrame, 'contentDocument', {
    get() {
      throw new Error('Blocked a frame');
    }
  });
  topBody.appendChild(outerFrame);
  const topDoc = createFakeDocument('https://page.test/detail', topRoot);
  const externalFrames = [
    { url: 'https://outer.test/a', html: '<html><body><iframe src="https://inner.test/b"></iframe></body></html>' },
    { url: 'https://inner.test/b', html: '<html><body><p>嵌套外部内容</p></body></html>' }
  ];
  const originalDOMParser = global.DOMParser;
  global.DOMParser = class {
    parseFromString(html) {
      const text = String(html);
      const bodyMatch = text.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
      const inner = bodyMatch ? bodyMatch[1] : text;
      const root = createFakeHtmlNode('html');
      const body = createFakeHtmlNode('body');
      const iframeRegex = /<iframe\b[^>]*src=["']([^"']+)["'][^>]*>\s*<\/iframe>/gi;
      let lastIndex = 0;
      let match;
      while ((match = iframeRegex.exec(inner)) !== null) {
        if (match.index > lastIndex) {
          const textNode = createFakeHtmlNode('span');
          textNode._innerHTML = inner.slice(lastIndex, match.index);
          body.appendChild(textNode);
        }
        body.appendChild(createFakeHtmlNode('iframe', { src: match[1] }));
        lastIndex = iframeRegex.lastIndex;
      }
      if (lastIndex < inner.length) {
        const textNode = createFakeHtmlNode('span');
        textNode._innerHTML = inner.slice(lastIndex);
        body.appendChild(textNode);
      }
      root.appendChild(body);
      const doc = createFakeDocument('', root);
      doc.body = body;
      return doc;
    }
  };
  try {
    const result = collectRenderedFrameHtml(topDoc, externalFrames);
    assert.match(result.html, /嵌套外部内容/);
    assert.match(result.html, /data-iframe-src="https:\/\/inner\.test\/b"/);
    const inner = result.frames.find((frame) => frame.url === 'https://inner.test/b');
    assert.equal(inner.inlined, true);
  } finally {
    if (originalDOMParser === undefined) {
      delete global.DOMParser;
    } else {
      global.DOMParser = originalDOMParser;
    }
  }
});
