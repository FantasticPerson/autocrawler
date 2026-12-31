'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const cdp = require('../lib/cdp');
const {
  activateConfig,
  convertBody,
  createConfig,
  deleteConfig,
  getConfigState,
  normalizeConfig,
  saveConfig,
  updateConfig,
  validateConfig
} = require('../lib/config');
const {
  buildDetailRequestConfig,
  buildPageRequestConfig,
  buildRequestExpression,
  collectDetails,
  extractListItems,
  getByPath,
  isAuthResponse,
  isAuthSnapshot,
  parsePaginationTotal,
  runCrawl,
  toRequestPreview
} = require('../lib/crawler');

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

function sampleConfig(overrides = {}) {
  return {
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    method: 'GET',
    headers: [{ key: 'Accept', value: 'application/json' }],
    ...overrides
  };
}

test('标准化配置并允许等待时间为 0', () => {
  const config = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    method: 'post',
    queryParams: { pageNo: 1, pageSize: '20' },
    headers: { Accept: 'application/json' },
    body: '{"ok":true}',
    waitAfterLoadMs: 0
  });

  assert.equal(config.method, 'POST');
  assert.equal(config.waitAfterLoadMs, 0);
  assert.deepEqual(config.queryParams, [
    { key: 'pageNo', value: '1' },
    { key: 'pageSize', value: '20' }
  ]);
  assert.equal(config.keepPageOpen, false);
});

test('保留采集标签页配置可以开启', () => {
  const config = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    keepPageOpen: true
  });

  assert.equal(config.keepPageOpen, true);
});

test('拒绝缺失地址和非法 JSON 请求体', () => {
  assert.throws(
    () => validateConfig({ pageUrl: '', apiUrl: '/api/list' }),
    (error) => error.code === 'VALIDATION_ERROR'
  );

  assert.throws(
    () => validateConfig({
      pageUrl: 'https://example.test/home',
      apiUrl: '/api/list',
      method: 'POST',
      body: '{invalid'
    }),
    (error) => error.code === 'VALIDATION_ERROR'
  );
});

test('识别登录页和 401 / 403 响应', () => {
  assert.equal(isAuthSnapshot({ url: 'https://sso.example.test/login', title: '登录' }, ['login']), true);
  assert.equal(isAuthResponse({ status: 401 }, ['login']), true);
  assert.equal(isAuthResponse({ status: 403 }, ['login']), true);
  assert.equal(isAuthResponse({ status: 200, contentType: 'application/json', text: '{}' }, ['login']), false);
});

test('请求表达式携带凭证、参数和请求方法', () => {
  const config = normalizeConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    method: 'GET',
    queryParams: [{ key: 'pageNo', value: '2' }],
    headers: [{ key: 'Accept', value: 'application/json' }]
  });
  const expression = buildRequestExpression(config);

  assert.match(expression, /credentials: 'include'/);
  assert.match(expression, /\/api\/list/);
  assert.match(expression, /"pageNo"/);
  assert.match(expression, /"method":"GET"/);
});

test('请求表达式返回实际发出的 URL、Header 和转换后的 Body', async () => {
  const config = validateConfig({
    pageUrl: 'http://50.88.1.196:8899/wwpt',
    apiUrl: 'http://50.88.1.196:8899/wwpt/receiveinfo/jrjbquery.action',
    method: 'POST',
    queryParams: [{ key: 'debug', value: '1' }],
    headers: [{ key: 'Accept', value: 'application/json' }],
    body: '{"page": 1}',
    bodyType: 'json'
  });
  let captured = null;
  const response = await vm.runInNewContext(buildRequestExpression(config), {
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    location: { href: 'http://50.88.1.196:8899/wwpt' },
    fetch: async (url, options) => {
      captured = { url, options };
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        url,
        headers: { get: () => 'application/json' },
        text: async () => '{}'
      };
    }
  });

  assert.equal(captured.url, 'http://50.88.1.196:8899/wwpt/receiveinfo/jrjbquery.action?debug=1');
  assert.equal(captured.options.method, 'POST');
  assert.equal(captured.options.headers['Content-Type'], 'application/json');
  assert.equal(response.request.url, captured.url);
  assert.equal(response.request.method, 'POST');
  assert.equal(response.request.body, '{"page":1}');
  assert.equal(response.request.headers['Content-Type'], 'application/json');
});

test('实际请求预览保留地址和 Body，并脱敏敏感 Header', () => {
  const preview = toRequestPreview({
    method: 'post',
    url: 'https://example.test/api/list?page=1',
    headers: {
      Accept: 'application/json',
      Authorization: 'Bearer secret',
      Cookie: 'sid=1'
    },
    body: '{"page":1}'
  });

  assert.equal(preview.method, 'POST');
  assert.equal(preview.url, 'https://example.test/api/list?page=1');
  assert.equal(preview.body, '{"page":1}');
  assert.deepEqual(preview.headers, [
    { key: 'Accept', value: 'application/json' },
    { key: 'Authorization', value: '***' },
    { key: 'Cookie', value: '***' }
  ]);
  assert.equal(toRequestPreview(null), null);
});

test('任务成功后按配置关闭或保留标签页，失败时返回实际请求', async () => {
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
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const outputDir = await fs.mkdtemp(path.join(tmpRoot, 'keep-page-test-'));
  const closed = [];
  let created = 0;
  let evaluateResult = null;

  try {
    cdp.getBrowserVersion = async () => ({ browser: 'Test Chrome', protocolVersion: '1.3' });
    cdp.createPage = async () => {
      created += 1;
      return { id: `target-${created}` };
    };
    cdp.connectToTarget = async () => ({ close: async () => {} });
    cdp.navigate = async () => {};
    cdp.getPageSnapshot = async () => ({
      url: 'https://example.test/home',
      title: '首页',
      readyState: 'complete'
    });
    cdp.evaluate = async () => evaluateResult;
    cdp.closeTarget = async ({ target }) => {
      closed.push(target.id);
    };
    cdp.listPages = async () => [{ id: 'target-2' }];

    evaluateResult = {
      ok: true,
      status: 200,
      statusText: 'OK',
      url: 'https://example.test/api/list?page=1',
      contentType: 'application/json',
      headers: [['content-type', 'application/json']],
      text: '{"ok":true}',
      request: {
        method: 'POST',
        url: 'https://example.test/api/list?page=1',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: '{"page":1}'
      }
    };

    const baseConfig = {
      pageUrl: 'https://example.test/home',
      apiUrl: '/api/list',
      method: 'POST',
      body: '{"page":1}',
      outputDir,
      timeoutMs: 5000,
      waitAfterLoadMs: 0
    };

    const success = await runCrawl({ ...baseConfig, keepPageOpen: false });
    assert.deepEqual(closed, ['target-1']);
    assert.equal(success.request.url, 'https://example.test/api/list?page=1');
    assert.equal(success.request.body, '{"page":1}');
    assert.equal(success.request.headers.find((item) => item.key === 'Content-Type').value, 'application/json');

    evaluateResult = {
      ok: false,
      status: 500,
      statusText: 'Server Error',
      url: 'https://example.test/api/list?page=1',
      contentType: 'text/html',
      headers: [],
      text: '<html>boom</html>',
      request: {
        method: 'POST',
        url: 'https://example.test/api/list?page=1',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: '{"page":1}'
      }
    };
    const logs = [];
    await assert.rejects(
      () => runCrawl(
        { ...baseConfig, keepPageOpen: true },
        { log: (message) => logs.push(message) }
      ),
      (error) => error.code === 'HTTP_ERROR'
        && error.details.request.url === 'https://example.test/api/list?page=1'
        && error.details.request.body === '{"page":1}'
        && error.details.response.status === 500
    );
    assert.deepEqual(closed, ['target-1']);
    assert.ok(logs.some((message) => message.includes('采集标签页已保留')));

    evaluateResult = {
      ok: true,
      status: 200,
      statusText: 'OK',
      url: 'https://example.test/api/list?page=1',
      contentType: 'application/json',
      headers: [['content-type', 'application/json']],
      text: '{"ok":true}',
      request: {
        method: 'POST',
        url: 'https://example.test/api/list?page=1',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: '{"page":1}'
      }
    };
    const reuseLogs = [];
    await runCrawl(
      { ...baseConfig, keepPageOpen: true },
      { log: (message) => reuseLogs.push(message) }
    );
    assert.equal(created, 2);
    assert.deepEqual(closed, ['target-1']);
    assert.ok(reuseLogs.some((message) => message.includes('复用已保留的采集标签页')));

    await runCrawl({ ...baseConfig, keepPageOpen: false });
    assert.equal(created, 3);
    assert.deepEqual(closed, ['target-1', 'target-2', 'target-3']);
  } finally {
    Object.assign(cdp, originals);
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('标准化详情采集配置并校验占位符', () => {
  const config = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    detail: {
      enabled: true,
      listPath: ' data.rows ',
      idField: ' record.id ',
      apiUrl: '/api/detail/{{id}}',
      method: 'post',
      queryParams: { pageSource: 'web' },
      body: '{"id":"{{id}}"}',
      concurrency: 3,
      delayMs: 100
    }
  });

  assert.equal(config.detail.enabled, true);
  assert.equal(config.detail.listPath, 'data.rows');
  assert.equal(config.detail.idField, 'record.id');
  assert.equal(config.detail.method, 'POST');
  assert.equal(config.detail.concurrency, 3);
  assert.equal(config.detail.delayMs, 100);
  assert.deepEqual(config.detail.queryParams, [{ key: 'pageSource', value: 'web' }]);
});

test('详情关闭时不校验详情接口，开启后缺少占位符会报错', () => {
  const disabled = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    detail: { enabled: false, apiUrl: '' }
  });
  assert.equal(disabled.detail.enabled, false);

  assert.throws(
    () => validateConfig({
      pageUrl: 'https://example.test/home',
      apiUrl: '/api/list',
      detail: { enabled: true, apiUrl: '/api/detail' }
    }),
    (error) => error.code === 'VALIDATION_ERROR' && /\{\{id\}\}/.test(error.message)
  );

  assert.throws(
    () => validateConfig({
      pageUrl: 'https://example.test/home',
      apiUrl: '/api/list',
      detail: {
        enabled: true,
        apiUrl: '/api/detail',
        method: 'GET',
        body: '{"id":"{{id}}"}'
      }
    }),
    /\{\{id\}\}/
  );

  const postConfig = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    detail: {
      enabled: true,
      apiUrl: '/api/detail',
      method: 'POST',
      body: '{"id":"{{id}}"}'
    }
  });
  assert.equal(postConfig.detail.method, 'POST');

  assert.throws(
    () => validateConfig({
      pageUrl: 'https://example.test/home',
      apiUrl: '/api/list',
      detail: { enabled: true, apiUrl: '/api/detail/{{id}}', concurrency: 20 }
    }),
    /并发数/
  );
});

test('按路径提取列表并构建详情请求', () => {
  const data = { data: { rows: [{ record: { id: 7 } }] } };
  assert.equal(getByPath(data, 'data.rows.0.record.id'), 7);
  assert.deepEqual(extractListItems(data, 'data.rows'), [{ record: { id: 7 } }]);
  assert.throws(
    () => extractListItems({ data: { rows: 'bad' } }, 'data.rows'),
    (error) => error.code === 'LIST_PARSE_FAILED'
  );

  const config = normalizeConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    detail: {
      enabled: true,
      apiUrl: '/api/detail/{{id}}',
      method: 'POST',
      queryParams: [{ key: 'id', value: '{{id}}' }],
      headers: [{ key: 'X-Record', value: 'record-{{id}}' }],
      body: '{"detailId":"{{id}}"}'
    }
  });
  const request = buildDetailRequestConfig(config.detail, 5000, 'A-9');

  assert.equal(request.apiUrl, '/api/detail/A-9');
  assert.equal(request.timeoutMs, 5000);
  assert.deepEqual(request.queryParams, [{ key: 'id', value: 'A-9' }]);
  assert.deepEqual(request.headers, [{ key: 'X-Record', value: 'record-A-9' }]);
  assert.equal(request.body, '{"detailId":"A-9"}');
});

test('详情采集逐条请求、跳过缺失 ID、单项失败继续并限制并发', async () => {
  const detail = normalizeConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    detail: {
      enabled: true,
      idField: 'id',
      apiUrl: '/api/detail',
      queryParams: { id: '{{id}}' },
      concurrency: 2,
      delayMs: 0
    }
  }).detail;
  const items = [{ id: '1' }, { name: 'no-id' }, { id: '3' }, { id: '4' }, { id: '5' }];
  const seenIds = [];
  let active = 0;
  let maxActive = 0;

  const result = await collectDetails({
    items,
    detail,
    timeoutMs: 5000,
    loginKeywords: ['login'],
    pageUrl: 'https://example.test/home',
    pageSnapshot: { url: 'https://example.test/home', title: '首页' },
    sleep: async () => {},
    fetchDetail: async (request) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      const id = request.queryParams[0].value;
      seenIds.push(id);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;

      if (id === '3') {
        return {
          ok: false,
          status: 500,
          statusText: 'Server Error',
          url: `https://example.test/api/detail?id=${id}`,
          contentType: 'text/plain',
          headers: [],
          text: 'boom'
        };
      }

      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        url: `https://example.test/api/detail?id=${id}`,
        contentType: 'application/json',
        headers: [['content-type', 'application/json']],
        text: JSON.stringify({ id, name: `item-${id}` })
      };
    }
  });

  assert.equal(result.total, 5);
  assert.equal(result.succeeded, 3);
  assert.equal(result.failed, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.items.length, 5);
  assert.deepEqual(seenIds.slice().sort(), ['1', '3', '4', '5']);
  assert.equal(result.items[0].response.data.name, 'item-1');
  assert.equal(result.items[1].error.code, 'MISSING_ID');
  assert.equal(result.items[2].error.code, 'HTTP_ERROR');
  assert.ok(maxActive <= 2);
});

test('详情接口返回登录失效时中止整批采集', async () => {
  const detail = normalizeConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    detail: {
      enabled: true,
      apiUrl: '/api/detail/{{id}}',
      concurrency: 1,
      delayMs: 0
    }
  }).detail;
  let calls = 0;

  await assert.rejects(
    () => collectDetails({
      items: [{ id: '1' }, { id: '2' }, { id: '3' }],
      detail,
      timeoutMs: 5000,
      loginKeywords: ['登录'],
      pageUrl: 'https://example.test/home',
      pageSnapshot: { url: 'https://example.test/home', title: '首页' },
      sleep: async () => {},
      fetchDetail: async () => {
        calls += 1;
        return {
          ok: false,
          status: 401,
          statusText: 'Unauthorized',
          url: 'https://example.test/api/detail/1',
          contentType: 'text/html',
          headers: [],
          text: '请登录'
        };
      }
    }),
    (error) => error.code === 'AUTH_REQUIRED'
  );
  assert.equal(calls, 1);
});

test('请求体支持 JSON、表单和纯文本并自动补 Content-Type', () => {
  const jsonConfig = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    method: 'POST',
    body: '{"pageNo":1}'
  });
  assert.equal(jsonConfig.bodyType, 'json');
  const jsonExpression = buildRequestExpression(jsonConfig);
  assert.match(jsonExpression, /"bodyType":"json"/);
  assert.match(jsonExpression, /application\/json/);

  const formConfig = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    method: 'POST',
    bodyType: 'form',
    body: 'pageNo=1&pageSize=20'
  });
  assert.equal(formConfig.bodyType, 'form');
  const formExpression = buildRequestExpression(formConfig);
  assert.match(formExpression, /application\/x-www-form-urlencoded/);
  assert.match(formExpression, /pageNo=1&pageSize=20/);

  const textConfig = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    method: 'POST',
    bodyType: 'text',
    body: 'raw payload <xml/>'
  });
  assert.equal(textConfig.bodyType, 'text');
  assert.match(buildRequestExpression(textConfig), /text\/plain/);

  const headerFormConfig = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    method: 'POST',
    headers: [{ key: 'Content-Type', value: 'application/x-www-form-urlencoded;charset=UTF-8' }],
    body: 'pageNo=1'
  });
  assert.equal(headerFormConfig.bodyType, 'form');

  assert.equal(
    convertBody('{"pageNo":1,"pageSize":20,"tags":["a","b"]}', 'form'),
    'pageNo=1&pageSize=20&tags=a&tags=b'
  );
  assert.equal(
    convertBody('pageNo=1&pageSize=20', 'json'),
    '{"pageNo":"1","pageSize":"20"}'
  );
  assert.equal(convertBody('a=1&b=two', 'text'), 'a=1&b=two');

  const convertedForm = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    method: 'POST',
    bodyType: 'form',
    body: '{"pageNo":1,"pageSize":20}'
  });
  const convertedFormExpression = buildRequestExpression(convertedForm);
  assert.match(convertedFormExpression, /"body":"pageNo=1&pageSize=20"/);
  assert.match(convertedFormExpression, /application\/x-www-form-urlencoded/);

  assert.throws(
    () => validateConfig({
      pageUrl: 'https://example.test/home',
      apiUrl: '/api/list',
      method: 'POST',
      bodyType: 'json',
      body: 'plain text without pairs'
    }),
    /JSON/
  );

  assert.throws(
    () => validateConfig({
      pageUrl: 'https://example.test/home',
      apiUrl: '/api/list',
      method: 'POST',
      bodyType: 'form',
      body: '{broken'
    }),
    /JSON/
  );
});

test('详情 JSON 请求体允许占位符并安全转义 ID，表单详情体按原样替换', () => {
  const jsonDetailConfig = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    detail: {
      enabled: true,
      apiUrl: '/api/detail',
      method: 'POST',
      bodyType: 'json',
      body: '{"id": {{id}}}'
    }
  });
  assert.equal(jsonDetailConfig.detail.bodyType, 'json');
  const numericRequest = buildDetailRequestConfig(jsonDetailConfig.detail, 5000, '7');
  assert.equal(numericRequest.body, '{"id":7}');
  assert.equal(numericRequest.bodyType, 'json');
  assert.doesNotThrow(() => JSON.parse(numericRequest.body));

  const quotedRequest = buildDetailRequestConfig(
    validateConfig({
      pageUrl: 'https://example.test/home',
      apiUrl: '/api/list',
      detail: {
        enabled: true,
        apiUrl: '/api/detail',
        method: 'POST',
        bodyType: 'json',
        body: '{"id": "{{id}}"}'
      }
    }).detail,
    5000,
    'a"b'
  );
  assert.equal(quotedRequest.body, '{"id":"a\\"b"}');
  assert.doesNotThrow(() => JSON.parse(quotedRequest.body));

  const formDetailConfig = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    detail: {
      enabled: true,
      apiUrl: '/api/detail',
      method: 'POST',
      bodyType: 'form',
      body: 'id={{id}}&source=list'
    }
  });
  const formRequest = buildDetailRequestConfig(formDetailConfig.detail, 5000, '7');
  assert.equal(formRequest.body, 'id=7&source=list');
  assert.match(buildRequestExpression(formRequest), /application\/x-www-form-urlencoded/);

  const jsonToFormConfig = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    detail: {
      enabled: true,
      apiUrl: '/api/detail',
      method: 'POST',
      bodyType: 'form',
      body: '{"id":"{{id}}","source":"list"}'
    }
  });
  const convertedDetailRequest = buildDetailRequestConfig(jsonToFormConfig.detail, 5000, '7');
  assert.equal(convertedDetailRequest.body, 'id=7&source=list');
});

test('标准化并校验自动分页配置', () => {
  const config = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    method: 'POST',
    body: '{"pageNo": 1, "pageSize": 20}',
    pagination: {
      enabled: true,
      totalPath: ' data.total ',
      pageParam: ' pageNo ',
      pageSizeParam: ' pageSize ',
      pageSize: 20,
      startPage: 0
    }
  });

  assert.deepEqual(config.pagination, {
    enabled: true,
    totalPath: 'data.total',
    pageParam: 'pageNo',
    pageSizeParam: 'pageSize',
    pageSize: 20,
    startPage: 0
  });

  assert.throws(
    () => validateConfig({
      pageUrl: 'https://example.test/home',
      apiUrl: '/api/list',
      method: 'POST',
      body: '{"pageNo": 1}',
      pagination: { enabled: true, totalPath: '', pageParam: 'pageNo' }
    }),
    /分页总数路径/
  );

  assert.throws(
    () => validateConfig({
      pageUrl: 'https://example.test/home',
      apiUrl: '/api/list',
      method: 'POST',
      body: '{"pageNo": 1}',
      pagination: { enabled: true, totalPath: 'total', pageParam: 'pageNo', pageSize: 10001 }
    }),
    /每页条数/
  );

  assert.throws(
    () => validateConfig({
      pageUrl: 'https://example.test/home',
      apiUrl: '/api/list',
      method: 'GET',
      pagination: { enabled: true, totalPath: 'total', pageParam: 'page' }
    }),
    /自动分页/
  );

  const headerTarget = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    method: 'GET',
    headers: [{ key: 'X-Page', value: '1' }],
    pagination: { enabled: true, totalPath: 'total', pageParam: 'X-Page' }
  });
  assert.equal(headerTarget.pagination.enabled, true);

  const placeholderBody = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    method: 'POST',
    body: '{"page": {{page}}, "size": {{pageSize}}}',
    pagination: { enabled: true, totalPath: 'total', pageParam: 'page', pageSize: 10 }
  });
  assert.equal(placeholderBody.pagination.enabled, true);
});

test('分页占位符与同名参数自动更新支持 JSON、表单、query 和 Header', () => {
  assert.equal(parsePaginationTotal(25), 25);
  assert.equal(parsePaginationTotal('25'), 25);
  assert.equal(parsePaginationTotal(0), 0);
  assert.equal(parsePaginationTotal('0'), 0);
  for (const value of [undefined, null, '', ' ', -1, '1.5', 1.5, 'abc', true]) {
    assert.equal(parsePaginationTotal(value), null);
  }

  const jsonConfig = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    method: 'POST',
    bodyType: 'json',
    body: '{"page": {{page}}, "size": {{pageSize}}, "label": "p-{{page}}"}',
    pagination: {
      enabled: true,
      totalPath: 'total',
      pageParam: 'page',
      pageSizeParam: 'size',
      pageSize: 25
    }
  });
  const jsonPage = buildPageRequestConfig(jsonConfig, 3);
  assert.deepEqual(JSON.parse(jsonPage.body), { page: 3, size: 25, label: 'p-3' });

  const namedJsonConfig = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    method: 'POST',
    bodyType: 'json',
    body: '{"pageNo": 1, "pageSize": 100, "pageCode": "1"}',
    pagination: {
      enabled: true,
      totalPath: 'total',
      pageParam: 'pageNo',
      pageSizeParam: 'pageSize',
      pageSize: 20
    }
  });
  assert.deepEqual(JSON.parse(buildPageRequestConfig(namedJsonConfig, 2).body), {
    pageNo: 2,
    pageSize: 20,
    pageCode: '1'
  });

  const quotedJsonConfig = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    method: 'POST',
    bodyType: 'json',
    body: '{"pageNo": "{{page}}"}',
    pagination: { enabled: true, totalPath: 'total', pageParam: 'pageNo' }
  });
  assert.deepEqual(JSON.parse(buildPageRequestConfig(quotedJsonConfig, 4).body), { pageNo: '4' });

  const formConfig = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    method: 'POST',
    bodyType: 'form',
    body: '{"pageNo":1,"pageSize":100,"keyword":"a"}',
    pagination: {
      enabled: true,
      totalPath: 'total',
      pageParam: 'pageNo',
      pageSizeParam: 'pageSize',
      pageSize: 20
    }
  });
  const formParams = new URLSearchParams(buildPageRequestConfig(formConfig, 2).body);
  assert.equal(formParams.get('pageNo'), '2');
  assert.equal(formParams.get('pageSize'), '20');
  assert.equal(formParams.get('keyword'), 'a');

  const placeholderConfig = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list?offset={{page}}',
    method: 'GET',
    queryParams: [{ key: 'size', value: '{{pageSize}}' }],
    headers: [{ key: 'X-Page', value: '{{page}}' }],
    pagination: { enabled: true, totalPath: 'total', pageParam: 'page', pageSize: 5 }
  });
  const placeholderRequest = buildPageRequestConfig(placeholderConfig, 2);
  assert.equal(placeholderRequest.apiUrl, '/api/list?offset=2');
  assert.deepEqual(placeholderRequest.queryParams, [{ key: 'size', value: '5' }]);
  assert.deepEqual(placeholderRequest.headers, [{ key: 'X-Page', value: '2' }]);

  const urlParamConfig = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list?pageNo=1&pageSize=100',
    method: 'GET',
    pagination: {
      enabled: true,
      totalPath: 'total',
      pageParam: 'pageNo',
      pageSizeParam: 'pageSize',
      pageSize: 20
    }
  });
  const urlParamRequest = buildPageRequestConfig(urlParamConfig, 2);
  const parsedUrl = new URL(urlParamRequest.apiUrl, urlParamConfig.pageUrl);
  assert.equal(parsedUrl.searchParams.get('pageNo'), '2');
  assert.equal(parsedUrl.searchParams.get('pageSize'), '20');

  const textConfig = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list?cursor={{page}}',
    method: 'POST',
    bodyType: 'text',
    body: 'cursor={{page}}&limit={{pageSize}}',
    pagination: { enabled: true, totalPath: 'total', pageParam: 'page', pageSize: 10 }
  });
  const textRequest = buildPageRequestConfig(textConfig, 3);
  assert.equal(textRequest.apiUrl, '/api/list?cursor=3');
  assert.equal(textRequest.body, 'cursor=3&limit=10');
});

function parseRequestFromExpression(expression) {
  const match = String(expression).match(/const request = (\{.*\});/);
  assert.ok(match, '请求表达式应包含 request JSON');
  return JSON.parse(match[1]);
}

function jsonPageResponse(data, request, overrides = {}) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    url: 'https://example.test/api/list',
    contentType: 'application/json',
    headers: [['content-type', 'application/json']],
    text: JSON.stringify(data),
    request,
    ...overrides
  };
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

test('自动分页按总数请求全部页、合并列表并跨页采集详情', async () => {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const outputDir = await fs.mkdtemp(path.join(tmpRoot, 'pagination-test-'));
  const seenPages = [];
  const seenBodies = [];
  const seenDetailIds = [];

  const restore = installCrawlMocks(async (client, expression) => {
    const request = parseRequestFromExpression(expression);

    if (request.apiUrl === '/api/list') {
      const body = JSON.parse(request.body);
      seenPages.push(body.pageNo);
      seenBodies.push(body);
      const offset = (body.pageNo - 1) * body.pageSize;
      const count = Math.min(body.pageSize, Math.max(0, 25 - offset));
      const rows = Array.from({ length: count }, (_, index) => ({ id: String(offset + index + 1) }));
      return jsonPageResponse(
        { data: { rows, total: 25 } },
        {
          method: 'POST',
          url: 'https://example.test/api/list',
          headers: { 'Content-Type': 'application/json' },
          body: request.body
        }
      );
    }

    if (request.apiUrl === '/api/detail') {
      const body = JSON.parse(request.body);
      seenDetailIds.push(body.id);
      return jsonPageResponse(
        { data: { id: body.id, name: `item-${body.id}` } },
        {
          method: 'POST',
          url: 'https://example.test/api/detail',
          headers: { 'Content-Type': 'application/json' },
          body: request.body
        },
        { url: 'https://example.test/api/detail' }
      );
    }

    throw new Error(`未预期请求：${request.apiUrl}`);
  });

  try {
    const result = await runCrawl({
      pageUrl: 'https://example.test/home',
      apiUrl: '/api/list',
      method: 'POST',
      headers: [{ key: 'Accept', value: 'application/json' }],
      body: '{"pageNo": 1, "pageSize": 100}',
      bodyType: 'json',
      outputDir,
      timeoutMs: 5000,
      waitAfterLoadMs: 0,
      pagination: {
        enabled: true,
        totalPath: 'data.total',
        pageParam: 'pageNo',
        pageSizeParam: 'pageSize',
        pageSize: 10,
        startPage: 1
      },
      detail: {
        enabled: true,
        listPath: 'data.rows',
        idField: 'id',
        apiUrl: '/api/detail',
        method: 'POST',
        body: '{"id": "{{id}}"}',
        bodyType: 'json',
        concurrency: 2,
        delayMs: 0
      }
    });

    assert.deepEqual(seenPages, [1, 2, 3]);
    assert.deepEqual(seenBodies, [
      { pageNo: 1, pageSize: 10 },
      { pageNo: 2, pageSize: 10 },
      { pageNo: 3, pageSize: 10 }
    ]);
    assert.equal(seenDetailIds.length, 25);
    assert.deepEqual(
      seenDetailIds.slice().sort((left, right) => Number(left) - Number(right)),
      Array.from({ length: 25 }, (_, index) => String(index + 1))
    );

    assert.equal(result.pagination.enabled, true);
    assert.equal(result.pagination.total, 25);
    assert.equal(result.pagination.totalPages, 3);
    assert.equal(result.pagination.requestedPages, 3);
    assert.equal(result.pagination.itemCount, 25);
    assert.equal(result.detail.total, 25);
    assert.equal(result.detail.succeeded, 25);
    assert.equal(result.detail.failed, 0);

    const saved = JSON.parse(await fs.readFile(result.outputFile, 'utf8'));
    assert.equal(saved.response.data.data.rows.length, 10);
    assert.equal(saved.pagination.total, 25);
    assert.equal(saved.pagination.totalPages, 3);
    assert.equal(saved.pagination.requestedPages, 3);
    assert.equal(saved.pagination.items.length, 25);
    assert.deepEqual(
      saved.pagination.pages.map((page) => ({ page: page.page, status: page.status, itemCount: page.itemCount })),
      [
        { page: 1, status: 200, itemCount: 10 },
        { page: 2, status: 200, itemCount: 10 },
        { page: 3, status: 200, itemCount: 5 }
      ]
    );
    assert.equal(saved.detail.total, 25);
    assert.equal(saved.detail.items.length, 25);
    assert.deepEqual(
      saved.detail.items.map((item) => item.id),
      Array.from({ length: 25 }, (_, index) => String(index + 1))
    );
  } finally {
    restore();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('自动分页处理缺失或非法总数与后续页失败', async () => {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const outputDir = await fs.mkdtemp(path.join(tmpRoot, 'pagination-error-test-'));
  let evaluate = null;
  const restore = installCrawlMocks((client, expression) => evaluate(client, expression));

  const baseConfig = {
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    method: 'GET',
    queryParams: [{ key: 'page', value: '1' }],
    outputDir,
    timeoutMs: 5000,
    waitAfterLoadMs: 0,
    pagination: {
      enabled: true,
      totalPath: 'data.total',
      pageParam: 'page',
      pageSize: 10,
      startPage: 1
    }
  };

  try {
    evaluate = async () => jsonPageResponse(
      { data: { rows: [] } },
      { method: 'GET', url: 'https://example.test/api/list?page=1', headers: {}, body: '' }
    );
    await assert.rejects(
      () => runCrawl(baseConfig),
      (error) => error.code === 'PAGINATION_TOTAL_NOT_FOUND'
        && error.details.pageNumber === 1
        && error.details.request.url === 'https://example.test/api/list?page=1'
        && error.details.response.status === 200
    );

    evaluate = async () => jsonPageResponse(
      { data: { rows: [], total: 'abc' } },
      { method: 'GET', url: 'https://example.test/api/list?page=1', headers: {}, body: '' }
    );
    await assert.rejects(
      () => runCrawl(baseConfig),
      (error) => error.code === 'PAGINATION_TOTAL_INVALID' && error.details.totalValue === 'abc'
    );

    evaluate = async () => jsonPageResponse(
      { data: { rows: [] } },
      { method: 'GET', url: 'https://example.test/api/list?page=1', headers: {}, body: '' },
      { contentType: 'text/html', text: '<html>not json</html>' }
    );
    await assert.rejects(
      () => runCrawl(baseConfig),
      (error) => error.code === 'PAGINATION_RESPONSE_NOT_JSON' && error.details.pageNumber === 1
    );

    let calls = 0;
    evaluate = async (client, expression) => {
      const request = parseRequestFromExpression(expression);
      const page = request.queryParams.find((item) => item.key === 'page').value;
      calls += 1;
      if (page === '1') {
        return jsonPageResponse(
          { data: { rows: [{ id: '1' }], total: 25 } },
          { method: 'GET', url: `https://example.test/api/list?page=${page}`, headers: {}, body: '' }
        );
      }
      return jsonPageResponse(
        { code: 500, message: 'boom' },
        { method: 'GET', url: `https://example.test/api/list?page=${page}`, headers: {}, body: '' },
        {
          ok: false,
          status: 500,
          statusText: 'Server Error',
          contentType: 'application/json',
          text: '{"code":500}'
        }
      );
    };
    await assert.rejects(
      () => runCrawl(baseConfig),
      (error) => error.code === 'HTTP_ERROR'
        && error.details.pageNumber === 2
        && error.details.response.status === 500
        && error.details.request.url === 'https://example.test/api/list?page=2'
    );
    assert.equal(calls, 2);

    calls = 0;
    evaluate = async (client, expression) => {
      const request = parseRequestFromExpression(expression);
      const page = request.queryParams.find((item) => item.key === 'page').value;
      calls += 1;
      if (page === '1') {
        return jsonPageResponse(
          { data: { rows: [{ id: '1' }], total: 25 } },
          { method: 'GET', url: `https://example.test/api/list?page=${page}`, headers: {}, body: '' }
        );
      }
      return jsonPageResponse(
        { code: 401, message: 'expired' },
        { method: 'GET', url: `https://example.test/api/list?page=${page}`, headers: {}, body: '' },
        { ok: false, status: 401, statusText: 'Unauthorized' }
      );
    };
    await assert.rejects(
      () => runCrawl(baseConfig),
      (error) => error.code === 'AUTH_REQUIRED'
        && error.details.pageNumber === 2
        && error.details.response.status === 401
    );
    assert.equal(calls, 2);
  } finally {
    restore();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('旧 config.json 自动迁移为默认配置并在保存后生成配置库镜像', async () => {
  const paths = await createTempConfigPaths('config-migrate-test-');
  try {
    await fs.writeFile(
      paths.configPath,
      JSON.stringify(sampleConfig({ apiUrl: '/api/legacy', detail: { enabled: true, apiUrl: '/api/detail/{{id}}' } })),
      'utf8'
    );

    const initialState = await getConfigState(paths);
    assert.equal(initialState.activeId, 'default');
    assert.equal(initialState.configName, '默认配置');
    assert.equal(initialState.configs.length, 1);
    assert.equal(initialState.config.apiUrl, '/api/legacy');
    assert.equal(initialState.config.detail.enabled, true);

    await saveConfig(sampleConfig({ apiUrl: '/api/saved' }), paths);
    const savedState = await getConfigState(paths);
    assert.equal(savedState.config.apiUrl, '/api/saved');

    const store = JSON.parse(await fs.readFile(paths.configsPath, 'utf8'));
    const mirror = JSON.parse(await fs.readFile(paths.configPath, 'utf8'));
    assert.equal(store.version, 1);
    assert.equal(store.activeId, 'default');
    assert.equal(store.configs.length, 1);
    assert.equal(store.configs[0].name, '默认配置');
    assert.equal(mirror.apiUrl, '/api/saved');
  } finally {
    await fs.rm(paths.dir, { recursive: true, force: true });
  }
});

test('支持新建、复制、重命名、切换和删除多份采集配置', async () => {
  const paths = await createTempConfigPaths('config-manage-test-');
  try {
    const initial = await getConfigState(paths);
    const createdA = await createConfig({
      name: '列表 A',
      config: sampleConfig({ apiUrl: '/api/a' })
    }, paths);
    assert.equal(createdA.configName, '列表 A');
    assert.equal(createdA.activeId, createdA.configId);
    assert.equal(createdA.configs.length, 2);

    const createdB = await createConfig({
      name: '列表 B',
      config: sampleConfig({ apiUrl: '/api/b', detail: { enabled: true, apiUrl: '/api/b/{{id}}' } })
    }, paths);
    assert.equal(createdB.configs.length, 3);
    assert.equal(createdB.config.detail.enabled, true);

    const activated = await activateConfig(initial.activeId, paths);
    assert.equal(activated.activeId, 'default');
    assert.equal(activated.configName, '默认配置');
    const mirrorAfterActivate = JSON.parse(await fs.readFile(paths.configPath, 'utf8'));
    assert.equal(mirrorAfterActivate.pageUrl, '');

    const renamed = await updateConfig(createdB.configId, { name: '列表 B（改名）' }, paths);
    assert.equal(renamed.configName, '列表 B（改名）');
    const stateAfterRename = await getConfigState(paths);
    assert.equal(stateAfterRename.activeId, 'default');
    assert.equal(stateAfterRename.configs.find((item) => item.id === createdB.configId).name, '列表 B（改名）');

    const updatedConfig = await updateConfig(createdA.configId, {
      config: sampleConfig({ apiUrl: '/api/a-updated' })
    }, paths);
    assert.equal(updatedConfig.config.apiUrl, '/api/a-updated');

    const activatedA = await activateConfig(createdA.configId, paths);
    assert.equal(activatedA.config.apiUrl, '/api/a-updated');
    assert.equal(activatedA.configName, '列表 A');

    const deletedA = await deleteConfig(createdA.configId, paths);
    assert.equal(deletedA.deletedId, createdA.configId);
    assert.equal(deletedA.configs.length, 2);
    assert.equal(deletedA.activeId, 'default');
    assert.equal(deletedA.configName, '默认配置');

    await deleteConfig(createdB.configId, paths);
    const finalState = await getConfigState(paths);
    assert.equal(finalState.configs.length, 1);
    assert.equal(finalState.activeId, 'default');
  } finally {
    await fs.rm(paths.dir, { recursive: true, force: true });
  }
});

test('配置库拒绝重名、空名称、非法配置、不存在配置和删除最后一份', async () => {
  const paths = await createTempConfigPaths('config-error-test-');
  try {
    const initial = await getConfigState(paths);
    const created = await createConfig({
      name: '配置一',
      config: sampleConfig({ apiUrl: '/api/one' })
    }, paths);

    await assert.rejects(
      () => createConfig({ name: '配置一' }, paths),
      (error) => error.code === 'CONFIG_NAME_EXISTS' && error.status === 409
    );
    await assert.rejects(
      () => updateConfig(created.configId, { name: '默认配置' }, paths),
      (error) => error.code === 'CONFIG_NAME_EXISTS' && error.status === 409
    );
    await assert.rejects(
      () => createConfig({ name: '   ' }, paths),
      (error) => error.code === 'VALIDATION_ERROR' && error.status === 400
    );
    await assert.rejects(
      () => createConfig({ name: 'x'.repeat(81) }, paths),
      (error) => error.code === 'VALIDATION_ERROR'
    );
    await assert.rejects(
      () => updateConfig(created.configId, { config: { pageUrl: '', apiUrl: '/api/bad' } }, paths),
      (error) => error.code === 'VALIDATION_ERROR'
    );
    await assert.rejects(
      () => activateConfig('missing-id', paths),
      (error) => error.code === 'CONFIG_NOT_FOUND' && error.status === 404
    );
    await assert.rejects(
      () => deleteConfig('missing-id', paths),
      (error) => error.code === 'CONFIG_NOT_FOUND' && error.status === 404
    );

    const stateAfterErrors = await getConfigState(paths);
    assert.equal(stateAfterErrors.config.apiUrl, '/api/one');
    await deleteConfig(created.configId, paths);
    await assert.rejects(
      () => deleteConfig(initial.activeId, paths),
      (error) => error.code === 'LAST_CONFIG' && error.status === 409
    );
  } finally {
    await fs.rm(paths.dir, { recursive: true, force: true });
  }
});

test('停止信号会在分页过程中中止采集且不写入结果文件', async () => {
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
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const outputDir = await fs.mkdtemp(path.join(tmpRoot, 'stop-signal-test-'));
  const controller = new AbortController();
  let evaluations = 0;

  cdp.getBrowserVersion = async () => ({ browser: 'Test Chrome', protocolVersion: '1.3' });
  cdp.createPage = async () => ({ id: 'target-1' });
  cdp.connectToTarget = async () => ({ close: async () => {} });
  cdp.navigate = async () => {};
  cdp.getPageSnapshot = async () => ({
    url: 'https://example.test/home',
    title: '首页',
    readyState: 'complete'
  });
  cdp.closeTarget = async () => {};
  cdp.listPages = async () => [];
  cdp.evaluate = async () => {
    evaluations += 1;
    controller.abort();
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      url: 'https://example.test/api/list?page=1',
      contentType: 'application/json',
      headers: [['content-type', 'application/json']],
      text: JSON.stringify({ data: { total: 20, rows: [{ id: '1' }] } }),
      request: {
        method: 'GET',
        url: 'https://example.test/api/list?page=1',
        headers: { Accept: 'application/json' },
        body: ''
      }
    };
  };

  try {
    await assert.rejects(
      () => runCrawl({
        pageUrl: 'https://example.test/home',
        apiUrl: '/api/list',
        method: 'GET',
        queryParams: [{ key: 'page', value: '1' }],
        headers: [{ key: 'Accept', value: 'application/json' }],
        outputDir,
        timeoutMs: 5000,
        waitAfterLoadMs: 0,
        pagination: {
          enabled: true,
          totalPath: 'data.total',
          pageParam: 'page',
          pageSize: 10,
          startPage: 1
        }
      }, { signal: controller.signal }),
      (error) => error.code === 'TASK_STOPPED'
    );
    assert.equal(evaluations, 1);
    assert.deepEqual(await fs.readdir(outputDir), []);
  } finally {
    Object.assign(cdp, originals);
    await fs.rm(outputDir, { recursive: true, force: true });
  }
});

test('FTP 上传配置标准化与校验', () => {
  const base = { pageUrl: 'https://example.test/home', apiUrl: '/api/list' };

  const disabled = validateConfig({ ...base, ftp: { enabled: false } });
  assert.deepEqual(disabled.ftp, {
    enabled: false,
    url: '',
    user: '',
    password: '',
    remoteDir: ''
  });

  const enabled = validateConfig({
    ...base,
    ftp: {
      enabled: true,
      url: 'ftp://127.0.0.1:1001',
      user: 'root',
      password: 'secret',
      remoteDir: 'upload/results/'
    }
  });
  assert.deepEqual(enabled.ftp, {
    enabled: true,
    url: 'ftp://127.0.0.1:1001',
    user: 'root',
    password: 'secret',
    remoteDir: '/upload/results'
  });

  assert.throws(
    () => validateConfig({ ...base, ftp: { enabled: true, url: 'http://127.0.0.1', user: 'root' } }),
    /ftp:\/\//
  );
  assert.throws(
    () => validateConfig({ ...base, ftp: { enabled: true, url: 'ftp://127.0.0.1', user: '' } }),
    /FTP 用户名/
  );
  assert.throws(
    () => validateConfig({ ...base, ftp: { enabled: true, url: 'ftp://127.0.0.1', user: 'root', remoteDir: '/a/../b' } }),
    /\.\./
  );
});

test('任务分组标准化与长度校验', () => {
  const base = { pageUrl: 'https://example.test/home', apiUrl: '/api/list' };
  const normalized = validateConfig({ ...base, group: '  公告   列表  ' });
  assert.equal(normalized.group, '公告 列表');
  assert.equal(validateConfig({ ...base }).group, '');
  assert.throws(
    () => validateConfig({ ...base, group: '组'.repeat(41) }),
    /任务分组不能超过 40 个字符/
  );
  assert.throws(
    () => validateConfig({ ...base, group: '公告\u0007' }),
    /非法控制字符/
  );
});

test('接口请求与静态解析按响应字符集解码 GBK 文本', async () => {
  const config = validateConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    method: 'GET'
  });
  const gbk = Buffer.concat([
    Buffer.from('{"name":"', 'ascii'),
    Buffer.from([0xb1, 0xea, 0xcc, 0xe2]),
    Buffer.from('"}', 'ascii')
  ]);
  const response = await vm.runInNewContext(buildRequestExpression(config), {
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
      url: 'https://example.test/api/list',
      headers: {
        get: (name) => (String(name).toLowerCase() === 'content-type' ? 'application/json; charset=gbk' : ''),
        entries: () => [['content-type', 'application/json; charset=gbk']]
      },
      arrayBuffer: async () => gbk
    })
  });
  assert.equal(JSON.parse(response.text).name, '标题');
});

test('详情请求失败后按重试次数重试并成功', async () => {
  let calls = 0;
  const result = await collectDetails({
    items: [{ id: '1' }],
    detail: {
      idField: 'id',
      apiUrl: '/api/detail/{{id}}',
      method: 'GET',
      queryParams: [],
      headers: [],
      body: '',
      bodyType: 'json',
      concurrency: 1,
      delayMs: 0
    },
    timeoutMs: 5000,
    loginKeywords: ['login'],
    pageUrl: 'https://example.test/home',
    pageSnapshot: {},
    log: () => {},
    retryCount: 1,
    retryDelayMs: 0,
    fetchDetail: async () => {
      calls += 1;
      const request = { method: 'GET', url: 'https://example.test/api/detail/1', headers: {}, body: '' };
      if (calls === 1) {
        return {
          ok: false,
          status: 502,
          statusText: 'Bad Gateway',
          url: request.url,
          contentType: 'text/plain',
          headers: [],
          text: 'bad gateway',
          request
        };
      }
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        url: request.url,
        contentType: 'application/json',
        headers: [],
        text: '{"id":"1","name":"ok"}',
        request
      };
    }
  });
  assert.equal(calls, 2);
  assert.equal(result.succeeded, 1);
  assert.equal(result.failed, 0);
});

test('重试配置默认值与范围标准化', () => {
  const base = { pageUrl: 'https://example.test/home', apiUrl: '/api/list' };
  const defaults = validateConfig(base);
  assert.equal(defaults.retryCount, 2);
  assert.equal(defaults.retryDelayMs, 800);
  const clamped = validateConfig({ ...base, retryCount: 99, retryDelayMs: -5 });
  assert.equal(clamped.retryCount, 5);
  assert.equal(clamped.retryDelayMs, 0);
});
