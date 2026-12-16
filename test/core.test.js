'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { normalizeConfig, validateConfig } = require('../lib/config');
const {
  buildRequestExpression,
  isAuthResponse,
  isAuthSnapshot
} = require('../lib/crawler');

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
