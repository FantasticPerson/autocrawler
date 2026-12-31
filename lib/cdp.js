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
    const selector = ${JSON.stringify(String(selector || ''))};
    let selectorFound = !selector;
    let selectorInvalid = false;
    const signatureParts = [];
    const collect = (doc, depth) => {
      if (!doc || depth > 4) {
        return;
      }
      let html = '';
      try {
        html = doc.documentElement ? doc.documentElement.outerHTML : '';
      } catch (error) {
        html = '';
      }
      let hash = 0;
      for (let index = 0; index < html.length; index += 1) {
        hash = ((hash << 5) - hash + html.charCodeAt(index)) | 0;
      }
      let readyState = '';
      try {
        readyState = doc.readyState || '';
      } catch (error) {
        readyState = '';
      }
      signatureParts.push(readyState + '|' + html.length + ':' + hash);
      if (selector && !selectorFound && !selectorInvalid) {
        try {
          selectorFound = Boolean(doc.querySelector(selector));
        } catch (error) {
          selectorFound = false;
          selectorInvalid = true;
        }
      }
      let frames = [];
      try {
        frames = Array.from(doc.querySelectorAll('iframe') || []);
      } catch (error) {
        frames = [];
      }
      for (const frame of frames) {
        let child = null;
        try {
          child = frame.contentDocument || null;
        } catch (error) {
          child = null;
        }
        if (child && child.documentElement) {
          collect(child, depth + 1);
        }
      }
    };
    collect(document, 0);
    return {
      readyState: document.readyState,
      signature: signatureParts.join('~'),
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

const FRAME_CONTENT_EXPRESSION = `(() => {
  try {
    return {
      url: location.href,
      html: document.documentElement ? document.documentElement.outerHTML : ''
    };
  } catch (error) {
    return {
      url: location.href,
      html: '',
      error: error && error.message ? error.message : String(error)
    };
  }
})()`;

function normalizeFrameUrlForCompare(value) {
  try {
    const url = new URL(String(value || ''));
    url.hash = '';
    return url.toString();
  } catch (error) {
    return String(value || '');
  }
}

async function evaluateInAttachedSession(client, sessionId, expression) {
  const response = await client.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true
  }, sessionId);
  if (!response) {
    throw new Error('iframe 没有返回内容');
  }
  if (response.exceptionDetails) {
    const description = response.exceptionDetails.exception && response.exceptionDetails.exception.description;
    throw new Error(description || response.exceptionDetails.text || 'iframe 脚本执行失败');
  }
  return response.result ? response.result.value : null;
}

async function getExternalFrameContents(client, options = {}) {
  const maxFrames = options.maxFrames || 20;
  const results = [];
  const seenUrls = new Set();
  if (!client || !client.Target || !client.Page) {
    return results;
  }

  try {
    const targets = await client.Target.getTargets();
    for (const info of (targets && targets.targetInfos) || []) {
      if (results.length >= maxFrames) {
        break;
      }
      if (!info || info.type !== 'iframe' || !info.url || /^about:blank/i.test(info.url)) {
        continue;
      }
      const normalized = normalizeFrameUrlForCompare(info.url);
      if (seenUrls.has(normalized)) {
        continue;
      }
      seenUrls.add(normalized);
      let sessionId = null;
      try {
        const attached = await client.Target.attachToTarget({ targetId: info.targetId, flatten: true });
        sessionId = attached && attached.sessionId;
        if (!sessionId) {
          throw new Error('无法附加 iframe 目标');
        }
        const value = await evaluateInAttachedSession(client, sessionId, FRAME_CONTENT_EXPRESSION);
        if (value && value.html) {
          results.push({ url: value.url || info.url, html: value.html, source: 'target' });
        } else if (value && value.error) {
          results.push({ url: info.url, html: '', error: value.error, source: 'target' });
        }
      } catch (error) {
        results.push({
          url: info.url,
          html: '',
          error: error && error.message ? error.message : String(error),
          source: 'target'
        });
      } finally {
        if (sessionId) {
          try {
            await client.Target.detachFromTarget({ sessionId });
          } catch {
            // 目标可能已随页面关闭，忽略解绑失败。
          }
        }
      }
    }
  } catch {
    // Target 域不可用时继续尝试同进程 frame。
  }

  try {
    const frameTreeResult = await client.Page.getFrameTree();
    const childFrames = [];
    const walk = (node) => {
      if (!node) {
        return;
      }
      for (const child of node.childFrames || []) {
        if (child && child.frame) {
          childFrames.push(child.frame);
        }
        walk(child);
      }
    };
    walk(frameTreeResult && frameTreeResult.frameTree);
    let mainOrigin = '';
    try {
      const mainUrl = frameTreeResult && frameTreeResult.frameTree && frameTreeResult.frameTree.frame
        ? frameTreeResult.frameTree.frame.url
        : '';
      mainOrigin = mainUrl ? new URL(mainUrl).origin : '';
    } catch (error) {
      mainOrigin = '';
    }
    for (const frame of childFrames) {
      if (results.length >= maxFrames) {
        break;
      }
      if (!frame || !frame.id || !frame.url || /^about:blank/i.test(frame.url)) {
        continue;
      }
      if (mainOrigin) {
        try {
          if (new URL(frame.url).origin === mainOrigin) {
            continue;
          }
        } catch (error) {
          // 地址无法解析时继续按帧上下文尝试读取。
        }
      }
      const normalized = normalizeFrameUrlForCompare(frame.url);
      if (seenUrls.has(normalized)) {
        continue;
      }
      seenUrls.add(normalized);
      try {
        const world = await client.Page.createIsolatedWorld({
          frameId: frame.id,
          worldName: 'autoplay-frame-capture'
        });
        const contextId = world && world.executionContextId;
        if (contextId == null) {
          throw new Error('无法创建 iframe 执行上下文');
        }
        const response = await client.Runtime.evaluate({
          expression: FRAME_CONTENT_EXPRESSION,
          contextId,
          returnByValue: true,
          awaitPromise: true
        });
        if (!response) {
          throw new Error('iframe 没有返回内容');
        }
        if (response.exceptionDetails) {
          throw new Error(response.exceptionDetails.text || 'iframe 脚本执行失败');
        }
        const value = response.result ? response.result.value : null;
        if (value && value.html) {
          results.push({ url: value.url || frame.url, html: value.html, source: 'frame' });
        }
      } catch (error) {
        results.push({
          url: frame.url,
          html: '',
          error: error && error.message ? error.message : String(error),
          source: 'frame'
        });
      }
    }
  } catch {
    // FrameTree 不可用时返回已采集结果。
  }

  return results;
}

module.exports = {
  closeBrowser,
  closeTarget,
  connectToTarget,
  createPage,
  DEFAULT_CDP_PORT,
  evaluate,
  getExternalFrameContents,
  getBrowserVersion,
  getPageSnapshot,
  listPages,
  navigate,
  sleep,
  waitForStablePage,
  withTimeout
};
