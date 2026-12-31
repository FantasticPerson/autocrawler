'use strict';

const CDP = require('chrome-remote-interface');
const { decodeResponseBuffer } = require('./html');

const DEFAULT_CDP_PORT = Number(process.env.CDP_PORT || 9222);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createTaskStoppedError() {
  const error = new Error('任务已停止');
  error.code = 'TASK_STOPPED';
  return error;
}

function withAbort(promise, signal, onAbort) {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    Promise.resolve(promise).catch(() => {});
    if (typeof onAbort === 'function') {
      try {
        onAbort();
      } catch {
        // 停止清理失败不影响中止结果。
      }
    }
    return Promise.reject(createTaskStoppedError());
  }
  let listener = null;
  const abortPromise = new Promise((resolve, reject) => {
    listener = () => {
      if (typeof onAbort === 'function') {
        try {
          onAbort();
        } catch {
          // 停止清理失败不影响中止结果。
        }
      }
      reject(createTaskStoppedError());
    };
    signal.addEventListener('abort', listener, { once: true });
  });
  return Promise.race([promise, abortPromise]).finally(() => {
    if (listener && typeof signal.removeEventListener === 'function') {
      signal.removeEventListener('abort', listener);
    }
  });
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

async function navigate(client, url, { timeoutMs = 30000, waitAfterLoadMs = 0, signal } = {}) {
  if (signal && signal.aborted) {
    throw createTaskStoppedError();
  }
  const { Page } = client;
  await Page.enable();

  const loaded = withTimeout(
    Page.loadEventFired(),
    timeoutMs,
    `页面加载超时：${url}`
  );

  const stopLoading = () => {
    try {
      Page.stopLoading().catch(() => {});
    } catch {
      // 页面可能已经关闭，忽略停止加载失败。
    }
  };
  try {
    const navigation = await withAbort(
      withTimeout(Page.navigate({ url }), timeoutMs, `导航超时：${url}`),
      signal,
      stopLoading
    );
    if (navigation && navigation.errorText) {
      throw new Error(`页面导航失败：${navigation.errorText}`);
    }
    try {
      await withAbort(loaded, signal, stopLoading);
    } catch (loadError) {
      if (loadError && loadError.code === 'TASK_STOPPED') {
        throw loadError;
      }
      let readyState = '';
      try {
        const state = await evaluate(client, 'document.readyState', { signal });
        readyState = String(state || '');
      } catch (stateError) {
        if (stateError && stateError.code === 'TASK_STOPPED') {
          throw stateError;
        }
        readyState = '';
      }
      if (!readyState || readyState === 'loading') {
        throw loadError;
      }
      stopLoading();
    }
  } catch (error) {
    loaded.catch(() => {});
    throw error;
  }

  if (waitAfterLoadMs > 0) {
    await withAbort(sleep(waitAfterLoadMs), signal);
  }
}

async function evaluate(client, expression, options = {}) {
  const signal = options && options.signal;
  if (signal && signal.aborted) {
    throw createTaskStoppedError();
  }
  const { Runtime } = client;
  await Runtime.enable();

  const evaluation = Runtime.evaluate({
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true
  });
  const response = signal ? await withAbort(evaluation, signal) : await evaluation;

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
  signal,
  externalProbe,
  sleep: sleepFn = sleep,
  evaluate: evaluateFn = evaluate
} = {}) {
  const startedAt = Date.now();
  const deadline = startedAt + Math.max(1, timeoutMs);
  let lastSignature = null;
  let stableSince = 0;
  let samples = 0;
  let lastSelectorFound = true;
  let externalState = { signature: '', selectorFound: false };
  let lastExternalProbeAt = 0;
  const externalInterval = Math.max(pollMs * 2, 500);
  const probeExternal = async () => {
    if (typeof externalProbe !== 'function') {
      return externalState;
    }
    const now = Date.now();
    if (lastExternalProbeAt && now - lastExternalProbeAt < externalInterval) {
      return externalState;
    }
    lastExternalProbeAt = now;
    try {
      const value = await externalProbe();
      if (value) {
        externalState = {
          signature: String(value.signature || ''),
          selectorFound: value.selectorFound !== false
        };
      }
    } catch {
      // 跨域探测失败时保留上一次结果，不阻断主页面等待。
    }
    return externalState;
  };

  while (true) {
    if (signal && signal.aborted) {
      throw createTaskStoppedError();
    }
    const probe = await evaluateFn(client, buildDomProbeExpression(selector));
    samples += 1;
    if (probe && probe.selectorInvalid) {
      throw new Error(`页面等待选择器不合法：${selector}`);
    }
    const now = Date.now();
    const external = await probeExternal();
    const combinedSignature = `${probe ? probe.signature : ''}|ext:${external.signature}`;
    const topSelectorFound = Boolean(probe) && probe.selectorFound !== false;
    const externalSelectorFound = typeof externalProbe === 'function' && external.selectorFound !== false;
    const selectorFound = topSelectorFound || externalSelectorFound;
    const ready = Boolean(probe) && probe.readyState !== 'loading' && selectorFound;
    lastSelectorFound = selectorFound;
    if (ready && combinedSignature === lastSignature) {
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
      lastSignature = combinedSignature;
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

function buildFrameContentExpression() {
  return `(() => {
    try {
      const rewrite = (container, baseUrl) => {
        if (!container || !baseUrl || typeof container.querySelectorAll !== 'function') {
          return;
        }
        const fields = [
          ['a[href]', 'href'],
          ['area[href]', 'href'],
          ['img[src]', 'src'],
          ['source[src]', 'src'],
          ['form[action]', 'action']
        ];
        for (const [selector, name] of fields) {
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
            const raw = node.getAttribute(name);
            if (!raw) {
              continue;
            }
            try {
              const resolved = new URL(raw, baseUrl);
              if (['http:', 'https:'].includes(resolved.protocol)) {
                node.setAttribute(name, resolved.toString());
              }
            } catch (error) {
              // 保留原始地址。
            }
          }
        }
      };
      const inlineDoc = (liveDoc, cloneEl, depth) => {
        if (depth > 4) {
          return;
        }
        let liveFrames = [];
        let cloneFrames = [];
        try {
          liveFrames = Array.from(liveDoc.querySelectorAll('iframe') || []);
          cloneFrames = Array.from(cloneEl.querySelectorAll('iframe') || []);
        } catch (error) {
          return;
        }
        const total = Math.min(liveFrames.length, cloneFrames.length);
        for (let index = 0; index < total; index += 1) {
          const live = liveFrames[index];
          const clone = cloneFrames[index];
          let childDoc = null;
          try {
            childDoc = live.contentDocument || null;
          } catch (error) {
            childDoc = null;
          }
          if (!childDoc || !childDoc.documentElement) {
            continue;
          }
          const childClone = childDoc.documentElement.cloneNode(true);
          inlineDoc(childDoc, childClone, depth + 1);
          let childBody = childClone;
          try {
            childBody = childClone.querySelector('body') || childClone;
          } catch (error) {
            childBody = childClone;
          }
          const wrapper = document.createElement('div');
          wrapper.setAttribute('data-iframe-src', childDoc.URL || live.getAttribute('src') || '');
          wrapper.setAttribute('data-iframe-inlined', 'true');
          wrapper.innerHTML = childBody.innerHTML || '';
          rewrite(wrapper, childDoc.URL || location.href);
          clone.replaceWith(wrapper);
        }
      };
      const root = document.documentElement;
      if (!root) {
        return { url: location.href, html: '' };
      }
      const clone = root.cloneNode(true);
      inlineDoc(document, clone, 0);
      return { url: location.href, html: clone.outerHTML };
    } catch (error) {
      return {
        url: location.href,
        html: '',
        error: error && error.message ? error.message : String(error)
      };
    }
  })()`;
}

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

function buildFrameProbeExpression(selector) {
  return `(() => {
    try {
      const selector = ${JSON.stringify(String(selector || ''))};
      const parts = [];
      let selectorFound = !selector;
      let selectorInvalid = false;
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
        parts.push(html.length + ':' + hash);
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
        url: location.href,
        signature: parts.join('~'),
        selectorFound,
        selectorInvalid
      };
    } catch (error) {
      return {
        url: location.href,
        signature: '',
        selectorFound: true,
        selectorInvalid: false,
        error: error && error.message ? error.message : String(error)
      };
    }
  })()`;
}

async function getExternalFrameContents(client, options = {}) {
  const maxFrames = options.maxFrames || 20;
  const results = [];
  const seenUrls = new Set();
  const probeMode = options.mode === 'probe';
  const frameExpression = probeMode ? buildFrameProbeExpression(options.selector) : buildFrameContentExpression();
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
        const value = await evaluateInAttachedSession(client, sessionId, frameExpression);
        if (probeMode) {
          results.push({
            url: value && value.url ? value.url : info.url,
            signature: value && value.signature ? value.signature : '',
            selectorFound: !value || value.selectorFound !== false,
            source: 'target'
          });
        } else if (value && value.html) {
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
          expression: frameExpression,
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
        if (probeMode) {
          results.push({
            url: value && value.url ? value.url : frame.url,
            signature: value && value.signature ? value.signature : '',
            selectorFound: !value || value.selectorFound !== false,
            source: 'frame'
          });
        } else if (value && value.html) {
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

async function probeExternalFrames(client, selector, options = {}) {
  const frames = await getExternalFrameContents(client, { ...options, mode: 'probe', selector });
  const meaningful = frames.filter((frame) => frame && !frame.error);
  if (!meaningful.length) {
    return { signature: '', selectorFound: false, frameCount: 0 };
  }
  return {
    signature: meaningful.map((frame) => frame.signature).join('~'),
    selectorFound: meaningful.some((frame) => frame.selectorFound !== false),
    frameCount: meaningful.length
  };
}

let networkDownloadQueue = Promise.resolve();

function enqueueNetworkDownload(task) {
  const next = networkDownloadQueue.then(task, task);
  networkDownloadQueue = next.catch(() => {});
  return next;
}

function matchesLoginText(text, keywords) {
  const haystack = String(text || '').toLowerCase();
  return (Array.isArray(keywords) ? keywords : []).some((keyword) => {
    const needle = String(keyword || '').trim().toLowerCase();
    return Boolean(needle) && haystack.includes(needle);
  });
}

function getHeaderCaseInsensitive(headers, name) {
  if (!headers || typeof headers !== 'object') {
    return '';
  }
  const target = String(name || '').toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === target) {
      return String(headers[key] == null ? '' : headers[key]);
    }
  }
  return '';
}

async function downloadUrlViaNetwork(client, url, options = {}) {
  const maxBytes = options.maxBytes || 50 * 1024 * 1024;
  const timeoutMs = options.timeoutMs || 30000;
  const signal = options.signal || null;
  const referrer = options.referrer || '';
  const loginKeywords = options.loginKeywords || [];
  if (signal && signal.aborted) {
    throw createTaskStoppedError();
  }
  return enqueueNetworkDownload(async () => {
    if (signal && signal.aborted) {
      throw createTaskStoppedError();
    }
    let matchedId = null;
    let responseInfo = null;
    let failureText = '';
    let resolveDone = () => {};
    const done = new Promise((resolve) => {
      resolveDone = resolve;
    });
    const unsubscribers = [];
    const listen = (event, handler) => {
      if (typeof client.on !== 'function') {
        return;
      }
      const off = client.on(event, handler);
      if (typeof off === 'function') {
        unsubscribers.push(off);
      }
    };
    listen('Network.requestWillBeSent', (params) => {
      if (!matchedId && params && params.request && params.request.url === url) {
        matchedId = params.requestId;
      }
    });
    listen('Network.responseReceived', (params) => {
      if (matchedId && params && params.requestId === matchedId) {
        responseInfo = params.response || null;
      }
    });
    listen('Network.loadingFinished', (params) => {
      if (matchedId && params && params.requestId === matchedId) {
        resolveDone();
      }
    });
    listen('Network.loadingFailed', (params) => {
      if (matchedId && params && params.requestId === matchedId) {
        failureText = params.errorText || '网络请求失败';
        resolveDone();
      }
    });
    const cleanup = () => {
      for (const off of unsubscribers) {
        try {
          off();
        } catch {
          // 解绑失败忽略。
        }
      }
    };
    let timer = null;
    let abortListener = null;
    try {
      await client.Network.enable();
      const referrerOption = referrer ? `referrer: ${JSON.stringify(referrer)}, ` : '';
      const triggerExpression = `(() => { try { fetch(${JSON.stringify(url)}, { credentials: 'include', mode: 'no-cors', cache: 'no-store', ${referrerOption}referrerPolicy: 'unsafe-url' }).catch(() => {}); } catch (error) {} return true; })()`;
      Promise.resolve(client.Runtime.evaluate({
        expression: triggerExpression,
        awaitPromise: false,
        returnByValue: true
      })).catch(() => {});

      const timeoutPromise = new Promise((resolve) => {
        timer = setTimeout(() => resolve('timeout'), timeoutMs);
      });
      const abortPromise = new Promise((resolve, reject) => {
        if (!signal) {
          return;
        }
        if (signal.aborted) {
          reject(createTaskStoppedError());
          return;
        }
        abortListener = () => reject(createTaskStoppedError());
        signal.addEventListener('abort', abortListener, { once: true });
      });

      const raced = await Promise.race([done.then(() => 'done'), timeoutPromise, abortPromise]);
      if (raced === 'timeout') {
        return { ok: false, status: 0, error: `附件下载超时（${timeoutMs}ms）` };
      }
      if (!matchedId) {
        return { ok: false, status: 0, error: failureText || '附件请求未发出，可能被页面策略拦截' };
      }
      if (failureText) {
        return { ok: false, status: responseInfo ? Number(responseInfo.status) || 0 : 0, error: failureText };
      }

      const status = responseInfo && Number(responseInfo.status) ? Number(responseInfo.status) : 0;
      const headers = responseInfo && responseInfo.headers ? responseInfo.headers : {};
      const contentType = getHeaderCaseInsensitive(headers, 'content-type')
        || (responseInfo && responseInfo.mimeType ? responseInfo.mimeType : '');
      const contentDisposition = getHeaderCaseInsensitive(headers, 'content-disposition');
      if (status === 401 || status === 403) {
        return { ok: false, status, contentType, contentDisposition, authRequired: true, error: `HTTP ${status}` };
      }
      if (!(status >= 200 && status < 300)) {
        return { ok: false, status, contentType, contentDisposition, error: `HTTP ${status || '响应异常'}` };
      }
      const declaredLength = Number(getHeaderCaseInsensitive(headers, 'content-length') || 0);
      if (declaredLength > 0 && declaredLength > maxBytes) {
        return {
          ok: false,
          status,
          contentType,
          contentDisposition,
          sizeBytes: declaredLength,
          tooLarge: true,
          error: `附件大小超过上限 ${Math.round(maxBytes / 1024 / 1024)} MB`
        };
      }

      let bodyResult = null;
      try {
        bodyResult = await client.Network.getResponseBody({ requestId: matchedId });
      } catch {
        bodyResult = null;
      }
      if (!bodyResult) {
        return { ok: false, status, contentType, contentDisposition, error: '读取附件内容失败' };
      }
      const buffer = bodyResult.base64Encoded
        ? Buffer.from(bodyResult.body || '', 'base64')
        : Buffer.from(bodyResult.body || '', 'utf8');
      if (buffer.length > maxBytes) {
        return {
          ok: false,
          status,
          contentType,
          contentDisposition,
          sizeBytes: buffer.length,
          tooLarge: true,
          error: `附件大小超过上限 ${Math.round(maxBytes / 1024 / 1024)} MB`
        };
      }
      if (String(contentType).toLowerCase().includes('text/html')) {
        const htmlText = decodeResponseBuffer(buffer, contentType).slice(0, 6000);
        if (matchesLoginText(htmlText, loginKeywords)) {
          return {
            ok: false,
            status,
            contentType,
            contentDisposition,
            authRequired: true,
            error: '附件链接返回登录页，登录态可能已失效'
          };
        }
      }
      return {
        ok: true,
        status,
        contentType,
        contentDisposition,
        sizeBytes: buffer.length,
        buffer
      };
    } catch (error) {
      if (error && error.code === 'TASK_STOPPED') {
        throw error;
      }
      return { ok: false, status: 0, error: error && error.message ? error.message : String(error) };
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
      if (signal && abortListener && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', abortListener);
      }
      cleanup();
    }
  });
}

module.exports = {
  closeBrowser,
  closeTarget,
  connectToTarget,
  createPage,
  DEFAULT_CDP_PORT,
  downloadUrlViaNetwork,
  evaluate,
  getExternalFrameContents,
  getBrowserVersion,
  getPageSnapshot,
  listPages,
  navigate,
  probeExternalFrames,
  sleep,
  waitForStablePage,
  withTimeout
};
