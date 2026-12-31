'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { closeBrowser } = require('../lib/cdp');

test('关闭浏览器时连接 browser target 并调用 Browser.close', async () => {
  const calls = [];
  await closeBrowser({
    port: 9333,
    getVersion: async ({ port }) => {
      calls.push(['version', port]);
      return { webSocketDebuggerUrl: 'ws://127.0.0.1:9333/devtools/browser/test' };
    },
    connect: async ({ port, target }) => {
      calls.push(['connect', port, target]);
      return {
        Browser: {
          close: async () => {
            calls.push(['browser-close']);
          }
        },
        close: async () => {
          calls.push(['disconnect']);
        }
      };
    }
  });

  assert.deepEqual(calls, [
    ['version', 9333],
    ['connect', 9333, 'ws://127.0.0.1:9333/devtools/browser/test'],
    ['browser-close'],
    ['disconnect']
  ]);
});

test('缺少浏览器调试地址时不建立连接', async () => {
  let connected = false;
  await assert.rejects(
    () => closeBrowser({
      getVersion: async () => ({ webSocketDebuggerUrl: '' }),
      connect: async () => {
        connected = true;
        return {};
      }
    }),
    /WebSocket/
  );
  assert.equal(connected, false);
});

test('关闭浏览器失败时仍断开客户端连接', async () => {
  let disconnected = false;
  await assert.rejects(
    () => closeBrowser({
      getVersion: async () => ({
        webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/test'
      }),
      connect: async () => ({
        Browser: {
          close: async () => {
            throw new Error('Browser.close failed');
          }
        },
        close: async () => {
          disconnected = true;
        }
      })
    }),
    /Browser.close failed/
  );
  assert.equal(disconnected, true);
});

test('断开客户端连接报错时仍返回关闭成功', async () => {
  await closeBrowser({
    getVersion: async () => ({
      webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/test'
    }),
    connect: async () => ({
      Browser: {
        close: async () => {}
      },
      close: async () => {
        throw new Error('already closed');
      }
    })
  });
});

test('停止信号会中止 cdp.evaluate 与页面稳定等待', async () => {
  const { evaluate, waitForStablePage } = require('../lib/cdp');
  const controller = new AbortController();
  const client = {
    Runtime: {
      enable: async () => {},
      evaluate: () => new Promise(() => {})
    }
  };
  const pending = evaluate(client, '1 + 1', { signal: controller.signal });
  controller.abort();
  await assert.rejects(
    () => pending,
    (error) => error.code === 'TASK_STOPPED'
  );

  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    () => waitForStablePage({}, {
      signal: aborted.signal,
      evaluate: async () => {
        throw new Error('不应继续探测');
      }
    }),
    (error) => error.code === 'TASK_STOPPED'
  );
});

test('跨域 iframe 选择器探针与稳定等待可用', async () => {
  const cdp = require('../lib/cdp');
  const client = {
    Target: {
      async getTargets() {
        return { targetInfos: [] };
      }
    },
    Page: {
      async getFrameTree() {
        return {
          frameTree: {
            frame: { id: 'main', url: 'http://page.test/list' },
            childFrames: [{ frame: { id: 'f1', url: 'http://other.test/frame' } }]
          }
        };
      },
      async createIsolatedWorld() {
        return { executionContextId: 3 };
      }
    },
    Runtime: {
      async evaluate(params) {
        assert.match(params.expression, /querySelector/);
        return {
          result: {
            value: { url: 'http://other.test/frame', signature: '12:34', selectorFound: true }
          }
        };
      }
    }
  };

  const probe = await cdp.probeExternalFrames(client, '.inner-ready');
  assert.equal(probe.signature, '12:34');
  assert.equal(probe.selectorFound, true);
  assert.equal(probe.frameCount, 1);

  const stable = await cdp.waitForStablePage({}, {
    selector: '.inner-ready',
    stableMs: 0,
    timeoutMs: 500,
    pollMs: 1,
    sleep: async () => {},
    evaluate: async () => ({
      readyState: 'complete',
      signature: '10:1',
      selectorFound: false,
      selectorInvalid: false
    }),
    externalProbe: async () => ({ signature: '12:34', selectorFound: true })
  });
  assert.equal(stable.settled, true);
  assert.equal(stable.selectorFound, true);
});

test('页面 load 事件超时但 DOM 已就绪时继续执行', async () => {
  const { navigate } = require('../lib/cdp');
  const client = {
    Page: {
      async enable() {},
      async navigate() {
        return {};
      },
      loadEventFired() {
        return new Promise(() => {});
      },
      async stopLoading() {}
    },
    Runtime: {
      async enable() {},
      async evaluate() {
        return { result: { value: 'interactive' } };
      }
    }
  };
  await navigate(client, 'http://page.test/slow', { timeoutMs: 40 });
});

test('CDP Network 下载跨域附件、识别登录页与超限', async () => {
  const { downloadUrlViaNetwork } = require('../lib/cdp');

  function createClient({ status = 200, headers = {}, body = Buffer.from('FILE'), errorText = '' }) {
    const listeners = new Map();
    const emit = (event, params) => {
      for (const handler of listeners.get(event) || []) {
        handler(params);
      }
    };
    return {
      on(event, handler) {
        if (!listeners.has(event)) {
          listeners.set(event, new Set());
        }
        listeners.get(event).add(handler);
        return () => listeners.get(event).delete(handler);
      },
      Network: {
        async enable() {},
        async getResponseBody() {
          return { body: body.toString('base64'), base64Encoded: true };
        }
      },
      Runtime: {
        evaluate() {
          setImmediate(() => {
            emit('Network.requestWillBeSent', { requestId: 'r1', request: { url: 'http://other.test/file' } });
            if (errorText) {
              emit('Network.loadingFailed', { requestId: 'r1', errorText });
              return;
            }
            emit('Network.responseReceived', {
              requestId: 'r1',
              response: { status, headers, mimeType: headers['content-type'] || '' }
            });
            emit('Network.loadingFinished', { requestId: 'r1' });
          });
          return Promise.resolve({});
        }
      }
    };
  }

  const ok = await downloadUrlViaNetwork(createClient({
    headers: { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="report.bin"' }
  }), 'http://other.test/file', { referrer: 'http://page.test/detail', loginKeywords: ['登录'] });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.buffer, Buffer.from('FILE'));
  assert.equal(ok.contentDisposition, 'attachment; filename="report.bin"');

  const loginBody = Buffer.concat([
    Buffer.from('<html><head><title>', 'ascii'),
    Buffer.from([0xb5, 0xc7, 0xc2, 0xbc]),
    Buffer.from('</title></head></html>', 'ascii')
  ]);
  const login = await downloadUrlViaNetwork(createClient({
    headers: { 'content-type': 'text/html; charset=gbk' },
    body: loginBody
  }), 'http://other.test/file', { loginKeywords: ['登录'] });
  assert.equal(login.ok, false);
  assert.equal(login.authRequired, true);

  const tooLarge = await downloadUrlViaNetwork(createClient({
    headers: { 'content-type': 'application/octet-stream', 'content-length': '9999' }
  }), 'http://other.test/file', { maxBytes: 100 });
  assert.equal(tooLarge.ok, false);
  assert.equal(tooLarge.tooLarge, true);

  const failed = await downloadUrlViaNetwork(createClient({ errorText: 'net::ERR_FAILED' }), 'http://other.test/file');
  assert.equal(failed.ok, false);
  assert.match(failed.error, /ERR_FAILED/);
});
