'use strict';

const state = {
  queryParams: [],
  headerParams: [],
  activeRunId: null,
  pollTimer: null,
  runActive: false,
  saving: false,
  starting: false,
  cdpOnline: false,
  startingBrowser: false,
  stoppingBrowser: false
};

const dom = {
  cdpBadge: document.getElementById('cdpBadge'),
  cdpBadgeText: document.getElementById('cdpBadgeText'),
  refreshStatus: document.getElementById('refreshStatus'),
  startBrowser: document.getElementById('startBrowser'),
  stopBrowser: document.getElementById('stopBrowser'),
  browserName: document.getElementById('browserName'),
  protocolVersion: document.getElementById('protocolVersion'),
  pageCount: document.getElementById('pageCount'),
  configPath: document.getElementById('configPath'),
  dataDir: document.getElementById('dataDir'),
  offlineHint: document.getElementById('offlineHint'),
  form: document.getElementById('configForm'),
  pageUrl: document.getElementById('pageUrl'),
  apiUrl: document.getElementById('apiUrl'),
  method: document.getElementById('method'),
  queryParams: document.getElementById('queryParams'),
  headerParams: document.getElementById('headerParams'),
  addQueryParam: document.getElementById('addQueryParam'),
  addHeaderParam: document.getElementById('addHeaderParam'),
  bodyBlock: document.getElementById('bodyBlock'),
  body: document.getElementById('body'),
  timeoutMs: document.getElementById('timeoutMs'),
  waitAfterLoadMs: document.getElementById('waitAfterLoadMs'),
  outputDir: document.getElementById('outputDir'),
  loginKeywords: document.getElementById('loginKeywords'),
  browserPath: document.getElementById('browserPath'),
  browserProfileDir: document.getElementById('browserProfileDir'),
  saveConfig: document.getElementById('saveConfig'),
  startCrawl: document.getElementById('startCrawl'),
  runBadge: document.getElementById('runBadge'),
  runBadgeText: document.getElementById('runBadgeText'),
  runMeta: document.getElementById('runMeta'),
  logs: document.getElementById('logs'),
  authAlert: document.getElementById('authAlert'),
  authAlertText: document.getElementById('authAlertText'),
  resultMeta: document.getElementById('resultMeta'),
  resultPreview: document.getElementById('resultPreview'),
  downloadLink: document.getElementById('downloadLink'),
  toastStack: document.getElementById('toastStack')
};

function showToast(message, type = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  dom.toastStack.appendChild(toast);
  window.setTimeout(() => toast.remove(), 3600);
}

async function apiRequest(path, options = {}) {
  const headers = {};
  if (options.body) {
    headers['Content-Type'] = 'application/json';
  }
  Object.assign(headers, options.headers || {});

  const response = await fetch(path, { ...options, headers });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const error = new Error(
      payload && payload.error && payload.error.message
        ? payload.error.message
        : `请求失败（HTTP ${response.status}）`
    );
    error.code = payload && payload.error ? payload.error.code : 'REQUEST_ERROR';
    error.details = payload && payload.error ? payload.error.details : undefined;
    throw error;
  }

  return payload;
}

function setBadge(element, textElement, label, className) {
  element.className = `badge ${className}`;
  textElement.textContent = label;
}

function syncBrowserButtons() {
  const busy = state.startingBrowser || state.stoppingBrowser;
  dom.startBrowser.disabled = busy;
  dom.startBrowser.textContent = state.startingBrowser ? '启动中...' : '一键启动 CDP';
  dom.stopBrowser.disabled = busy || !state.cdpOnline;
  dom.stopBrowser.textContent = state.stoppingBrowser ? '关闭中...' : '关闭 CDP';
}

function rowsFromConfig(rows) {
  if (!Array.isArray(rows)) {
    return [];
  }
  return rows.map((row) => ({
    key: row && row.key != null ? String(row.key) : '',
    value: row && row.value != null ? String(row.value) : ''
  }));
}

function renderKvRows(kind) {
  const isQuery = kind === 'query';
  const rows = isQuery ? state.queryParams : state.headerParams;
  const container = isQuery ? dom.queryParams : dom.headerParams;
  container.replaceChildren();

  if (!rows.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-rows';
    empty.textContent = isQuery ? '还没有请求参数，点击“添加参数”补充' : '还没有请求头，点击“添加 Header”补充';
    container.appendChild(empty);
    return;
  }

  rows.forEach((row, index) => {
    const rowElement = document.createElement('div');
    rowElement.className = 'kv-row';

    const keyInput = document.createElement('input');
    keyInput.type = 'text';
    keyInput.className = 'key-input';
    keyInput.spellcheck = false;
    keyInput.autocomplete = 'off';
    keyInput.placeholder = isQuery ? '参数名' : 'Header 名';
    keyInput.setAttribute('aria-label', isQuery ? '请求参数名' : '请求头名称');
    keyInput.value = row.key;
    keyInput.addEventListener('input', () => {
      row.key = keyInput.value;
    });

    const valueInput = document.createElement('input');
    valueInput.type = 'text';
    valueInput.className = 'value-input';
    valueInput.spellcheck = false;
    valueInput.autocomplete = 'off';
    valueInput.placeholder = isQuery ? '参数值' : 'Header 值';
    valueInput.setAttribute('aria-label', isQuery ? '请求参数值' : '请求头值');
    valueInput.value = row.value;
    valueInput.addEventListener('input', () => {
      row.value = valueInput.value;
    });

    const removeButton = document.createElement('button');
    removeButton.type = 'button';
    removeButton.className = 'icon-button';
    removeButton.textContent = '×';
    removeButton.title = '移除';
    removeButton.setAttribute('aria-label', '移除这一行');
    removeButton.addEventListener('click', () => {
      rows.splice(index, 1);
      renderKvRows(kind);
    });

    rowElement.append(keyInput, valueInput, removeButton);
    container.appendChild(rowElement);
  });
}

function syncBodyState() {
  const disabled = ['GET', 'HEAD'].includes(dom.method.value);
  dom.body.disabled = disabled;
  dom.bodyBlock.classList.toggle('is-disabled', disabled);
}

function populateForm(config) {
  const safeConfig = config || {};
  dom.pageUrl.value = safeConfig.pageUrl || '';
  dom.apiUrl.value = safeConfig.apiUrl || '';
  dom.method.value = safeConfig.method || 'GET';
  dom.body.value = safeConfig.body || '';
  dom.timeoutMs.value = safeConfig.timeoutMs || 30000;
  dom.waitAfterLoadMs.value = safeConfig.waitAfterLoadMs == null ? 800 : safeConfig.waitAfterLoadMs;
  dom.outputDir.value = safeConfig.outputDir || 'data';
  dom.browserPath.value = safeConfig.browserPath || '';
  dom.browserProfileDir.value = safeConfig.browserProfileDir || '';
  dom.loginKeywords.value = Array.isArray(safeConfig.loginKeywords)
    ? safeConfig.loginKeywords.join(', ')
    : (safeConfig.loginKeywords || '');

  state.queryParams = rowsFromConfig(safeConfig.queryParams);
  state.headerParams = rowsFromConfig(safeConfig.headers);

  renderKvRows('query');
  renderKvRows('header');
  syncBodyState();
}

function pickRows(rows) {
  return rows
    .map((row) => ({ key: String(row.key || '').trim(), value: String(row.value || '') }))
    .filter((row) => row.key);
}

function collectConfig() {
  const keywords = dom.loginKeywords.value
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean);

  return {
    pageUrl: dom.pageUrl.value.trim(),
    apiUrl: dom.apiUrl.value.trim(),
    method: dom.method.value,
    queryParams: pickRows(state.queryParams),
    headers: pickRows(state.headerParams),
    body: dom.body.value,
    timeoutMs: Number(dom.timeoutMs.value) || 30000,
    waitAfterLoadMs: Math.max(0, Number(dom.waitAfterLoadMs.value) || 0),
    outputDir: dom.outputDir.value.trim() || 'data',
    browserPath: dom.browserPath.value.trim(),
    browserProfileDir: dom.browserProfileDir.value.trim(),
    loginKeywords: keywords.length ? keywords : ['login', '登录', '认证']
  };
}

function validateClientConfig(config) {
  if (!config.pageUrl) {
    dom.pageUrl.focus();
    return '请填写会话页面 URL';
  }

  try {
    new URL(config.pageUrl);
  } catch {
    dom.pageUrl.focus();
    return '会话页面 URL 格式不正确';
  }

  if (!config.apiUrl) {
    dom.apiUrl.focus();
    return '请填写请求接口地址';
  }

  try {
    new URL(config.apiUrl, config.pageUrl);
  } catch {
    dom.apiUrl.focus();
    return '请求接口地址格式不正确';
  }

  if (config.body && !['GET', 'HEAD'].includes(config.method)) {
    const contentType = config.headers.find((item) => item.key.toLowerCase() === 'content-type');
    const isJson = !contentType || contentType.value.toLowerCase().includes('json');
    if (isJson) {
      try {
        JSON.parse(config.body);
      } catch {
        dom.body.focus();
        return '请求体不是合法的 JSON，请修正或设置其他 Content-Type';
      }
    }
  }

  return '';
}

function renderStatus(data) {
  const cdp = data && data.cdp ? data.cdp : {};
  const online = Boolean(cdp.online);
  state.cdpOnline = online;

  if (online) {
    setBadge(dom.cdpBadge, dom.cdpBadgeText, 'CDP 已连接', 'badge-success');
  } else {
    setBadge(dom.cdpBadge, dom.cdpBadgeText, 'CDP 未连接', 'badge-danger');
  }

  dom.browserName.textContent = cdp.browser || '-';
  dom.browserName.title = cdp.browser || '';
  dom.protocolVersion.textContent = cdp.protocolVersion || '-';
  dom.pageCount.textContent = online ? String(cdp.pageCount == null ? '-' : cdp.pageCount) : '-';
  dom.configPath.textContent = data.configPath || '-';
  dom.configPath.title = data.configPath || '';
  dom.dataDir.textContent = data.dataDir || '-';
  dom.dataDir.title = data.dataDir || '';
  dom.offlineHint.hidden = online;
  syncBrowserButtons();
}

async function refreshStatus(silent = false) {
  dom.refreshStatus.disabled = true;
  try {
    const data = await apiRequest('/api/status');
    renderStatus(data);
  } catch (error) {
    if (!silent) {
      showToast(error.message, 'error');
    }
  } finally {
    dom.refreshStatus.disabled = false;
  }
}

async function handleStartBrowser() {
  if (state.startingBrowser || state.stoppingBrowser) {
    return;
  }

  state.startingBrowser = true;
  syncBrowserButtons();

  try {
    const payload = await apiRequest('/api/browser/start', {
      method: 'POST',
      body: JSON.stringify({
        browserPath: dom.browserPath.value.trim(),
        browserProfileDir: dom.browserProfileDir.value.trim(),
        startUrl: dom.pageUrl.value.trim()
      })
    });

    if (payload && payload.alreadyRunning) {
      showToast('CDP 已连接，无需重复启动', 'success');
    } else if (payload && payload.launched && payload.launched.startUrl) {
      showToast('浏览器已启动并打开会话页面，请完成人工证书登录', 'success');
    } else {
      showToast('浏览器已启动，请完成人工证书登录', 'success');
    }
    await refreshStatus(true);
  } catch (error) {
    showToast(error.message, 'error');
    if (error.code === 'CDP_START_TIMEOUT') {
      await refreshStatus(true);
    }
  } finally {
    state.startingBrowser = false;
    syncBrowserButtons();
  }
}

async function handleStopBrowser() {
  if (state.startingBrowser || state.stoppingBrowser || !state.cdpOnline) {
    return;
  }

  const confirmed = window.confirm('关闭 CDP 会退出整个调试浏览器窗口，未保存的页面状态可能丢失，下次采集可能需要重新完成证书登录。确定关闭吗？');
  if (!confirmed) {
    return;
  }

  state.stoppingBrowser = true;
  syncBrowserButtons();

  try {
    const payload = await apiRequest('/api/browser/stop', {
      method: 'POST'
    });
    showToast(
      payload && payload.alreadyStopped ? 'CDP 已断开' : '调试浏览器已关闭，CDP 已停止',
      'success'
    );
    await refreshStatus(true);
  } catch (error) {
    showToast(error.message, 'error');
    await refreshStatus(true);
  } finally {
    state.stoppingBrowser = false;
    syncBrowserButtons();
  }
}

function formatTime(value) {
  if (!value) {
    return '-';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value);
  }
  return date.toLocaleString('zh-CN', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

function formatDuration(ms) {
  if (ms == null || Number.isNaN(Number(ms))) {
    return '-';
  }
  if (ms < 1000) {
    return `${ms} ms`;
  }
  return `${(ms / 1000).toFixed(2)} s`;
}

function renderMeta(items) {
  dom.resultMeta.replaceChildren();
  items.forEach(([label, value]) => {
    const item = document.createElement('div');
    item.className = 'meta-item';

    const labelElement = document.createElement('span');
    labelElement.className = 'meta-label';
    labelElement.textContent = label;

    const valueElement = document.createElement('span');
    valueElement.className = 'meta-value';
    valueElement.textContent = value == null || value === '' ? '-' : String(value);
    valueElement.title = value == null ? '' : String(value);

    item.append(labelElement, valueElement);
    dom.resultMeta.appendChild(item);
  });
}

function formatResponsePreview(response) {
  if (!response) {
    return '';
  }

  let text = String(response.preview || '');
  const trimmed = text.trim();
  const shouldParseJson = response.isJson || trimmed.startsWith('{') || trimmed.startsWith('[');
  if (shouldParseJson && text) {
    try {
      text = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      // 保留原始文本，避免因非标准 JSON 导致预览丢失。
    }
  }

  if (response.previewTruncated) {
    text += '\n\n... 预览已截断，完整内容请下载原始结果文件。';
  }

  return text || '(空响应)';
}

function setRunActive(active) {
  state.runActive = active;
  dom.startCrawl.disabled = active || state.starting;
  dom.startCrawl.textContent = state.starting ? '提交中...' : active ? '任务执行中...' : '开始请求接口';
}

function renderRun(run) {
  const statusMap = {
    queued: ['排队中', 'badge-muted'],
    running: ['执行中', 'badge-info'],
    success: ['成功', 'badge-success'],
    failed: ['失败', 'badge-danger']
  };
  const [statusLabel, statusClass] = statusMap[run.status] || ['未知', 'badge-muted'];
  setBadge(dom.runBadge, dom.runBadgeText, statusLabel, statusClass);

  const shortId = run.id ? run.id.slice(0, 8) : '';
  const metaParts = [];
  if (shortId) {
    metaParts.push(`任务 ${shortId}`);
  }
  if (run.startedAt) {
    metaParts.push(`开始 ${formatTime(run.startedAt)}`);
  }
  if (run.durationMs != null) {
    metaParts.push(`耗时 ${formatDuration(run.durationMs)}`);
  }
  dom.runMeta.textContent = metaParts.length ? metaParts.join(' · ') : '等待任务信息';

  const logsText = (run.logs || [])
    .map((item) => `[${item.time}] ${item.message}`)
    .join('\n');
  dom.logs.textContent = logsText || '等待日志...';
  dom.logs.scrollTop = dom.logs.scrollHeight;

  dom.authAlert.hidden = true;
  dom.downloadLink.hidden = true;

  if (run.result) {
    const result = run.result;
    const response = result.response || {};
    renderMeta([
      ['HTTP 状态', `${response.status || '-'} ${response.statusText || ''}`.trim()],
      ['响应类型', response.contentType || '-'],
      ['请求耗时', formatDuration(result.durationMs)],
      ['请求地址', response.url || '-'],
      ['当前页面', result.page && result.page.title ? result.page.title : (result.page ? result.page.url : '-')],
      ['结果文件', result.outputFile || '-']
    ]);

    dom.resultPreview.classList.remove('empty');
    dom.resultPreview.textContent = formatResponsePreview(response);
    dom.downloadLink.href = result.downloadUrl || '#';
    dom.downloadLink.title = result.outputFile || '下载原始结果';
    dom.downloadLink.hidden = !result.downloadUrl;
    return;
  }

  if (run.error) {
    const error = run.error;
    renderMeta([
      ['错误码', error.code || 'CRAWL_FAILED'],
      ['任务耗时', formatDuration(run.durationMs)],
      ['失败时间', formatTime(run.finishedAt)]
    ]);

    if (error.code === 'AUTH_REQUIRED') {
      dom.authAlert.hidden = false;
      dom.authAlertText.textContent = error.message || '登录态已失效，请重新完成证书登录后再执行。';
    }

    const preview = error.details && error.details.response
      ? formatResponsePreview(error.details.response)
      : error.message;
    dom.resultPreview.classList.remove('empty');
    dom.resultPreview.textContent = preview;
    return;
  }

  renderMeta([]);
  dom.resultPreview.classList.add('empty');
  dom.resultPreview.textContent = '等待接口返回...';
}

function stopPolling() {
  if (state.pollTimer) {
    window.clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
}

function beginPolling(runId) {
  stopPolling();

  const tick = async () => {
    if (state.activeRunId !== runId) {
      return;
    }

    try {
      const payload = await apiRequest(`/api/runs/${runId}`);
      if (state.activeRunId !== runId) {
        return;
      }

      const run = payload.run;
      renderRun(run);

      if (['queued', 'running'].includes(run.status)) {
        state.pollTimer = window.setTimeout(tick, 600);
      } else {
        setRunActive(false);
        refreshStatus(true);
      }
    } catch (error) {
      showToast(error.message, 'error');
      state.pollTimer = window.setTimeout(tick, 1500);
    }
  };

  tick();
}

async function loadLatestRun() {
  try {
    const payload = await apiRequest('/api/runs');
    if (!payload || !payload.runs || !payload.runs.length) {
      return;
    }

    const run = payload.runs[0];
    state.activeRunId = run.id;
    renderRun(run);
    if (['queued', 'running'].includes(run.status)) {
      setRunActive(true);
      beginPolling(run.id);
    } else {
      setRunActive(false);
    }
  } catch {
    // 首次进入时历史记录失败不阻断配置表单。
  }
}

async function handleSaveConfig(silent = false) {
  if (state.saving) {
    return;
  }

  const config = collectConfig();
  const validationError = validateClientConfig(config);
  if (validationError) {
    showToast(validationError, 'error');
    return;
  }

  state.saving = true;
  dom.saveConfig.disabled = true;
  dom.saveConfig.textContent = '保存中...';

  try {
    await apiRequest('/api/config', {
      method: 'PUT',
      body: JSON.stringify(config)
    });
    if (!silent) {
      showToast('配置已保存到本地 config.json', 'success');
    }
    await refreshStatus(true);
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    state.saving = false;
    dom.saveConfig.disabled = false;
    dom.saveConfig.textContent = '保存配置';
  }
}

async function handleStartCrawl(event) {
  event.preventDefault();
  if (state.starting || state.runActive) {
    return;
  }

  const config = collectConfig();
  const validationError = validateClientConfig(config);
  if (validationError) {
    showToast(validationError, 'error');
    return;
  }

  state.starting = true;
  dom.authAlert.hidden = true;
  setRunActive(true);

  try {
    const payload = await apiRequest('/api/crawl', {
      method: 'POST',
      body: JSON.stringify(config)
    });

    state.activeRunId = payload.runId;
    setRunActive(true);
    renderRun({
      id: payload.runId,
      status: 'queued',
      startedAt: null,
      durationMs: null,
      logs: [],
      result: null,
      error: null
    });
    beginPolling(payload.runId);
    showToast('采集任务已提交', 'success');
  } catch (error) {
    setRunActive(false);
    showToast(error.message, 'error');
  } finally {
    state.starting = false;
    setRunActive(state.runActive);
  }
}

function bindEvents() {
  dom.addQueryParam.addEventListener('click', () => {
    state.queryParams.push({ key: '', value: '' });
    renderKvRows('query');
    const inputs = dom.queryParams.querySelectorAll('.key-input');
    if (inputs.length) {
      inputs[inputs.length - 1].focus();
    }
  });

  dom.addHeaderParam.addEventListener('click', () => {
    state.headerParams.push({ key: '', value: '' });
    renderKvRows('header');
    const inputs = dom.headerParams.querySelectorAll('.key-input');
    if (inputs.length) {
      inputs[inputs.length - 1].focus();
    }
  });

  dom.method.addEventListener('change', syncBodyState);
  dom.saveConfig.addEventListener('click', () => handleSaveConfig(false));
  dom.refreshStatus.addEventListener('click', () => refreshStatus(false));
  dom.startBrowser.addEventListener('click', handleStartBrowser);
  dom.stopBrowser.addEventListener('click', handleStopBrowser);
  dom.form.addEventListener('submit', handleStartCrawl);
}

async function init() {
  bindEvents();
  renderKvRows('query');
  renderKvRows('header');
  setRunActive(false);
  syncBrowserButtons();

  try {
    const [statusData, configData] = await Promise.all([
      apiRequest('/api/status'),
      apiRequest('/api/config')
    ]);
    renderStatus(statusData);
    populateForm(configData.config);
  } catch (error) {
    showToast(error.message, 'error');
  }

  await loadLatestRun();
}

init();
