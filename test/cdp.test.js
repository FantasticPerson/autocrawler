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
