'use strict';

const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs/promises');
const http = require('http');
const path = require('path');
const yazl = require('yazl');

const { launchBrowser } = require('./lib/browser');
const cdp = require('./lib/cdp');
const {
  CONFIGS_PATH,
  CONFIG_PATH,
  ROOT_DIR,
  activateConfig,
  createConfig,
  deleteConfig,
  getConfigById,
  getConfigState,
  loadConfig,
  resolveOutputDir,
  saveBrowserSettings,
  saveConfig,
  updateConfig
} = require('./lib/config');
const { debugHtmlCapture, debugHtmlParse, runCrawl } = require('./lib/crawler');
const { testFtpConnection, uploadCrawlResult } = require('./lib/ftp');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_RUNS = 100;
const MAX_DEBUG_CAPTURES = 10;
const RUNS_PATH = process.env.RUNS_PATH || path.join(path.dirname(CONFIG_PATH), 'runs.json');
const BROWSER_START_TIMEOUT_MS = 15000;
const BROWSER_START_POLL_MS = 300;
const BROWSER_STOP_TIMEOUT_MS = 6000;
const BROWSER_STOP_POLL_MS = 200;

const runs = new Map();
const runOrder = [];
const runQueue = [];
const recentSubmissions = new Map();
let runningRunId = null;
let persistTimer = null;
const debugCaptures = new Map();
let browserStartTask = null;
let browserStopTask = null;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function nowLabel() {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

function appendLog(run, message) {
  run.logs.push({ time: nowLabel(), message: String(message) });
  if (run.logs.length > 300) {
    run.logs.splice(0, run.logs.length - 300);
  }
}

function serializeRun(run) {
  const attachmentFiles = collectRunAttachmentFiles(run.result);
  const result = run.result
    ? {
        ...run.result,
        outputFile: path.basename(run.result.outputFile),
        downloadUrl: `/api/runs/${run.id}/download`,
        downloadKind: attachmentFiles.length ? 'zip' : 'json'
      }
    : null;

  return {
    id: run.id,
    configId: run.configId || '',
    configName: run.configName || '',
    configType: run.configType || '',
    status: run.status,
    stopRequested: Boolean(run.stopRequested),
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    durationMs: run.durationMs,
    logs: run.logs,
    result,
    error: run.error
  };
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function sendError(res, statusCode, error) {
  const payload = {
    error: {
      code: error.code || 'REQUEST_ERROR',
      message: error.message || String(error),
      details: error.details || undefined
    }
  };
  sendJson(res, statusCode, payload);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error('请求体过大');
      error.code = 'BODY_TOO_LARGE';
      throw error;
    }
    chunks.push(chunk);
  }

  if (!size) {
    return null;
  }

  const text = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    const error = new Error('请求体不是合法的 JSON');
    error.code = 'INVALID_JSON';
    throw error;
  }
}

function isLoopbackHost(hostname) {
  return ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(String(hostname || '').toLowerCase());
}

function ensureSameOriginRequest(req) {
  const reject = () => {
    const error = new Error('禁止从其他网站调用浏览器控制接口');
    error.code = 'FORBIDDEN_ORIGIN';
    throw error;
  };

  if (req.headers['sec-fetch-site'] === 'cross-site') {
    reject();
  }

  const requestHost = String(req.headers.host || '').toLowerCase();
  let requestHostname;
  try {
    requestHostname = new URL(`http://${requestHost}`).hostname.toLowerCase();
  } catch {
    reject();
  }

  if (isLoopbackHost(HOST) && !isLoopbackHost(requestHostname)) {
    reject();
  }

  const origin = req.headers.origin;
  if (!origin) {
    return;
  }

  let parsedOrigin;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    reject();
  }

  if (parsedOrigin.protocol !== 'http:' || parsedOrigin.host.toLowerCase() !== requestHost) {
    reject();
  }
}

async function tryGetCdpVersion(timeoutMs = 2000) {
  try {
    return await cdp.withTimeout(
      cdp.getBrowserVersion(),
      timeoutMs,
      'CDP 探测超时'
    );
  } catch {
    return null;
  }
}

async function waitForCdpVersion(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;

  while (Date.now() < deadline) {
    const remaining = deadline - Date.now();
    try {
      return await cdp.withTimeout(
        cdp.getBrowserVersion(),
        Math.max(250, Math.min(2000, remaining)),
        'CDP 探测超时'
      );
    } catch (error) {
      lastError = error;
    }

    const waitMs = deadline - Date.now();
    if (waitMs <= 0) {
      break;
    }
    await cdp.sleep(Math.min(BROWSER_START_POLL_MS, waitMs));
  }

  const error = new Error(`浏览器进程已启动，但在 ${Math.round(timeoutMs / 1000)} 秒内未检测到 CDP 端口。请确认公安浏览器支持远程调试，且未被安全策略或安全软件拦截。`);
  error.code = 'CDP_START_TIMEOUT';
  error.details = {
    port: cdp.DEFAULT_CDP_PORT,
    timeoutMs,
    cause: lastError ? lastError.message : undefined
  };
  throw error;
}

async function waitForCdpOffline(timeoutMs) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const remaining = deadline - Date.now();
    const version = await tryGetCdpVersion(Math.max(200, Math.min(800, remaining)));
    if (!version) {
      return true;
    }

    const waitMs = deadline - Date.now();
    if (waitMs <= 0) {
      break;
    }
    await cdp.sleep(Math.min(BROWSER_STOP_POLL_MS, waitMs));
  }

  return !(await tryGetCdpVersion(500));
}

async function launchBrowserOnce({ browserPath, browserProfileDir, startUrl }) {
  if (browserStartTask) {
    return browserStartTask;
  }

  browserStartTask = (async () => {
    const existing = await tryGetCdpVersion();
    if (existing) {
      return {
        ok: true,
        alreadyRunning: true,
        browser: existing.browser,
        protocolVersion: existing.protocolVersion,
        cdpPort: cdp.DEFAULT_CDP_PORT
      };
    }

    const launched = await launchBrowser({
      browserPath,
      browserProfileDir,
      startUrl,
      cdpPort: cdp.DEFAULT_CDP_PORT
    });
    await saveBrowserSettings({ browserPath, browserProfileDir });

    let version;
    try {
      version = await waitForCdpVersion(BROWSER_START_TIMEOUT_MS);
    } catch (error) {
      error.details = { ...(error.details || {}), launched };
      throw error;
    }

    return {
      ok: true,
      alreadyRunning: false,
      browser: version.browser,
      protocolVersion: version.protocolVersion,
      cdpPort: cdp.DEFAULT_CDP_PORT,
      launched
    };
  })();

  try {
    return await browserStartTask;
  } finally {
    browserStartTask = null;
  }
}

async function stopBrowserOnce() {
  if (browserStopTask) {
    return browserStopTask;
  }

  browserStopTask = (async () => {
    const existing = await tryGetCdpVersion();
    if (!existing) {
      return {
        ok: true,
        alreadyStopped: true,
        cdpPort: cdp.DEFAULT_CDP_PORT
      };
    }

    let closeError = null;
    try {
      await cdp.closeBrowser({ port: cdp.DEFAULT_CDP_PORT });
    } catch (error) {
      closeError = error;
    }

    if (await waitForCdpOffline(BROWSER_STOP_TIMEOUT_MS)) {
      return {
        ok: true,
        alreadyStopped: false,
        browser: existing.browser,
        cdpPort: cdp.DEFAULT_CDP_PORT
      };
    }

    const error = new Error('无法关闭调试浏览器，请手动关闭公安浏览器窗口后刷新状态。');
    error.code = 'CDP_STOP_FAILED';
    error.details = {
      port: cdp.DEFAULT_CDP_PORT,
      cause: closeError ? closeError.message : 'CDP 端口仍在监听'
    };
    throw error;
  })();

  try {
    return await browserStopTask;
  } finally {
    browserStopTask = null;
  }
}

function cacheRun(run) {
  runs.set(run.id, run);
  runOrder.push(run.id);

  while (runOrder.length > MAX_RUNS) {
    const oldestId = runOrder.shift();
    runs.delete(oldestId);
  }
  schedulePersistRuns();
}

function serializableRun(run) {
  const { abortController, ...rest } = run;
  return rest;
}

async function persistRunsNow() {
  try {
    const list = runOrder.map((id) => runs.get(id)).filter(Boolean).map(serializableRun);
    await fsp.mkdir(path.dirname(RUNS_PATH), { recursive: true });
    const tempPath = `${RUNS_PATH}.${process.pid}.tmp`;
    await fsp.writeFile(tempPath, `${JSON.stringify({ version: 1, runs: list }, null, 2)}\n`, 'utf8');
    await fsp.rename(tempPath, RUNS_PATH);
  } catch {
    // 任务索引持久化失败不影响当前任务执行。
  }
}

function schedulePersistRuns() {
  if (persistTimer) {
    return;
  }
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistRunsNow();
  }, 200);
  if (typeof persistTimer.unref === 'function') {
    persistTimer.unref();
  }
}

async function loadPersistedRuns() {
  try {
    const raw = await fsp.readFile(RUNS_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed && parsed.runs) ? parsed.runs : [];
    for (const item of list.slice(-MAX_RUNS)) {
      if (!item || !item.id) {
        continue;
      }
      if (['queued', 'running'].includes(item.status)) {
        item.status = 'failed';
        item.finishedAt = item.finishedAt || new Date().toISOString();
        item.error = {
          code: 'SERVER_RESTARTED',
          message: '服务重启导致任务中断，请重新执行'
        };
        item.logs = Array.isArray(item.logs) ? item.logs : [];
        item.logs.push({ time: nowLabel(), message: '服务重启，任务已中断' });
        if (item.logs.length > 300) {
          item.logs.splice(0, item.logs.length - 300);
        }
      }
      item.abortController = null;
      runs.set(item.id, item);
      runOrder.push(item.id);
    }
  } catch {
    // 首次运行或索引损坏时从空历史开始。
  }
}

function enqueueRun(run, config) {
  runQueue.push({ runId: run.id, config });
  pumpRunQueue();
}

function pumpRunQueue() {
  if (runningRunId) {
    return;
  }
  while (runQueue.length) {
    const next = runQueue.shift();
    const run = runs.get(next.runId);
    if (!run || run.status !== 'queued') {
      continue;
    }
    runningRunId = run.id;
    executeRun(run, next.config).finally(() => {
      runningRunId = null;
      pumpRunQueue();
    });
    return;
  }
}

async function executeRun(run, config) {
  if (run.status === 'stopped') {
    return;
  }
  run.status = 'running';
  run.startedAt = new Date().toISOString();
  const controller = run.abortController || new AbortController();
  run.abortController = controller;
  appendLog(run, '开始执行任务');
  await persistRunsNow();

  try {
    const result = await runCrawl(config, {
      runId: run.id,
      signal: controller.signal,
      log(message) {
        appendLog(run, message);
      }
    });

    run.status = 'success';
    run.finishedAt = result.finishedAt;
    run.durationMs = result.durationMs;
    run.result = result;
  } catch (error) {
    const stopped = (error && error.code === 'TASK_STOPPED') || controller.signal.aborted;
    run.status = stopped ? 'stopped' : 'failed';
    run.finishedAt = new Date().toISOString();
    run.durationMs = Date.now() - Date.parse(run.startedAt);
    if (stopped) {
      run.error = null;
      appendLog(run, '任务已停止');
    } else {
      run.error = {
        code: error.code || 'CRAWL_FAILED',
        message: error.message || String(error),
        details: error.details || undefined
      };
      appendLog(run, `${run.error.code}: ${run.error.message}`);
    }
  } finally {
    run.abortController = null;
    await persistRunsNow();
  }
}

async function handleStatus(req, res) {
  let cdpState;

  try {
    const version = await cdp.getBrowserVersion();
    const pages = await cdp.listPages();
    cdpState = {
      online: true,
      browser: version.browser,
      protocolVersion: version.protocolVersion,
      userAgent: version.userAgent,
      pageCount: pages.length
    };
  } catch (error) {
    cdpState = {
      online: false,
      browser: '',
      protocolVersion: '',
      userAgent: '',
      pageCount: 0,
      error: error.message
    };
  }

  let configState = null;
  try {
    configState = await getConfigState();
  } catch {
    configState = null;
  }
  const config = configState ? configState.config : null;

  sendJson(res, 200, {
    ok: true,
    cdp: cdpState,
    configPath: CONFIG_PATH,
    configsPath: CONFIGS_PATH,
    configName: configState ? configState.configName : '',
    configCount: configState ? configState.configs.length : 0,
    configExists: await fsp.access(CONFIG_PATH).then(() => true).catch(() => false),
    dataDir: resolveOutputDir(config ? config.outputDir : 'data'),
    activeRuns: Array.from(runs.values()).filter((run) => ['queued', 'running'].includes(run.status)).length
  });
}

async function handleSaveConfig(req, res, body) {
  await saveConfig(body && body.config ? body.config : body);
  const configState = await getConfigState();
  sendJson(res, 200, { ok: true, ...configState });
}

async function handleCreateConfig(req, res, body) {
  const configState = await createConfig(body || {});
  sendJson(res, 201, { ok: true, ...configState });
}

async function handleUpdateConfig(req, res, id, body) {
  const updatedState = await updateConfig(id, body || {});
  sendJson(res, 200, { ok: true, ...updatedState });
}

async function handleActivateConfig(req, res, id) {
  const configState = await activateConfig(id);
  sendJson(res, 200, { ok: true, ...configState });
}

async function handleDeleteConfig(req, res, id) {
  const activeRun = Array.from(runs.values()).find(
    (run) => run.configId === id && ['queued', 'running'].includes(run.status)
  );
  if (activeRun) {
    sendError(res, 409, Object.assign(new Error('任务正在执行或排队中，请先停止后再删除'), {
      code: 'TASK_ACTIVE',
      details: { runId: activeRun.id }
    }));
    return;
  }
  const configState = await deleteConfig(id);
  sendJson(res, 200, { ok: true, ...configState });
}

async function handleStartBrowser(req, res, body) {
  const input = body && typeof body === 'object' ? body : {};
  const storedConfig = await loadConfig();
  const has = (key) => Object.prototype.hasOwnProperty.call(input, key);

  const result = await launchBrowserOnce({
    browserPath: has('browserPath') ? input.browserPath : storedConfig.browserPath,
    browserProfileDir: has('browserProfileDir') ? input.browserProfileDir : storedConfig.browserProfileDir,
    startUrl: has('startUrl') ? input.startUrl : storedConfig.pageUrl
  });

  sendJson(res, 200, result);
}

async function handleCreateRun(req, res, body) {
  let config;
  let configId = '';
  let configName = '';
  if (body && typeof body.configId === 'string' && body.configId.trim()) {
    const configState = await getConfigById(body.configId.trim());
    config = configState.config;
    configId = configState.configId;
    configName = configState.configName;
  } else {
    const configInput = body && body.config
      ? body.config
      : body && (body.pageUrl || body.apiUrl)
        ? body
        : await loadConfig();
    config = await saveConfig(configInput);
    const configState = await getConfigState();
    configId = configState.configId;
    configName = configState.configName;
  }

  const submissionId = body && typeof body.submissionId === 'string'
    ? body.submissionId.trim().slice(0, 100)
    : '';
  if (submissionId) {
    const now = Date.now();
    for (const [key, entry] of recentSubmissions) {
      if (now - entry.at > 15000) {
        recentSubmissions.delete(key);
      }
    }
    const existing = recentSubmissions.get(submissionId);
    if (existing) {
      const existingRun = runs.get(existing.runId);
      if (existingRun) {
        sendJson(res, 202, { ok: true, runId: existingRun.id, status: existingRun.status, duplicated: true });
        return;
      }
      recentSubmissions.delete(submissionId);
    }
  }

  if (configId) {
    const activeRun = Array.from(runs.values()).find(
      (item) => item.configId === configId && ['queued', 'running'].includes(item.status)
    );
    if (activeRun) {
      sendError(res, 409, Object.assign(new Error('该任务正在执行中，请先停止后再重新爬取'), {
        code: 'TASK_ALREADY_RUNNING',
        details: { runId: activeRun.id }
      }));
      return;
    }
  }

  const id = crypto.randomUUID();
  const run = {
    id,
    configId,
    configName,
    configType: config.type || 'api',
    status: 'queued',
    stopRequested: false,
    abortController: new AbortController(),
    createdAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    logs: [],
    result: null,
    error: null
  };

  cacheRun(run);
  if (submissionId) {
    if (recentSubmissions.size > 500) {
      const oldestKey = recentSubmissions.keys().next().value;
      recentSubmissions.delete(oldestKey);
    }
    recentSubmissions.set(submissionId, { runId: id, at: Date.now() });
  }
  appendLog(run, '任务已创建，等待执行');
  await persistRunsNow();
  enqueueRun(run, config);

  sendJson(res, 202, { ok: true, runId: id, status: run.status });
}

async function handleStopRun(req, res, id) {
  const run = runs.get(id);
  if (!run) {
    sendError(res, 404, Object.assign(new Error('任务不存在'), { code: 'NOT_FOUND' }));
    return;
  }
  if (!['queued', 'running'].includes(run.status)) {
    sendJson(res, 200, { ok: true, alreadyStopped: true, run: serializeRun(run) });
    return;
  }

  run.stopRequested = true;
  appendLog(run, '收到停止请求，正在停止任务...');
  if (run.status === 'queued') {
    const queueIndex = runQueue.findIndex((item) => item.runId === run.id);
    if (queueIndex >= 0) {
      runQueue.splice(queueIndex, 1);
    }
    run.status = 'stopped';
    run.finishedAt = new Date().toISOString();
    run.durationMs = 0;
    run.error = null;
    appendLog(run, '任务已停止');
    await persistRunsNow();
  }
  if (run.abortController) {
    run.abortController.abort();
  }
  sendJson(res, 200, { ok: true, run: serializeRun(run) });
}

async function handleFtpTest(req, res, body) {
  const input = body && typeof body === 'object'
    ? (body.ftp && typeof body.ftp === 'object' ? body.ftp : body)
    : {};
  const result = await testFtpConnection(input);
  sendJson(res, 200, { ok: true, ...result });
}

async function handleUploadRunToFtp(req, res, id, body) {
  const run = runs.get(id);
  if (!run || !run.result || !run.result.outputFile) {
    sendError(res, 404, Object.assign(new Error('结果文件不存在'), { code: 'NOT_FOUND' }));
    return;
  }

  let ftpConfig = body && body.ftp && typeof body.ftp === 'object' ? body.ftp : null;
  if (!ftpConfig) {
    try {
      const configState = run.configId ? await getConfigById(run.configId) : await getConfigState();
      ftpConfig = configState.config.ftp;
    } catch {
      ftpConfig = null;
    }
  }
  if (!ftpConfig || !ftpConfig.enabled) {
    sendError(res, 400, Object.assign(new Error('该任务未启用 FTP 上传，请先在任务配置中开启并保存'), {
      code: 'FTP_DISABLED'
    }));
    return;
  }

  appendLog(run, '收到手动上传 FTP 请求...');
  const ftpUpload = await uploadCrawlResult({
    ftpConfig,
    resultFilePath: run.result.outputFile,
    attachmentFiles: collectRunAttachmentFiles(run.result),
    log(message) {
      appendLog(run, message);
    }
  });
  if (!ftpUpload || !ftpUpload.ok) {
    run.result.ftpUpload = ftpUpload || run.result.ftpUpload || null;
    const error = new Error(ftpUpload && ftpUpload.error ? ftpUpload.error.message : 'FTP 上传失败');
    error.code = ftpUpload && ftpUpload.error ? ftpUpload.error.code : 'FTP_UPLOAD_FAILED';
    error.status = 502;
    error.details = { ftpUpload };
    throw error;
  }

  run.result.ftpUpload = ftpUpload;
  await persistRunsNow();
  sendJson(res, 200, { ok: true, ftpUpload, run: serializeRun(run) });
}

function cacheDebugCapture(record) {
  const id = crypto.randomUUID();
  debugCaptures.set(id, record);
  while (debugCaptures.size > MAX_DEBUG_CAPTURES) {
    const oldest = debugCaptures.keys().next().value;
    debugCaptures.delete(oldest);
  }
  return id;
}

async function handleHtmlDebugCapture(req, res, body) {
  const input = body && typeof body === 'object' ? body : {};
  const result = await debugHtmlCapture(input.config || input, {
    stage: input.stage,
    url: input.url,
    script: input.script,
    index: input.index,
    item: input.item
  });
  const debugId = cacheDebugCapture({
    html: result.html,
    baseUrl: result.url || (result.page && result.page.url) || '',
    stage: result.stage,
    index: input.index == null ? 1 : Number(input.index),
    item: input.item === undefined ? null : input.item
  });
  sendJson(res, 200, { ...result, debugId });
}

async function handleHtmlDebugParse(req, res, body) {
  const input = body && typeof body === 'object' ? body : {};
  let snapshot = null;
  if (input.debugId) {
    snapshot = debugCaptures.get(String(input.debugId)) || null;
    if (!snapshot) {
      const error = new Error('调试快照已过期，请重新抓取 HTML');
      error.code = 'NOT_FOUND';
      error.status = 404;
      throw error;
    }
  }
  const result = await debugHtmlParse({
    html: snapshot ? snapshot.html : input.html,
    baseUrl: input.baseUrl || (snapshot ? snapshot.baseUrl : ''),
    script: input.script,
    stage: input.stage || (snapshot ? snapshot.stage : 'list'),
    index: input.index == null && snapshot ? snapshot.index : input.index,
    item: input.item === undefined && snapshot ? snapshot.item : input.item
  });
  sendJson(res, 200, result);
}

async function handleDownload(req, res, id) {
  const run = runs.get(id);
  if (!run || !run.result || !run.result.outputFile) {
    sendError(res, 404, Object.assign(new Error('结果文件不存在'), { code: 'NOT_FOUND' }));
    return;
  }

  const filePath = run.result.outputFile;
  const attachmentFiles = collectRunAttachmentFiles(run.result);
  try {
    if (attachmentFiles.length) {
      await streamZipDownload(res, filePath, attachmentFiles);
      return;
    }
    const stat = await fsp.stat(filePath);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': stat.size,
      'Content-Disposition': `attachment; filename="${path.basename(filePath)}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    fs.createReadStream(filePath).pipe(res);
  } catch (error) {
    sendError(res, 404, Object.assign(error, { code: 'NOT_FOUND' }));
  }
}

function collectRunAttachmentFiles(result) {
  return result && Array.isArray(result.attachmentFiles) ? result.attachmentFiles : [];
}

async function streamZipDownload(res, resultFilePath, relativeAttachmentFiles) {
  const baseDir = path.resolve(path.dirname(resultFilePath));
  const zipName = `${path.basename(resultFilePath, path.extname(resultFilePath))}.zip`;
  const zip = new yazl.ZipFile();
  const entries = [];

  for (const relativeFile of relativeAttachmentFiles) {
    const absoluteFile = path.resolve(baseDir, relativeFile);
    if (!absoluteFile.startsWith(`${baseDir}${path.sep}`)) {
      continue;
    }
    try {
      const stat = await fsp.stat(absoluteFile);
      if (stat.isFile()) {
        entries.push({
          absoluteFile,
          entryName: String(relativeFile).split(path.sep).join('/')
        });
      }
    } catch {
      // 附件不存在时跳过，不影响结果 JSON 下载。
    }
  }

  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${zipName}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });

  zip.addFile(resultFilePath, path.basename(resultFilePath));
  for (const entry of entries) {
    zip.addFile(entry.absoluteFile, entry.entryName);
  }
  zip.outputStream.on('error', () => {
    try {
      res.end();
    } catch {
      // 响应已结束，忽略。
    }
  });
  zip.outputStream.pipe(res);
  zip.end();
}

async function serveStatic(req, res, pathname) {
  if (pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  let relativePath;
  try {
    relativePath = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  if (relativePath === '/') {
    relativePath = '/index.html';
  }

  const filePath = path.resolve(PUBLIC_DIR, `.${relativePath}`);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  if (!stat.isFile()) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  const contentType = MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'"
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  fs.createReadStream(filePath).pipe(res);
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;

  if (req.method === 'GET' && pathname === '/api/status') {
    await handleStatus(req, res);
    return;
  }

  if (req.method === 'GET' && pathname === '/api/config') {
    const configState = await getConfigState();
    sendJson(res, 200, { ok: true, ...configState });
    return;
  }

  if (req.method === 'PUT' && pathname === '/api/config') {
    const body = await readJsonBody(req);
    await handleSaveConfig(req, res, body);
    return;
  }

  if (req.method === 'POST' && pathname === '/api/configs') {
    const body = await readJsonBody(req);
    await handleCreateConfig(req, res, body);
    return;
  }

  const activateConfigMatch = pathname.match(/^\/api\/configs\/([^/]+)\/activate$/);
  if (req.method === 'POST' && activateConfigMatch) {
    await handleActivateConfig(req, res, activateConfigMatch[1]);
    return;
  }

  const configMatch = pathname.match(/^\/api\/configs\/([^/]+)$/);
  if (req.method === 'GET' && configMatch) {
    const configState = await getConfigById(configMatch[1]);
    sendJson(res, 200, { ok: true, ...configState });
    return;
  }
  if (req.method === 'PUT' && configMatch) {
    const body = await readJsonBody(req);
    await handleUpdateConfig(req, res, configMatch[1], body);
    return;
  }

  if (req.method === 'DELETE' && configMatch) {
    await handleDeleteConfig(req, res, configMatch[1]);
    return;
  }

  if (req.method === 'POST' && pathname === '/api/browser/start') {
    ensureSameOriginRequest(req);
    const body = await readJsonBody(req);
    await handleStartBrowser(req, res, body);
    return;
  }

  if (req.method === 'POST' && pathname === '/api/browser/stop') {
    ensureSameOriginRequest(req);
    const result = await stopBrowserOnce();
    sendJson(res, 200, result);
    return;
  }

  if (req.method === 'POST' && pathname === '/api/crawl') {
    const body = await readJsonBody(req);
    await handleCreateRun(req, res, body);
    return;
  }

  if (req.method === 'POST' && pathname === '/api/html/debug/capture') {
    const body = await readJsonBody(req);
    await handleHtmlDebugCapture(req, res, body);
    return;
  }

  if (req.method === 'POST' && pathname === '/api/html/debug/parse') {
    const body = await readJsonBody(req);
    await handleHtmlDebugParse(req, res, body);
    return;
  }

  if (req.method === 'POST' && pathname === '/api/ftp/test') {
    const body = await readJsonBody(req);
    await handleFtpTest(req, res, body);
    return;
  }

  if (req.method === 'GET' && pathname === '/api/runs') {
    sendJson(res, 200, {
      ok: true,
      runs: runOrder.slice().reverse().map((id) => serializeRun(runs.get(id))).filter(Boolean)
    });
    return;
  }

  const downloadMatch = pathname.match(/^\/api\/runs\/([^/]+)\/download$/);
  if (req.method === 'GET' && downloadMatch) {
    await handleDownload(req, res, downloadMatch[1]);
    return;
  }

  const stopRunMatch = pathname.match(/^\/api\/runs\/([^/]+)\/stop$/);
  if (req.method === 'POST' && stopRunMatch) {
    await handleStopRun(req, res, stopRunMatch[1]);
    return;
  }

  const uploadFtpMatch = pathname.match(/^\/api\/runs\/([^/]+)\/upload-ftp$/);
  if (req.method === 'POST' && uploadFtpMatch) {
    const body = await readJsonBody(req);
    await handleUploadRunToFtp(req, res, uploadFtpMatch[1], body);
    return;
  }

  const runMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
  if (req.method === 'GET' && runMatch) {
    const run = runs.get(runMatch[1]);
    if (!run) {
      sendError(res, 404, Object.assign(new Error('任务不存在'), { code: 'NOT_FOUND' }));
      return;
    }
    sendJson(res, 200, { ok: true, run: serializeRun(run) });
    return;
  }

  sendError(res, 404, Object.assign(new Error('接口不存在'), { code: 'NOT_FOUND' }));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${HOST}:${PORT}`);

    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }

    if (!['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(405);
      res.end('Method Not Allowed');
      return;
    }

    await serveStatic(req, res, url.pathname);
  } catch (error) {
    if (res.headersSent) {
      res.end();
      return;
    }

    const statusCode = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599
      ? error.status
      : ['INVALID_JSON', 'BODY_TOO_LARGE', 'VALIDATION_ERROR', 'BROWSER_NOT_FOUND'].includes(error.code)
        ? 400
        : error.code === 'FORBIDDEN_ORIGIN'
          ? 403
          : error.code === 'AUTH_REQUIRED'
            ? 409
            : error.code === 'CDP_UNAVAILABLE'
              ? 503
              : ['CDP_START_TIMEOUT', 'CDP_STOP_FAILED'].includes(error.code)
                ? 504
                : 500;

    sendError(res, statusCode, error);
  }
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用，请关闭占用进程或通过 PORT 环境变量更换端口。`);
  } else {
    console.error(error);
  }
  process.exitCode = 1;
});

loadPersistedRuns().finally(() => {
  server.listen(PORT, HOST, () => {
    console.log('Autoplay 本地控制台已启动');
    console.log(`控制台：http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`);
    console.log(`CDP 端点：http://127.0.0.1:${cdp.DEFAULT_CDP_PORT}`);
    console.log('可在控制台点击“一键启动 CDP”，再在新打开的浏览器中完成人工证书登录。');
  });
});
