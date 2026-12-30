'use strict';

const CDP = require('chrome-remote-interface');

const DEFAULT_CDP_PORT = Number(process.env.CDP_PORT || 9222);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, timeoutMs, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });

  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function getBrowserVersion({ port = DEFAULT_CDP_PORT } = {}) {
  const info = await withTimeout(
    CDP.Version({ port }),
    5000,
    '连接 CDP 超时，请确认公安浏览器已使用 9222 端口启动'
  );

  return {
    browser: info.Browser || '未知',
    protocolVersion: info['Protocol-Version'] || '未知',
    userAgent: info['User-Agent'] || '',
    webSocketDebuggerUrl: info.webSocketDebuggerUrl || ''
  };
}

async function listPages({ port = DEFAULT_CDP_PORT } = {}) {
  const targets = await withTimeout(
    CDP.List({ port }),
    5000,
    '读取浏览器标签页超时'
  );
  return targets.filter((target) => target.type === 'page');
}

async function createPage({ port = DEFAULT_CDP_PORT, url = 'about:blank' } = {}) {
  return withTimeout(
    CDP.New({ port, url }),
    5000,
    '创建采集标签页超时'
  );
}

async function connectToTarget({ port = DEFAULT_CDP_PORT, target }) {
  return withTimeout(
    CDP({ port, target }),
    8000,
    '附着采集标签页超时'
  );
}

async function closeTarget({ port = DEFAULT_CDP_PORT, target }) {
  if (!target || !target.id) {
    return;
  }

  try {
    await withTimeout(CDP.Close({ port, id: target.id }), 3000, '关闭采集标签页超时');
  } catch {
    // 标签页可能已经被用户手动关闭，不影响本次结果。
  }
}

async function closeBrowser({
  port = DEFAULT_CDP_PORT,
  getVersion = getBrowserVersion,
  connect = CDP
} = {}) {
  const version = await getVersion({ port });
  if (!version.webSocketDebuggerUrl) {
    throw new Error('浏览器没有返回 CDP WebSocket 地址');
  }

  let client;
  try {
    client = await withTimeout(
      connect({ port, target: version.webSocketDebuggerUrl }),
      8000,
      '连接浏览器控制端超时'
    );
    await withTimeout(client.Browser.close(), 5000, '关闭浏览器超时');
  } finally {
    if (client) {
      try {
        await client.close();
      } catch {
        // 浏览器已退出时连接会随之断开。
      }
    }
  }
}

async function navigate(client, url, { timeoutMs = 30000, waitAfterLoadMs = 0 } = {}) {
  const { Page } = client;
  await Page.enable();

  const loaded = withTimeout(
    Page.loadEventFired(),
    timeoutMs,
    `页面加载超时：${url}`
  );

  try {
    const navigation = await withTimeout(Page.navigate({ url }), timeoutMs, `导航超时：${url}`);
    if (navigation && navigation.errorText) {
      throw new Error(`页面导航失败：${navigation.errorText}`);
    }
    await loaded;
  } catch (error) {
    loaded.catch(() => {});
    throw error;
  }

  if (waitAfterLoadMs > 0) {
    await sleep(waitAfterLoadMs);
  }
}

async function evaluate(client, expression) {
  const { Runtime } = client;
  await Runtime.enable();

  const response = await Runtime.evaluate({
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true
  });

  if (response.exceptionDetails) {
    const description = response.exceptionDetails.exception
      && response.exceptionDetails.exception.description;
    throw new Error(description || response.exceptionDetails.text || '页面脚本执行失败');
  }

  return response.result ? response.result.value : undefined;
}

async function getPageSnapshot(client) {
  return evaluate(client, `({
    url: location.href,
    title: document.title,
    readyState: document.readyState,
    bodyText: (document.body && document.body.innerText || '').slice(0, 2000)
  })`);
}

function buildDomProbeExpression(selector) {
  return `(function () {
    const html = document.documentElement ? document.documentElement.outerHTML : '';
    let hash = 0;
    for (let index = 0; index < html.length; index += 1) {
      hash = ((hash << 5) - hash + html.charCodeAt(index)) | 0;
    }
    const selector = ${JSON.stringify(String(selector || ''))};
    let selectorFound = true;
    let selectorInvalid = false;
    if (selector) {
      try {
        selectorFound = Boolean(document.querySelector(selector));
      } catch (error) {
        selectorFound = false;
        selectorInvalid = true;
      }
    }
    return {
      readyState: document.readyState,
      signature: html.length + ':' + hash,
      selectorFound,
      selectorInvalid
    };
  })()`;
}

async function waitForStablePage(client, {
  selector = '',
  stableMs = 800,
  timeoutMs = 15000,
  pollMs = 200,
  sleep: sleepFn = sleep,
  evaluate: evaluateFn = evaluate
} = {}) {
  const startedAt = Date.now();
  const deadline = startedAt + Math.max(1, timeoutMs);
  let lastSignature = null;
  let stableSince = 0;
  let samples = 0;
  let lastSelectorFound = true;

  while (true) {
    const probe = await evaluateFn(client, buildDomProbeExpression(selector));
    samples += 1;
    if (probe && probe.selectorInvalid) {
      throw new Error(`页面等待选择器不合法：${selector}`);
    }
    const now = Date.now();
    const selectorFound = Boolean(probe) && probe.selectorFound !== false;
    const ready = Boolean(probe) && probe.readyState !== 'loading' && selectorFound;
    lastSelectorFound = selectorFound;
    if (ready && probe.signature === lastSignature) {
      if (now - stableSince >= stableMs) {
        return {
          settled: true,
          timedOut: false,
          selectorFound: true,
          samples,
          durationMs: now - startedAt
        };
      }
    } else if (ready) {
      lastSignature = probe.signature;
      stableSince = now;
    }
    if (now >= deadline) {
      return {
        settled: false,
        timedOut: true,
        selectorFound: lastSelectorFound,
        samples,
        durationMs: now - startedAt
      };
    }
    await sleepFn(Math.min(pollMs, Math.max(0, deadline - now)));
  }
}

module.exports = {
  closeBrowser,
  closeTarget,
  connectToTarget,
  createPage,
  DEFAULT_CDP_PORT,
  evaluate,
  getBrowserVersion,
  getPageSnapshot,
  listPages,
  navigate,
  sleep,
  waitForStablePage,
  withTimeout
};
