'use strict';

const state = {
  queryParams: [],
  headerParams: [],
  detailQueryParams: [],
  detailHeaderParams: [],
  activeRunId: null,
  pollTimer: null,
  runActive: false,
  saving: false,
  starting: false,
  cdpOnline: false,
  startingBrowser: false,
  stoppingBrowser: false,
  configs: [],
  activeConfigId: '',
  configName: '',
  configUpdatedAt: '',
  configsPath: '',
  dirty: false,
  configActionBusy: false,
  configDialogMode: null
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
  configsPath: document.getElementById('configsPath'),
  dataDir: document.getElementById('dataDir'),
  offlineHint: document.getElementById('offlineHint'),
  configSelect: document.getElementById('configSelect'),
  configDirtyBadge: document.getElementById('configDirtyBadge'),
  configMeta: document.getElementById('configMeta'),
  newConfig: document.getElementById('newConfig'),
  duplicateConfig: document.getElementById('duplicateConfig'),
  renameConfig: document.getElementById('renameConfig'),
  deleteConfig: document.getElementById('deleteConfig'),
  configDialog: document.getElementById('configDialog'),
  configDialogForm: document.getElementById('configDialogForm'),
  configDialogTitle: document.getElementById('configDialogTitle'),
  configDialogDescription: document.getElementById('configDialogDescription'),
  configDialogName: document.getElementById('configDialogName'),
  configDialogError: document.getElementById('configDialogError'),
  configDialogClose: document.getElementById('configDialogClose'),
  configDialogCancel: document.getElementById('configDialogCancel'),
  configDialogSubmit: document.getElementById('configDialogSubmit'),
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
  bodyType: document.getElementById('bodyType'),
  paginationEnabled: document.getElementById('paginationEnabled'),
  paginationFields: document.getElementById('paginationFields'),
  paginationTotalPath: document.getElementById('paginationTotalPath'),
  paginationPageParam: document.getElementById('paginationPageParam'),
  paginationPageSizeParam: document.getElementById('paginationPageSizeParam'),
  paginationPageSize: document.getElementById('paginationPageSize'),
  paginationStartPage: document.getElementById('paginationStartPage'),
  detailEnabled: document.getElementById('detailEnabled'),
  detailFields: document.getElementById('detailFields'),
  detailListPath: document.getElementById('detailListPath'),
  detailIdField: document.getElementById('detailIdField'),
  detailMethod: document.getElementById('detailMethod'),
  detailApiUrl: document.getElementById('detailApiUrl'),
  detailQueryParams: document.getElementById('detailQueryParams'),
  addDetailQueryParam: document.getElementById('addDetailQueryParam'),
  detailHeaderParams: document.getElementById('detailHeaderParams'),
  addDetailHeaderParam: document.getElementById('addDetailHeaderParam'),
  copyListHeaders: document.getElementById('copyListHeaders'),
  detailBodyBlock: document.getElementById('detailBodyBlock'),
  detailBody: document.getElementById('detailBody'),
  detailBodyType: document.getElementById('detailBodyType'),
  detailConcurrency: document.getElementById('detailConcurrency'),
  detailDelayMs: document.getElementById('detailDelayMs'),
  timeoutMs: document.getElementById('timeoutMs'),
  waitAfterLoadMs: document.getElementById('waitAfterLoadMs'),
  keepPageOpen: document.getElementById('keepPageOpen'),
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
  requestDetails: document.getElementById('requestDetails'),
  requestPreview: document.getElementById('requestPreview'),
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

const KV_KINDS = {
  query: {
    rows: () => state.queryParams,
    container: () => dom.queryParams,
    keyPlaceholder: '参数名',
    valuePlaceholder: '参数值',
    keyLabel: '请求参数名',
    valueLabel: '请求参数值',
    emptyText: '还没有请求参数，点击“添加参数”补充'
  },
  header: {
    rows: () => state.headerParams,
    container: () => dom.headerParams,
    keyPlaceholder: 'Header 名',
    valuePlaceholder: 'Header 值',
    keyLabel: '请求头名称',
    valueLabel: '请求头值',
    emptyText: '还没有请求头，点击“添加 Header”补充'
  },
  detailQuery: {
    rows: () => state.detailQueryParams,
    container: () => dom.detailQueryParams,
    keyPlaceholder: '参数名，如 id',
    valuePlaceholder: '参数值，如 {{id}}',
    keyLabel: '详情请求参数名',
    valueLabel: '详情请求参数值',
    emptyText: '还没有详情参数，点击“添加参数”补充'
  },
  detailHeader: {
    rows: () => state.detailHeaderParams,
    container: () => dom.detailHeaderParams,
    keyPlaceholder: 'Header 名',
    valuePlaceholder: 'Header 值',
    keyLabel: '详情请求头名称',
    valueLabel: '详情请求头值',
    emptyText: '还没有详情请求头，点击“添加 Header”补充'
  }
};

const COMMON_HEADERS = [
  'Accept',
  'Content-Type',
  'Authorization',
  'Cookie',
  'X-Requested-With',
  'User-Agent',
  'Referer',
  'Origin',
  'Cache-Control',
  'Accept-Language',
  'X-Token',
  'X-Auth-Token',
  'X-CSRF-Token'
];

const HEADER_VALUE_OPTIONS = {
  accept: [
    'application/json',
    '*/*',
    'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'application/xml',
    'text/plain'
  ],
  'content-type': [
    'application/json',
    'application/json;charset=UTF-8',
    'application/x-www-form-urlencoded',
    'application/x-www-form-urlencoded;charset=UTF-8',
    'text/plain;charset=UTF-8',
    'application/xml;charset=UTF-8',
    'multipart/form-data'
  ]
};

function getHeaderValueOptions(key) {
  const normalized = String(key || '').trim().toLowerCase();
  return HEADER_VALUE_OPTIONS[normalized] || [];
}

function closeComboMenus() {
  document.querySelectorAll('.combo-menu').forEach((menu) => {
    menu.hidden = true;
  });
  document.querySelectorAll('.combo-toggle[aria-expanded="true"]').forEach((button) => {
    button.setAttribute('aria-expanded', 'false');
  });
}

function renderComboMenu(menu, options, currentValue, onSelect) {
  menu.replaceChildren();
  for (const option of options) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'combo-option';
    button.textContent = option;
    button.title = option;
    if (String(currentValue || '').trim() === option) {
      button.classList.add('is-active');
    }
    button.addEventListener('click', () => {
      onSelect(option);
      closeComboMenus();
    });
    menu.appendChild(button);
  }
}

function createHeaderCombo(input, { title, getOptions, onSelect }) {
  const container = document.createElement('div');
  container.className = 'combo';

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'combo-toggle';
  toggle.textContent = '▾';
  toggle.title = title;
  toggle.setAttribute('aria-label', title);
  toggle.setAttribute('aria-expanded', 'false');

  const menu = document.createElement('div');
  menu.className = 'combo-menu';
  menu.hidden = true;

  toggle.addEventListener('click', (event) => {
    event.stopPropagation();
    const willOpen = menu.hidden;
    closeComboMenus();
    if (!willOpen) {
      return;
    }

    renderComboMenu(menu, getOptions(), input.value, (value) => {
      input.value = value;
      onSelect(value);
      input.focus();
    });
    menu.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
  });

  container.append(input, toggle, menu);
  return { container, toggle, menu };
}

function renderKvRows(kind) {
  const options = KV_KINDS[kind];
  const rows = options.rows();
  const container = options.container();
  const isHeader = kind === 'header' || kind === 'detailHeader';
  closeComboMenus();
  container.replaceChildren();

  if (!rows.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-rows';
    empty.textContent = options.emptyText;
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
    keyInput.placeholder = options.keyPlaceholder;
    keyInput.setAttribute('aria-label', options.keyLabel);
    keyInput.value = row.key;

    const valueInput = document.createElement('input');
    valueInput.type = 'text';
    valueInput.className = 'value-input';
    valueInput.spellcheck = false;
    valueInput.autocomplete = 'off';
    valueInput.placeholder = options.valuePlaceholder;
    valueInput.setAttribute('aria-label', options.valueLabel);
    valueInput.value = row.value;

    let keyControl = keyInput;
    let valueControl = valueInput;

    if (isHeader) {
      let refreshValueCombo = () => {};

      const keyCombo = createHeaderCombo(keyInput, {
        title: '选择常用 Header',
        getOptions: () => COMMON_HEADERS,
        onSelect: () => {
          row.key = keyInput.value;
          refreshValueCombo();
        }
      });

      const valueCombo = createHeaderCombo(valueInput, {
        title: '选择常用 Header 值',
        getOptions: () => getHeaderValueOptions(keyInput.value),
        onSelect: () => {
          row.value = valueInput.value;
        }
      });

      refreshValueCombo = () => {
        valueCombo.toggle.hidden = getHeaderValueOptions(keyInput.value).length === 0;
        valueCombo.menu.hidden = true;
      };
      refreshValueCombo();

      keyInput.addEventListener('input', () => {
        row.key = keyInput.value;
        refreshValueCombo();
      });
      keyControl = keyCombo.container;
      valueControl = valueCombo.container;
    } else {
      keyInput.addEventListener('input', () => {
        row.key = keyInput.value;
      });
    }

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

    rowElement.append(keyControl, valueControl, removeButton);
    container.appendChild(rowElement);
  });
}

function syncBodyState() {
  const disabled = ['GET', 'HEAD'].includes(dom.method.value);
  dom.body.disabled = disabled;
  dom.bodyBlock.classList.toggle('is-disabled', disabled);
  dom.body.placeholder = BODY_PLACEHOLDERS[dom.bodyType.value] || BODY_PLACEHOLDERS.json;
}

function syncDetailState() {
  dom.detailFields.hidden = !dom.detailEnabled.checked;
  const disabled = ['GET', 'HEAD'].includes(dom.detailMethod.value);
  dom.detailBody.disabled = disabled;
  dom.detailBodyBlock.classList.toggle('is-disabled', disabled);
  dom.detailBody.placeholder = DETAIL_BODY_PLACEHOLDERS[dom.detailBodyType.value] || DETAIL_BODY_PLACEHOLDERS.json;
}

function syncPaginationState() {
  dom.paginationFields.hidden = !dom.paginationEnabled.checked;
}

const DEFAULT_CONTENT_TYPES = {
  json: 'application/json',
  form: 'application/x-www-form-urlencoded',
  text: 'text/plain;charset=UTF-8'
};

const KNOWN_CONTENT_TYPE_PREFIXES = [
  'application/json',
  'application/x-www-form-urlencoded',
  'text/plain'
];

const BODY_PLACEHOLDERS = {
  json: '{"pageNo": 1, "pageSize": 20}',
  form: '{"pageNo": 1, "pageSize": 20}',
  text: '按原始文本发送'
};

const DETAIL_BODY_PLACEHOLDERS = {
  json: '{"id": "{{id}}"}',
  form: '{"id": "{{id}}"}',
  text: '按原始文本发送，可使用 {{id}}'
};

function syncBodyContentType(rows, bodyType) {
  const contentType = DEFAULT_CONTENT_TYPES[bodyType];
  if (!contentType) {
    return;
  }

  for (const row of rows) {
    if (String(row.key || '').trim().toLowerCase() !== 'content-type') {
      continue;
    }
    const current = String(row.value || '').trim().toLowerCase();
    if (KNOWN_CONTENT_TYPE_PREFIXES.some((prefix) => current.startsWith(prefix))) {
      row.value = contentType;
    }
  }
}

function populateForm(config) {
  const safeConfig = config || {};
  const pagination = safeConfig.pagination || {};
  const detail = safeConfig.detail || {};
  dom.pageUrl.value = safeConfig.pageUrl || '';
  dom.apiUrl.value = safeConfig.apiUrl || '';
  dom.method.value = safeConfig.method || 'GET';
  dom.body.value = safeConfig.body || '';
  dom.bodyType.value = safeConfig.bodyType || 'json';
  dom.paginationEnabled.checked = Boolean(pagination.enabled);
  dom.paginationTotalPath.value = pagination.totalPath || '';
  dom.paginationPageParam.value = pagination.pageParam || 'page';
  dom.paginationPageSizeParam.value = pagination.pageSizeParam || '';
  dom.paginationPageSize.value = pagination.pageSize || 10;
  dom.paginationStartPage.value = pagination.startPage == null ? 1 : pagination.startPage;
  dom.detailEnabled.checked = Boolean(detail.enabled);
  dom.detailListPath.value = detail.listPath || '';
  dom.detailIdField.value = detail.idField || 'id';
  dom.detailMethod.value = detail.method || 'GET';
  dom.detailApiUrl.value = detail.apiUrl || '';
  dom.detailBody.value = detail.body || '';
  dom.detailBodyType.value = detail.bodyType || 'json';
  dom.detailConcurrency.value = detail.concurrency || 2;
  dom.detailDelayMs.value = detail.delayMs == null ? 200 : detail.delayMs;
  dom.timeoutMs.value = safeConfig.timeoutMs || 30000;
  dom.waitAfterLoadMs.value = safeConfig.waitAfterLoadMs == null ? 800 : safeConfig.waitAfterLoadMs;
  dom.keepPageOpen.checked = Boolean(safeConfig.keepPageOpen);
  dom.outputDir.value = safeConfig.outputDir || 'data';
  dom.browserPath.value = safeConfig.browserPath || '';
  dom.browserProfileDir.value = safeConfig.browserProfileDir || '';
  dom.loginKeywords.value = Array.isArray(safeConfig.loginKeywords)
    ? safeConfig.loginKeywords.join(', ')
    : (safeConfig.loginKeywords || '');

  state.queryParams = rowsFromConfig(safeConfig.queryParams);
  state.headerParams = rowsFromConfig(safeConfig.headers);
  state.detailQueryParams = rowsFromConfig(detail.queryParams);
  state.detailHeaderParams = rowsFromConfig(detail.headers);

  renderKvRows('query');
  renderKvRows('header');
  renderKvRows('detailQuery');
  renderKvRows('detailHeader');
  syncBodyState();
  syncPaginationState();
  syncDetailState();
}

function setConfigDirty(dirty) {
  state.dirty = Boolean(dirty);
  dom.configDirtyBadge.hidden = !state.dirty;
}

function markConfigDirty() {
  if (!state.dirty) {
    setConfigDirty(true);
  }
}

function renderConfigManager() {
  const options = state.configs.map((entry) => {
    const option = document.createElement('option');
    option.value = entry.id;
    option.textContent = entry.name;
    return option;
  });
  dom.configSelect.replaceChildren(...options);

  const hasConfigs = state.configs.length > 0;
  if (hasConfigs) {
    dom.configSelect.value = state.activeConfigId;
  }

  dom.configSelect.disabled = state.configActionBusy || !hasConfigs;
  dom.newConfig.disabled = state.configActionBusy;
  dom.duplicateConfig.disabled = state.configActionBusy || !hasConfigs;
  dom.renameConfig.disabled = state.configActionBusy || !hasConfigs;
  dom.deleteConfig.disabled = state.configActionBusy || state.configs.length <= 1;
  dom.configDirtyBadge.hidden = !state.dirty;

  const activeSummary = state.configs.find((entry) => entry.id === state.activeConfigId) || null;
  if (!activeSummary) {
    dom.configMeta.textContent = hasConfigs ? '未选择配置' : '加载配置中...';
    dom.configMeta.title = '';
    return;
  }

  const features = activeSummary.pageUrl || activeSummary.apiUrl ? ['列表采集'] : ['空白配置'];
  if (activeSummary.paginationEnabled) {
    features.push('自动分页');
  }
  if (activeSummary.detailEnabled) {
    features.push('详情采集');
  }
  const metaParts = [features.join(' · ')];
  if (state.configUpdatedAt) {
    metaParts.push(`保存于 ${formatTime(state.configUpdatedAt)}`);
  }
  metaParts.push(`共 ${state.configs.length} 个配置`);
  dom.configMeta.textContent = metaParts.join(' · ');
  dom.configMeta.title = [activeSummary.method, activeSummary.apiUrl].filter(Boolean).join(' ');
}

function applyConfigState(data, options = {}) {
  const safeData = data || {};
  const populate = options.populate !== false;
  const preserveDirty = Boolean(options.preserveDirty);

  state.configs = Array.isArray(safeData.configs) ? safeData.configs : [];
  state.activeConfigId = safeData.activeId || safeData.configId || '';
  state.configName = safeData.configName || '';
  state.configUpdatedAt = safeData.updatedAt || '';
  if (safeData.configsPath) {
    state.configsPath = safeData.configsPath;
    dom.configsPath.textContent = state.configsPath;
    dom.configsPath.title = state.configsPath;
  }

  if (populate && safeData.config) {
    populateForm(safeData.config);
    setConfigDirty(false);
  } else if (!preserveDirty) {
    setConfigDirty(false);
  }
  renderConfigManager();
}

function confirmDiscardCurrentChanges(actionLabel) {
  if (!state.dirty) {
    return true;
  }
  return window.confirm(`当前配置有未保存修改，${actionLabel}后会丢失。确定继续吗？`);
}

function suggestCopyName(baseName) {
  const existing = new Set(state.configs.map((entry) => entry.name));
  const base = `${state.configName || baseName || '采集配置'} 副本`;
  if (!existing.has(base)) {
    return base;
  }
  let index = 2;
  while (existing.has(`${base} ${index}`)) {
    index += 1;
  }
  return `${base} ${index}`;
}

function setConfigDialogError(message) {
  dom.configDialogError.textContent = message || '';
  dom.configDialogError.hidden = !message;
}

function openConfigDialog(mode) {
  if (!['create', 'duplicate', 'rename'].includes(mode)) {
    return;
  }
  if (mode !== 'create' && !state.activeConfigId) {
    showToast('当前没有可操作的采集配置', 'error');
    return;
  }
  if (mode === 'create' && !confirmDiscardCurrentChanges('新建空白配置')) {
    return;
  }

  const titles = {
    create: ['新建采集配置', '创建一个空白配置，创建后会立即切换过去，并保留现有配置。', '创建配置'],
    duplicate: ['复制当前配置', '复制当前表单中的全部设置（包括尚未保存的修改）为新配置。', '复制配置'],
    rename: ['重命名当前配置', '只修改当前配置的名称，不会改变表单内容和保存状态。', '保存名称']
  };
  const [title, description, submitLabel] = titles[mode];

  state.configDialogMode = mode;
  dom.configDialogTitle.textContent = title;
  dom.configDialogDescription.textContent = description;
  dom.configDialogName.value = mode === 'duplicate'
    ? suggestCopyName()
    : mode === 'rename'
      ? state.configName
      : '';
  dom.configDialogSubmit.textContent = submitLabel;
  dom.configDialogSubmit.disabled = false;
  setConfigDialogError('');

  if (typeof dom.configDialog.showModal === 'function') {
    if (!dom.configDialog.open) {
      dom.configDialog.showModal();
    }
  } else {
    dom.configDialog.setAttribute('open', '');
  }

  window.setTimeout(() => {
    dom.configDialogName.focus();
    dom.configDialogName.select();
  }, 0);
}

function closeConfigDialog(force = false) {
  if (state.configActionBusy && !force) {
    return;
  }
  if (typeof dom.configDialog.close === 'function' && dom.configDialog.open) {
    dom.configDialog.close();
  } else {
    dom.configDialog.removeAttribute('open');
  }
  state.configDialogMode = null;
}

async function handleConfigDialogSubmit(event) {
  event.preventDefault();
  const mode = state.configDialogMode;
  if (!mode || state.configActionBusy) {
    return;
  }

  const name = dom.configDialogName.value.trim();
  if (!name) {
    setConfigDialogError('请填写配置名称');
    dom.configDialogName.focus();
    return;
  }
  if (name.length > 80) {
    setConfigDialogError('配置名称不能超过 80 个字符');
    dom.configDialogName.focus();
    return;
  }

  state.configActionBusy = true;
  dom.configDialogSubmit.disabled = true;
  dom.configDialogSubmit.textContent = '处理中...';
  setConfigDialogError('');

  try {
    let payload;
    if (mode === 'create') {
      payload = await apiRequest('/api/configs', {
        method: 'POST',
        body: JSON.stringify({ name })
      });
    } else if (mode === 'duplicate') {
      payload = await apiRequest('/api/configs', {
        method: 'POST',
        body: JSON.stringify({ name, config: collectConfig() })
      });
    } else {
      payload = await apiRequest(`/api/configs/${encodeURIComponent(state.activeConfigId)}`, {
        method: 'PUT',
        body: JSON.stringify({ name })
      });
    }

    closeConfigDialog(true);
    if (mode === 'rename') {
      applyConfigState(payload, { populate: false, preserveDirty: true });
      showToast(`配置已重命名为「${payload.configName}」`, 'success');
    } else {
      applyConfigState(payload, { populate: true });
      showToast(
        mode === 'create'
          ? `已创建并切换到配置「${payload.configName}」`
          : `已复制为配置「${payload.configName}」`,
        'success'
      );
      if (mode === 'create') {
        dom.pageUrl.focus();
      }
    }
  } catch (error) {
    setConfigDialogError(error.message);
    dom.configDialogName.focus();
  } finally {
    state.configActionBusy = false;
    dom.configDialogSubmit.disabled = false;
    dom.configDialogSubmit.textContent = {
      create: '创建配置',
      duplicate: '复制配置',
      rename: '保存名称'
    }[mode] || '确定';
    renderConfigManager();
  }
}

async function handleConfigSwitch() {
  const nextId = dom.configSelect.value;
  if (!nextId || nextId === state.activeConfigId || state.configActionBusy) {
    return;
  }
  if (!confirmDiscardCurrentChanges('切换配置')) {
    dom.configSelect.value = state.activeConfigId;
    return;
  }

  state.configActionBusy = true;
  renderConfigManager();
  try {
    const payload = await apiRequest(`/api/configs/${encodeURIComponent(nextId)}/activate`, {
      method: 'POST'
    });
    applyConfigState(payload, { populate: true });
    showToast(`已切换到配置「${payload.configName}」`, 'success');
  } catch (error) {
    dom.configSelect.value = state.activeConfigId;
    showToast(error.message, 'error');
  } finally {
    state.configActionBusy = false;
    renderConfigManager();
  }
}

async function handleDeleteConfig() {
  if (!state.activeConfigId || state.configs.length <= 1 || state.configActionBusy) {
    return;
  }

  const configName = state.configName || '当前配置';
  const dirtyNotice = state.dirty ? '当前未保存的修改也会一并丢失。' : '';
  const confirmed = window.confirm(`确定删除配置「${configName}」吗？${dirtyNotice}此操作不可撤销。`);
  if (!confirmed) {
    return;
  }

  state.configActionBusy = true;
  renderConfigManager();
  try {
    const payload = await apiRequest(`/api/configs/${encodeURIComponent(state.activeConfigId)}`, {
      method: 'DELETE'
    });
    applyConfigState(payload, { populate: true });
    showToast(`已删除配置「${configName}」`, 'success');
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    state.configActionBusy = false;
    renderConfigManager();
  }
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
  const concurrencyValue = dom.detailConcurrency.value === '' ? 2 : Number(dom.detailConcurrency.value);
  const delayValue = dom.detailDelayMs.value === '' ? 0 : Number(dom.detailDelayMs.value);
  const paginationPageSize = dom.paginationPageSize.value === '' ? 10 : Number(dom.paginationPageSize.value);
  const paginationStartPage = dom.paginationStartPage.value === '' ? 1 : Number(dom.paginationStartPage.value);

  return {
    pageUrl: dom.pageUrl.value.trim(),
    apiUrl: dom.apiUrl.value.trim(),
    method: dom.method.value,
    queryParams: pickRows(state.queryParams),
    headers: pickRows(state.headerParams),
    body: dom.body.value,
    bodyType: dom.bodyType.value,
    timeoutMs: Number(dom.timeoutMs.value) || 30000,
    waitAfterLoadMs: Math.max(0, Number(dom.waitAfterLoadMs.value) || 0),
    keepPageOpen: dom.keepPageOpen.checked,
    outputDir: dom.outputDir.value.trim() || 'data',
    browserPath: dom.browserPath.value.trim(),
    browserProfileDir: dom.browserProfileDir.value.trim(),
    loginKeywords: keywords.length ? keywords : ['login', '登录', '认证'],
    pagination: {
      enabled: dom.paginationEnabled.checked,
      totalPath: dom.paginationTotalPath.value.trim(),
      pageParam: dom.paginationPageParam.value.trim() || 'page',
      pageSizeParam: dom.paginationPageSizeParam.value.trim(),
      pageSize: paginationPageSize,
      startPage: paginationStartPage
    },
    detail: {
      enabled: dom.detailEnabled.checked,
      listPath: dom.detailListPath.value.trim(),
      idField: dom.detailIdField.value.trim() || 'id',
      apiUrl: dom.detailApiUrl.value.trim(),
      method: dom.detailMethod.value,
      queryParams: pickRows(state.detailQueryParams),
      headers: pickRows(state.detailHeaderParams),
      body: dom.detailBody.value,
      bodyType: dom.detailBodyType.value,
      concurrency: concurrencyValue,
      delayMs: delayValue
    }
  };
}

function validateBodyInput(body, bodyType, allowIdPlaceholder = false) {
  if (!body) {
    return '';
  }

  const trimmed = String(body).trim();
  const candidate = allowIdPlaceholder ? trimmed.split('{{id}}').join('0') : trimmed;

  if (bodyType === 'json') {
    try {
      JSON.parse(candidate);
      return '';
    } catch {
      if (candidate.includes('=')) {
        return '';
      }
      return '请求体无法转换为 JSON，请填写 JSON 对象或 a=1&b=2 表单';
    }
  }

  if (bodyType === 'form' && /^[\[{]/.test(candidate)) {
    try {
      JSON.parse(candidate);
    } catch {
      return '请求体 JSON 格式不正确，无法转换为表单';
    }
  }

  return '';
}

function hasClientPaginationTarget(config) {
  const pagination = config.pagination;
  const values = [config.apiUrl];
  for (const row of config.queryParams) {
    values.push(row.key, row.value);
  }
  for (const row of config.headers) {
    values.push(row.key, row.value);
  }
  if (!['GET', 'HEAD'].includes(config.method)) {
    values.push(config.body);
  }
  if (values.some((value) => String(value || '').includes('{{page}}'))) {
    return true;
  }

  if (config.queryParams.some((row) => String(row.key || '').trim() === pagination.pageParam)) {
    return true;
  }
  if (config.headers.some((row) => String(row.key || '').trim() === pagination.pageParam)) {
    return true;
  }

  try {
    const url = new URL(config.apiUrl, config.pageUrl);
    if (url.searchParams.has(pagination.pageParam)) {
      return true;
    }
  } catch {
    return false;
  }

  if (['GET', 'HEAD'].includes(config.method) || !String(config.body || '').trim()) {
    return false;
  }

  const candidate = String(config.body)
    .split('{{page}}').join('1')
    .split('{{pageSize}}').join(String(pagination.pageSize));

  try {
    if (config.bodyType === 'json') {
      const parsed = JSON.parse(candidate);
      return Boolean(
        parsed
        && typeof parsed === 'object'
        && !Array.isArray(parsed)
        && Object.prototype.hasOwnProperty.call(parsed, pagination.pageParam)
      );
    }
    if (config.bodyType === 'form') {
      if (/^[\[{]/.test(candidate.trim())) {
        const parsed = JSON.parse(candidate);
        if (Array.isArray(parsed)) {
          return parsed.some((item) => item && String(item.key || '').trim() === pagination.pageParam);
        }
        return Boolean(
          parsed
          && typeof parsed === 'object'
          && Object.prototype.hasOwnProperty.call(parsed, pagination.pageParam)
        );
      }
      return new URLSearchParams(candidate).has(pagination.pageParam);
    }
  } catch {
    if (config.bodyType === 'json' && candidate.includes('=')) {
      return new URLSearchParams(candidate).has(pagination.pageParam);
    }
    return false;
  }

  return false;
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

  if (config.pagination.enabled) {
    if (!config.pagination.totalPath) {
      dom.paginationTotalPath.focus();
      return '请填写分页总数路径，例如 total 或 data.total';
    }
    if (!config.pagination.pageParam) {
      dom.paginationPageParam.focus();
      return '请填写页码参数名';
    }
    if (!Number.isInteger(config.pagination.pageSize) || config.pagination.pageSize < 1 || config.pagination.pageSize > 10000) {
      dom.paginationPageSize.focus();
      return '每页条数需为 1 到 10000 之间的整数';
    }
    if (!Number.isInteger(config.pagination.startPage) || config.pagination.startPage < 0) {
      dom.paginationStartPage.focus();
      return '起始页需为不小于 0 的整数';
    }
  }

  if (!['GET', 'HEAD'].includes(config.method)) {
    const bodyCandidate = config.pagination.enabled
      ? String(config.body || '')
          .split('{{page}}').join('1')
          .split('{{pageSize}}').join(String(config.pagination.pageSize))
      : config.body;
    const bodyError = validateBodyInput(bodyCandidate, config.bodyType);
    if (bodyError) {
      dom.body.focus();
      return bodyError;
    }
  }

  if (config.pagination.enabled && !hasClientPaginationTarget(config)) {
    dom.paginationPageParam.focus();
    return '启用自动分页后，请在请求地址、参数、请求头或请求体中使用 {{page}} 占位符，或让页码参数名与请求字段名一致';
  }

  if (config.detail.enabled) {
    if (!config.detail.apiUrl) {
      dom.detailApiUrl.focus();
      return '请填写详情接口地址';
    }

    try {
      new URL(config.detail.apiUrl, config.pageUrl);
    } catch {
      dom.detailApiUrl.focus();
      return '详情接口地址格式不正确';
    }

    if (!Number.isFinite(config.detail.concurrency) || config.detail.concurrency < 1 || config.detail.concurrency > 10) {
      dom.detailConcurrency.focus();
      return '详情并发数需在 1 到 10 之间';
    }

    if (!Number.isFinite(config.detail.delayMs) || config.detail.delayMs < 0 || config.detail.delayMs > 60000) {
      dom.detailDelayMs.focus();
      return '详情请求间隔需在 0 到 60000 毫秒之间';
    }

    if (!['GET', 'HEAD'].includes(config.detail.method)) {
      const detailBodyError = validateBodyInput(config.detail.body, config.detail.bodyType, true);
      if (detailBodyError) {
        dom.detailBody.focus();
        return detailBodyError;
      }
    }

    const placeholderFields = [
      config.detail.apiUrl,
      ...config.detail.queryParams.flatMap((row) => [row.key, row.value]),
      ...config.detail.headers.flatMap((row) => [row.key, row.value]),
      ...(!['GET', 'HEAD'].includes(config.detail.method) ? [config.detail.body] : [])
    ];
    if (!placeholderFields.some((value) => String(value).includes('{{id}}'))) {
      dom.detailApiUrl.focus();
      return '详情请求中缺少 {{id}} 占位符，请将其写入接口地址、参数、请求头或请求体';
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
  dom.configsPath.textContent = data.configsPath || state.configsPath || '-';
  dom.configsPath.title = data.configsPath || state.configsPath || '';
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

function formatRequestPreview(request) {
  const headers = {};
  if (Array.isArray(request.headers)) {
    for (const item of request.headers) {
      if (item && item.key) {
        headers[item.key] = item.value == null ? '' : String(item.value);
      }
    }
  } else if (request.headers && typeof request.headers === 'object') {
    Object.assign(headers, request.headers);
  }

  return JSON.stringify({
    method: String(request.method || '').toUpperCase(),
    url: request.url || request.apiUrl || '',
    headers,
    body: request.body == null ? '' : String(request.body)
  }, null, 2);
}

function renderRequestDetails(request, openByDefault = false) {
  if (!request) {
    dom.requestDetails.hidden = true;
    dom.requestDetails.open = false;
    dom.requestPreview.textContent = '';
    return;
  }

  dom.requestPreview.textContent = formatRequestPreview(request);
  dom.requestDetails.hidden = false;
  dom.requestDetails.open = Boolean(openByDefault);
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
  renderRequestDetails(null);

  if (run.result) {
    const result = run.result;
    const response = result.response || {};
    const actualRequest = result.request || null;
    const metaItems = [
      ['HTTP 状态', `${response.status || '-'} ${response.statusText || ''}`.trim()],
      ['请求方法', actualRequest && actualRequest.method ? actualRequest.method : '-'],
      ['响应类型', response.contentType || '-'],
      ['请求耗时', formatDuration(result.durationMs)],
      ['实际请求地址', (actualRequest && actualRequest.url) || response.url || '-'],
      ['当前页面', result.page && result.page.title ? result.page.title : (result.page ? result.page.url : '-')],
      ['结果文件', result.outputFile || '-']
    ];

    if (result.pagination && result.pagination.enabled) {
      const pagination = result.pagination;
      metaItems.push([
        '自动分页',
        `总数 ${pagination.total} 条 · 每页 ${pagination.pageSize} 条 · 计算 ${pagination.totalPages} 页 · 实际请求 ${pagination.requestedPages} 次${pagination.itemCount == null ? '' : ` · 合并 ${pagination.itemCount} 条`}`
      ]);
    }

    if (result.detail && result.detail.enabled) {
      const detail = result.detail;
      metaItems.push([
        '详情采集',
        `共 ${detail.total} 条 · 成功 ${detail.succeeded} · 失败 ${detail.failed} · 跳过 ${detail.skipped}`
      ]);
      if (detail.failures && detail.failures.length) {
        metaItems.push([
          '详情失败示例',
          detail.failures
            .slice(0, 3)
            .map((item) => `#${item.index} ${item.id || '-'}: ${item.message}`)
            .join('；')
        ]);
      }
    }

    renderMeta(metaItems);
    renderRequestDetails(actualRequest, false);

    dom.resultPreview.classList.remove('empty');
    dom.resultPreview.textContent = formatResponsePreview(response);
    dom.downloadLink.href = result.downloadUrl || '#';
    dom.downloadLink.title = result.outputFile || '下载原始结果';
    dom.downloadLink.hidden = !result.downloadUrl;
    return;
  }

  if (run.error) {
    const error = run.error;
    const errorResponse = error.details && error.details.response ? error.details.response : null;
    const errorRequest = error.details && error.details.request ? error.details.request : null;
    const errorMeta = [
      ['错误码', error.code || 'CRAWL_FAILED'],
      ['请求方法', errorRequest && errorRequest.method ? errorRequest.method : '-'],
      ['实际请求地址', (errorRequest && errorRequest.url) || (errorResponse && errorResponse.url) || '-'],
      ['任务耗时', formatDuration(run.durationMs)],
      ['失败时间', formatTime(run.finishedAt)]
    ];
    if (error.details && error.details.pageNumber != null) {
      errorMeta.splice(1, 0, [
        '失败页码',
        `${error.details.pageNumber}${error.details.totalPages ? ` / ${error.details.totalPages}` : ''}`
      ]);
    }
    renderMeta(errorMeta);

    if (error.code === 'AUTH_REQUIRED') {
      dom.authAlert.hidden = false;
      dom.authAlertText.textContent = error.message || '登录态已失效，请重新完成证书登录后再执行。';
    }

    renderRequestDetails(errorRequest, Boolean(errorRequest));
    const preview = errorResponse
      ? formatResponsePreview(errorResponse)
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
  if (state.saving || state.configActionBusy) {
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
    const payload = await apiRequest('/api/config', {
      method: 'PUT',
      body: JSON.stringify(config)
    });
    applyConfigState(payload, { populate: false });
    if (!silent) {
      showToast(`配置「${payload.configName}」已保存`, 'success');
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
  if (state.starting || state.runActive || state.configActionBusy) {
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
    state.configUpdatedAt = new Date().toISOString();
    setConfigDirty(false);
    renderConfigManager();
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
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.combo')) {
      closeComboMenus();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeComboMenus();
    }
  });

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

  dom.addDetailQueryParam.addEventListener('click', () => {
    state.detailQueryParams.push({ key: '', value: '' });
    renderKvRows('detailQuery');
    const inputs = dom.detailQueryParams.querySelectorAll('.key-input');
    if (inputs.length) {
      inputs[inputs.length - 1].focus();
    }
  });

  dom.addDetailHeaderParam.addEventListener('click', () => {
    state.detailHeaderParams.push({ key: '', value: '' });
    renderKvRows('detailHeader');
    const inputs = dom.detailHeaderParams.querySelectorAll('.key-input');
    if (inputs.length) {
      inputs[inputs.length - 1].focus();
    }
  });

  dom.copyListHeaders.addEventListener('click', () => {
    if (!state.headerParams.length) {
      showToast('列表请求头为空，无需复制', 'info');
      return;
    }

    const existingKeys = new Set(
      state.detailHeaderParams
        .map((row) => String(row.key || '').trim().toLowerCase())
        .filter(Boolean)
    );
    let copied = 0;
    for (const row of state.headerParams) {
      const key = String(row.key || '').trim();
      if (!key || existingKeys.has(key.toLowerCase())) {
        continue;
      }
      state.detailHeaderParams.push({ key, value: String(row.value || '') });
      existingKeys.add(key.toLowerCase());
      copied += 1;
    }
    renderKvRows('detailHeader');
    showToast(copied ? `已复制 ${copied} 个列表请求头` : '详情请求头已包含同名 Header', copied ? 'success' : 'info');
  });

  dom.method.addEventListener('change', syncBodyState);
  dom.bodyType.addEventListener('change', () => {
    syncBodyContentType(state.headerParams, dom.bodyType.value);
    renderKvRows('header');
    syncBodyState();
  });
  dom.detailEnabled.addEventListener('change', syncDetailState);
  dom.paginationEnabled.addEventListener('change', syncPaginationState);
  dom.detailMethod.addEventListener('change', syncDetailState);
  dom.detailBodyType.addEventListener('change', () => {
    syncBodyContentType(state.detailHeaderParams, dom.detailBodyType.value);
    renderKvRows('detailHeader');
    syncDetailState();
  });
  dom.configSelect.addEventListener('change', handleConfigSwitch);
  dom.newConfig.addEventListener('click', () => openConfigDialog('create'));
  dom.duplicateConfig.addEventListener('click', () => openConfigDialog('duplicate'));
  dom.renameConfig.addEventListener('click', () => openConfigDialog('rename'));
  dom.deleteConfig.addEventListener('click', handleDeleteConfig);
  dom.configDialogForm.addEventListener('submit', handleConfigDialogSubmit);
  dom.configDialogClose.addEventListener('click', () => closeConfigDialog());
  dom.configDialogCancel.addEventListener('click', () => closeConfigDialog());
  dom.configDialog.addEventListener('cancel', (event) => {
    if (state.configActionBusy) {
      event.preventDefault();
      return;
    }
    state.configDialogMode = null;
  });
  dom.configDialog.addEventListener('click', (event) => {
    if (event.target === dom.configDialog) {
      closeConfigDialog();
    }
  });
  dom.configDialogName.addEventListener('input', () => setConfigDialogError(''));
  dom.form.addEventListener('input', markConfigDirty);
  dom.form.addEventListener('change', markConfigDirty);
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
  renderKvRows('detailQuery');
  renderKvRows('detailHeader');
  syncDetailState();
  syncPaginationState();
  setRunActive(false);
  syncBrowserButtons();
  renderConfigManager();

  try {
    const [statusData, configData] = await Promise.all([
      apiRequest('/api/status'),
      apiRequest('/api/config')
    ]);
    renderStatus(statusData);
    applyConfigState(configData, { populate: true });
  } catch (error) {
    showToast(error.message, 'error');
  }

  await loadLatestRun();
}

init();
