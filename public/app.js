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
  configType: 'api',
  dirty: false,
  configActionBusy: false,
  configDialogMode: null,
  htmlDebug: {
    stage: 'list',
    debugId: null,
    html: '',
    busy: false,
    drafts: { list: null, detail: null }
  }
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
  configTypeBadge: document.getElementById('configTypeBadge'),
  configDirtyBadge: document.getElementById('configDirtyBadge'),
  configMeta: document.getElementById('configMeta'),
  configPanelTitle: document.getElementById('configPanelTitle'),
  configPanelDescription: document.getElementById('configPanelDescription'),
  newConfig: document.getElementById('newConfig'),
  duplicateConfig: document.getElementById('duplicateConfig'),
  renameConfig: document.getElementById('renameConfig'),
  deleteConfig: document.getElementById('deleteConfig'),
  configDialog: document.getElementById('configDialog'),
  configDialogForm: document.getElementById('configDialogForm'),
  configDialogTitle: document.getElementById('configDialogTitle'),
  configDialogDescription: document.getElementById('configDialogDescription'),
  configDialogTypeField: document.getElementById('configDialogTypeField'),
  configDialogTypeInputs: Array.from(document.querySelectorAll('input[name="configDialogType"]')),
  configDialogTypeHint: document.getElementById('configDialogTypeHint'),
  configDialogName: document.getElementById('configDialogName'),
  configDialogError: document.getElementById('configDialogError'),
  configDialogClose: document.getElementById('configDialogClose'),
  configDialogCancel: document.getElementById('configDialogCancel'),
  configDialogSubmit: document.getElementById('configDialogSubmit'),
  form: document.getElementById('configForm'),
  pageUrl: document.getElementById('pageUrl'),
  pageUrlHint: document.getElementById('pageUrlHint'),
  apiUrl: document.getElementById('apiUrl'),
  apiUrlLabel: document.getElementById('apiUrlLabel'),
  apiUrlHint: document.getElementById('apiUrlHint'),
  method: document.getElementById('method'),
  queryParamsLabel: document.getElementById('queryParamsLabel'),
  queryParamsHint: document.getElementById('queryParamsHint'),
  queryParams: document.getElementById('queryParams'),
  headersLabel: document.getElementById('headersLabel'),
  headersHint: document.getElementById('headersHint'),
  headerParams: document.getElementById('headerParams'),
  addQueryParam: document.getElementById('addQueryParam'),
  addHeaderParam: document.getElementById('addHeaderParam'),
  bodyBlock: document.getElementById('bodyBlock'),
  bodyLabel: document.getElementById('bodyLabel'),
  bodyHint: document.getElementById('bodyHint'),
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
  htmlScriptSection: document.getElementById('htmlScriptSection'),
  htmlListScript: document.getElementById('htmlListScript'),
  htmlSaveRaw: document.getElementById('htmlSaveRaw'),
  htmlRenderEnabled: document.getElementById('htmlRenderEnabled'),
  htmlRenderFields: document.getElementById('htmlRenderFields'),
  htmlRenderStableMs: document.getElementById('htmlRenderStableMs'),
  htmlRenderTimeoutMs: document.getElementById('htmlRenderTimeoutMs'),
  htmlRenderPollMs: document.getElementById('htmlRenderPollMs'),
  htmlRenderSelector: document.getElementById('htmlRenderSelector'),
  htmlRenderDetailSelector: document.getElementById('htmlRenderDetailSelector'),
  htmlPaginationSection: document.getElementById('htmlPaginationSection'),
  htmlPaginationEnabled: document.getElementById('htmlPaginationEnabled'),
  htmlPaginationFields: document.getElementById('htmlPaginationFields'),
  htmlPaginationMode: document.getElementById('htmlPaginationMode'),
  htmlPageParamField: document.getElementById('htmlPageParamField'),
  htmlPageParam: document.getElementById('htmlPageParam'),
  htmlStartPageField: document.getElementById('htmlStartPageField'),
  htmlStartPage: document.getElementById('htmlStartPage'),
  htmlMaxPages: document.getElementById('htmlMaxPages'),
  htmlIntervalMs: document.getElementById('htmlIntervalMs'),
  htmlDetailSection: document.getElementById('htmlDetailSection'),
  htmlDetailEnabled: document.getElementById('htmlDetailEnabled'),
  htmlDetailFields: document.getElementById('htmlDetailFields'),
  htmlDetailUrlField: document.getElementById('htmlDetailUrlField'),
  htmlDetailIdField: document.getElementById('htmlDetailIdField'),
  htmlDetailUrlTemplate: document.getElementById('htmlDetailUrlTemplate'),
  htmlDetailScript: document.getElementById('htmlDetailScript'),
  htmlDetailConcurrency: document.getElementById('htmlDetailConcurrency'),
  htmlDetailAttachmentsEnabled: document.getElementById('htmlDetailAttachmentsEnabled'),
  htmlDetailAttachmentsFields: document.getElementById('htmlDetailAttachmentsFields'),
  htmlDetailAttachmentsField: document.getElementById('htmlDetailAttachmentsField'),
  htmlDetailAttachmentsDir: document.getElementById('htmlDetailAttachmentsDir'),
  htmlDetailAttachmentsMaxSizeMb: document.getElementById('htmlDetailAttachmentsMaxSizeMb'),
  openHtmlDebug: document.getElementById('openHtmlDebug'),
  htmlDebugDialog: document.getElementById('htmlDebugDialog'),
  htmlDebugClose: document.getElementById('htmlDebugClose'),
  htmlDebugStage: document.getElementById('htmlDebugStage'),
  htmlDebugUrlField: document.getElementById('htmlDebugUrlField'),
  htmlDebugUrl: document.getElementById('htmlDebugUrl'),
  htmlDebugCapture: document.getElementById('htmlDebugCapture'),
  htmlDebugStatus: document.getElementById('htmlDebugStatus'),
  htmlDebugMeta: document.getElementById('htmlDebugMeta'),
  htmlDebugCopy: document.getElementById('htmlDebugCopy'),
  htmlDebugSource: document.getElementById('htmlDebugSource'),
  htmlDebugScriptTitle: document.getElementById('htmlDebugScriptTitle'),
  htmlDebugApply: document.getElementById('htmlDebugApply'),
  htmlDebugRun: document.getElementById('htmlDebugRun'),
  htmlDebugScript: document.getElementById('htmlDebugScript'),
  htmlDebugError: document.getElementById('htmlDebugError'),
  htmlDebugResult: document.getElementById('htmlDebugResult'),
  timeoutMs: document.getElementById('timeoutMs'),
  waitAfterLoadMs: document.getElementById('waitAfterLoadMs'),
  keepPageOpen: document.getElementById('keepPageOpen'),
  outputDir: document.getElementById('outputDir'),
  loginKeywords: document.getElementById('loginKeywords'),
  browserPath: document.getElementById('browserPath'),
  browserProfileDir: document.getElementById('browserProfileDir'),
  saveConfig: document.getElementById('saveConfig'),
  startCrawl: document.getElementById('startCrawl'),
  actionHint: document.getElementById('actionHint'),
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

function syncHtmlPaginationState() {
  dom.htmlPaginationFields.hidden = !dom.htmlPaginationEnabled.checked;
  const templateMode = dom.htmlPaginationMode.value === 'template';
  dom.htmlPageParamField.hidden = !templateMode;
  dom.htmlStartPageField.hidden = !templateMode;
}

function syncHtmlDetailState() {
  dom.htmlDetailFields.hidden = !dom.htmlDetailEnabled.checked;
  dom.htmlDetailAttachmentsFields.hidden = !dom.htmlDetailAttachmentsEnabled.checked;
}

function syncHtmlDetailAttachmentsState() {
  dom.htmlDetailAttachmentsFields.hidden = !dom.htmlDetailAttachmentsEnabled.checked;
}

function syncHtmlRenderState() {
  dom.htmlRenderFields.hidden = !dom.htmlRenderEnabled.checked;
}

function configTypeLabel(type) {
  return type === 'html' ? 'HTML 页面采集' : '接口采集';
}

function syncConfigTypeUI() {
  const isHtml = state.configType === 'html';
  document.querySelectorAll('.api-only').forEach((element) => {
    element.hidden = isHtml;
  });
  document.querySelectorAll('.html-only').forEach((element) => {
    element.hidden = !isHtml;
  });

  dom.configPanelTitle.textContent = isHtml ? 'HTML 页面采集配置' : '接口采集配置';
  dom.configPanelDescription.textContent = isHtml
    ? '先进入已登录的会话页面，再抓取完整 HTML 并自动结构化，配合人工 JS 脚本提取列表和详情。支持自动分页与统一爬取间隔，Cookie 由浏览器自动携带。'
    : '先进入已登录的会话页面，再在页面上下文中请求接口。开启自动分页后，会按响应总数自动请求全部页码；开启详情采集后，会按列表中的 ID 逐条请求详情接口。Cookie 会由浏览器自动携带。';
  dom.pageUrlHint.textContent = isHtml
    ? '用这个页面确认登录态，并作为相对列表页面和详情地址的基准。'
    : '用这个页面确认登录态，并作为相对接口地址的基准。';
  dom.apiUrlLabel.textContent = isHtml ? '列表页面 URL' : '请求接口地址';
  dom.apiUrl.placeholder = isHtml
    ? '/list?page=1 或 https://内网系统地址/list'
    : '/api/list 或 https://内网系统地址/api/list';
  dom.apiUrlHint.textContent = isHtml
    ? '支持相对路径和同源绝对地址，将抓取完整 HTML 后交给结构化解析与自定义脚本。'
    : '支持相对路径和同源绝对地址；跨域接口可能被浏览器 CORS 策略拦截。';
  dom.queryParamsLabel.textContent = isHtml ? '列表页面参数' : '请求参数';
  dom.queryParamsHint.textContent = isHtml
    ? '按顺序拼接到列表页面 URL 的 query string，适合筛选条件和页码参数。'
    : '按顺序拼接到 URL 的 query string，适合 GET 查询条件或分页参数。';
  dom.headersLabel.textContent = isHtml ? '列表请求头' : '请求头';
  dom.headersHint.textContent = isHtml
    ? 'HTML 列表页和详情页请求都会使用这里的请求头；Cookie 由浏览器自动携带，可点击 ▾ 选择或手动输入。'
    : '点击输入框右侧 ▾ 选择常见 Header 或常见值，也可以直接手动输入任意内容。';
  dom.bodyLabel.textContent = isHtml ? '列表页面请求体' : '请求体';
  dom.bodyHint.textContent = isHtml
    ? '非 GET / HEAD 生效；抓取 HTML 时按所选格式转换并补全 Content-Type；已配置 Content-Type 时以请求头为准。'
    : '可直接输入 JSON 或 a=1&b=2，发送时会按所选格式自动转换并补全对应 Content-Type；已配置 Content-Type 时以请求头为准。Accept 表示期望的响应格式，与请求体格式无强制关系。';
  dom.actionHint.textContent = isHtml
    ? '先点击右上角“一键启动 CDP”并完成人工证书登录，再开始抓取 HTML 页面。'
    : '先点击右上角“一键启动 CDP”并完成人工证书登录，再开始请求接口。';

  syncBodyState();
  syncPaginationState();
  syncDetailState();
  syncHtmlPaginationState();
  syncHtmlDetailState();
  syncHtmlRenderState();
  setRunActive(state.runActive);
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
  const html = safeConfig.html || {};
  const htmlPagination = html.pagination || {};
  const htmlDetail = html.detail || {};
  state.configType = safeConfig.type === 'html' ? 'html' : 'api';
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
  dom.htmlListScript.value = html.listScript || '';
  dom.htmlSaveRaw.checked = Boolean(html.saveRaw);
  const htmlRender = html.render || {};
  dom.htmlRenderEnabled.checked = Boolean(htmlRender.enabled);
  dom.htmlRenderStableMs.value = htmlRender.stableMs == null ? 800 : htmlRender.stableMs;
  dom.htmlRenderTimeoutMs.value = htmlRender.timeoutMs == null ? 15000 : htmlRender.timeoutMs;
  dom.htmlRenderPollMs.value = htmlRender.pollMs == null ? 200 : htmlRender.pollMs;
  dom.htmlRenderSelector.value = htmlRender.selector || '';
  dom.htmlRenderDetailSelector.value = htmlRender.detailSelector || '';
  dom.htmlPaginationEnabled.checked = Boolean(htmlPagination.enabled);
  dom.htmlPaginationMode.value = htmlPagination.mode === 'template' ? 'template' : 'auto';
  dom.htmlPageParam.value = htmlPagination.pageParam || 'page';
  dom.htmlStartPage.value = htmlPagination.startPage == null ? 1 : htmlPagination.startPage;
  dom.htmlMaxPages.value = htmlPagination.maxPages || 20;
  dom.htmlIntervalMs.value = html.intervalMs == null ? 1000 : html.intervalMs;
  dom.htmlDetailEnabled.checked = Boolean(htmlDetail.enabled);
  dom.htmlDetailUrlField.value = htmlDetail.urlField || 'detailUrl';
  dom.htmlDetailIdField.value = htmlDetail.idField || 'id';
  dom.htmlDetailUrlTemplate.value = htmlDetail.urlTemplate || '';
  dom.htmlDetailScript.value = htmlDetail.script || '';
  dom.htmlDetailConcurrency.value = htmlDetail.concurrency || 1;
  const htmlDetailAttachments = htmlDetail.attachments || {};
  dom.htmlDetailAttachmentsEnabled.checked = Boolean(htmlDetailAttachments.enabled);
  dom.htmlDetailAttachmentsField.value = htmlDetailAttachments.field || 'attachments';
  dom.htmlDetailAttachmentsDir.value = htmlDetailAttachments.dir || 'attachments';
  dom.htmlDetailAttachmentsMaxSizeMb.value = htmlDetailAttachments.maxSizeMb == null ? 50 : htmlDetailAttachments.maxSizeMb;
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
  syncConfigTypeUI();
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
    dom.configTypeBadge.textContent = configTypeLabel(state.configType);
    dom.configTypeBadge.className = `badge config-type-badge ${state.configType === 'html' ? 'badge-html' : 'badge-info'}`;
    return;
  }

  const type = activeSummary.type === 'html' ? 'html' : 'api';
  dom.configTypeBadge.textContent = type === 'html' ? 'HTML 采集' : '接口采集';
  dom.configTypeBadge.className = `badge config-type-badge ${type === 'html' ? 'badge-html' : 'badge-info'}`;

  const features = [configTypeLabel(type)];
  features.push(activeSummary.pageUrl || activeSummary.apiUrl ? (type === 'html' ? 'HTML 抓取' : '列表采集') : '空白配置');
  if (activeSummary.paginationEnabled) {
    features.push('自动分页');
  }
  if (activeSummary.renderEnabled) {
    features.push('渲染抓取');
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
  const activeSummary = state.configs.find((entry) => entry.id === state.activeConfigId) || null;
  const nextType = safeData.config && safeData.config.type
    ? safeData.config.type
    : activeSummary && activeSummary.type;
  if (nextType === 'html' || nextType === 'api') {
    state.configType = nextType;
  }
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
  if (!populate) {
    syncConfigTypeUI();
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
    create: ['新建采集配置', '先选择配置类型，再创建空白配置。创建后会立即切换过去，并保留现有配置。', '创建配置'],
    duplicate: ['复制当前配置', '复制当前表单中的全部设置（包括尚未保存的修改）为新配置。', '复制配置'],
    rename: ['重命名当前配置', '只修改当前配置的名称，不会改变表单内容和保存状态。', '保存名称']
  };
  const [title, description, submitLabel] = titles[mode];

  state.configDialogMode = mode;
  dom.configDialogTitle.textContent = title;
  dom.configDialogDescription.textContent = description;
  dom.configDialogTypeField.hidden = mode === 'rename';
  const selectedType = mode === 'create' ? 'api' : state.configType;
  dom.configDialogTypeInputs.forEach((input) => {
    input.checked = input.value === selectedType;
    input.disabled = mode !== 'create';
  });
  updateConfigDialogTypeHint();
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

function getDialogConfigType() {
  const checked = dom.configDialogTypeInputs.find((input) => input.checked);
  return checked && checked.value === 'html' ? 'html' : 'api';
}

function updateConfigDialogTypeHint() {
  if (state.configDialogMode !== 'create') {
    dom.configDialogTypeHint.textContent = '配置类型创建后不可修改，复制或重命名会保留原类型。';
    return;
  }
  const selectedType = getDialogConfigType();
  dom.configDialogTypeHint.textContent = selectedType === 'html'
    ? '将创建 HTML 页面采集配置：抓取完整 HTML、结构化、JS 解析脚本、自动分页、爬取间隔和详情页抓取。创建后不可修改类型。'
    : '将创建接口采集配置：请求接口、按总数自动分页和详情采集。创建后不可修改类型。';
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
      const configType = getDialogConfigType();
      payload = await apiRequest('/api/configs', {
        method: 'POST',
        body: JSON.stringify({ name, type: configType })
      });
    } else if (mode === 'duplicate') {
      payload = await apiRequest('/api/configs', {
        method: 'POST',
        body: JSON.stringify({ name, type: state.configType, config: collectConfig() })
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
  const htmlIntervalMs = dom.htmlIntervalMs.value === '' ? 0 : Number(dom.htmlIntervalMs.value);
  const htmlStartPage = dom.htmlStartPage.value === '' ? 1 : Number(dom.htmlStartPage.value);
  const htmlMaxPages = dom.htmlMaxPages.value === '' ? 20 : Number(dom.htmlMaxPages.value);
  const htmlDetailConcurrency = dom.htmlDetailConcurrency.value === '' ? 1 : Number(dom.htmlDetailConcurrency.value);

  return {
    type: state.configType,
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
    },
    html: {
      intervalMs: htmlIntervalMs,
      listScript: dom.htmlListScript.value,
      saveRaw: dom.htmlSaveRaw.checked,
      render: {
        enabled: dom.htmlRenderEnabled.checked,
        selector: dom.htmlRenderSelector.value.trim(),
        detailSelector: dom.htmlRenderDetailSelector.value.trim(),
        stableMs: dom.htmlRenderStableMs.value === '' ? 800 : Number(dom.htmlRenderStableMs.value),
        timeoutMs: dom.htmlRenderTimeoutMs.value === '' ? 15000 : Number(dom.htmlRenderTimeoutMs.value),
        pollMs: dom.htmlRenderPollMs.value === '' ? 200 : Number(dom.htmlRenderPollMs.value)
      },
      pagination: {
        enabled: dom.htmlPaginationEnabled.checked,
        mode: dom.htmlPaginationMode.value === 'template' ? 'template' : 'auto',
        pageParam: dom.htmlPageParam.value.trim() || 'page',
        startPage: htmlStartPage,
        maxPages: htmlMaxPages
      },
      detail: {
        enabled: dom.htmlDetailEnabled.checked,
        urlField: dom.htmlDetailUrlField.value.trim() || 'detailUrl',
        urlTemplate: dom.htmlDetailUrlTemplate.value.trim(),
        idField: dom.htmlDetailIdField.value.trim() || 'id',
        script: dom.htmlDetailScript.value,
        concurrency: htmlDetailConcurrency,
        attachments: {
          enabled: dom.htmlDetailAttachmentsEnabled.checked,
          field: dom.htmlDetailAttachmentsField.value.trim() || 'attachments',
          dir: dom.htmlDetailAttachmentsDir.value.trim() || 'attachments',
          maxSizeMb: dom.htmlDetailAttachmentsMaxSizeMb.value === ''
            ? 50
            : Number(dom.htmlDetailAttachmentsMaxSizeMb.value)
        }
      }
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

function validateClientParserScript(script, label) {
  const trimmed = String(script || '').trim().replace(/;+\s*$/, '');
  if (!trimmed) {
    return '';
  }

  try {
    new Function('ctx', `return (\n${trimmed}\n);`);
  } catch (error) {
    const cspBlocked = error && (
      error.name === 'EvalError'
      || /unsafe-eval|Content Security Policy/i.test(String(error.message || ''))
    );
    if (cspBlocked) {
      return '';
    }
    return `${label}需为合法的函数表达式，例如 (ctx) => ({ items: [] })`;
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

function validateClientHtmlConfig(config) {
  if (!config.apiUrl) {
    dom.apiUrl.focus();
    return '请填写列表页面 URL';
  }

  try {
    new URL(config.apiUrl, config.pageUrl);
  } catch {
    dom.apiUrl.focus();
    return '列表页面 URL 格式不正确';
  }

  const html = config.html || {};
  const listScriptError = validateClientParserScript(html.listScript, '列表解析脚本');
  if (listScriptError) {
    dom.htmlListScript.focus();
    return listScriptError;
  }

  if (!Number.isFinite(html.intervalMs) || html.intervalMs < 0 || html.intervalMs > 60000) {
    dom.htmlIntervalMs.focus();
    return '爬取间隔需在 0 到 60000 毫秒之间';
  }

  const pagination = html.pagination || {};
  const templateMode = Boolean(pagination.enabled && pagination.mode === 'template');
  if (!['GET', 'HEAD'].includes(config.method)) {
    const bodyCandidate = templateMode
      ? String(config.body || '')
          .split('{{page}}').join(String(pagination.startPage))
          .split('{{pageSize}}').join('1')
      : config.body;
    const bodyError = validateBodyInput(bodyCandidate, config.bodyType);
    if (bodyError) {
      dom.body.focus();
      return bodyError;
    }
  }

  if (pagination.enabled) {
    if (!Number.isInteger(pagination.maxPages) || pagination.maxPages < 1 || pagination.maxPages > 1000) {
      dom.htmlMaxPages.focus();
      return '最大页数需为 1 到 1000 之间的整数';
    }
    if (templateMode) {
      if (!pagination.pageParam) {
        dom.htmlPageParam.focus();
        return '请填写页码参数名';
      }
      if (!Number.isInteger(pagination.startPage) || pagination.startPage < 0) {
        dom.htmlStartPage.focus();
        return '起始页需为不小于 0 的整数';
      }
      const templateTargetConfig = {
        ...config,
        pagination: {
          enabled: true,
          pageParam: pagination.pageParam,
          pageSizeParam: '',
          pageSize: 1,
          startPage: pagination.startPage
        }
      };
      if (!hasClientPaginationTarget(templateTargetConfig)) {
        dom.htmlPageParam.focus();
        return 'HTML 页码模板分页需要在列表页面 URL、参数、请求头或请求体中使用 {{page}} 占位符，或让页码参数名与请求字段名一致';
      }
    }
  }

  const detail = html.detail || {};
  if (detail.enabled) {
    if (!Number.isInteger(detail.concurrency) || detail.concurrency < 1 || detail.concurrency > 10) {
      dom.htmlDetailConcurrency.focus();
      return '详情并发数需为 1 到 10 之间的整数';
    }

    const detailScriptError = validateClientParserScript(detail.script, '详情解析脚本');
    if (detailScriptError) {
      dom.htmlDetailScript.focus();
      return detailScriptError;
    }

    if (detail.urlTemplate) {
      if (!String(detail.urlTemplate).includes('{{id}}')) {
        dom.htmlDetailUrlTemplate.focus();
        return '详情 URL 模板中缺少 {{id}} 占位符';
      }
      try {
        const listBaseUrl = new URL(config.apiUrl, config.pageUrl).toString();
        new URL(String(detail.urlTemplate).split('{{id}}').join('0'), listBaseUrl);
      } catch {
        dom.htmlDetailUrlTemplate.focus();
        return '详情 URL 模板格式不正确';
      }
    } else if (!detail.urlField) {
      dom.htmlDetailUrlField.focus();
      return '请填写详情 URL 字段，或设置包含 {{id}} 的详情 URL 模板';
    }
  }

  return '';
}

function validateClientApiConfig(config) {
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

  if (config.type === 'html') {
    return validateClientHtmlConfig(config);
  }
  return validateClientApiConfig(config);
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
  dom.startCrawl.textContent = state.starting
    ? '提交中...'
    : active
      ? '任务执行中...'
      : state.configType === 'html'
        ? '开始抓取 HTML'
        : '开始请求接口';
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
    const isHtml = result.configType === 'html';
    const response = result.response || {};
    const actualRequest = result.request || null;
    const metaItems = [
      ['配置类型', isHtml ? 'HTML 页面采集' : '接口采集'],
      ['HTTP 状态', `${response.status || '-'} ${response.statusText || ''}`.trim()],
      ['请求方法', actualRequest && actualRequest.method ? actualRequest.method : '-'],
      ['响应类型', response.contentType || '-'],
      ['请求耗时', formatDuration(result.durationMs)],
      ['实际请求地址', (actualRequest && actualRequest.url) || response.url || '-'],
      ['当前页面', result.page && result.page.title ? result.page.title : (result.page ? result.page.url : '-')],
      ['结果文件', result.outputFile || '-']
    ];

    if (isHtml && result.listCount != null) {
      metaItems.push(['HTML 列表', `共 ${result.listCount} 条`]);
    }

    if (result.pagination && result.pagination.enabled) {
      const pagination = result.pagination;
      if (isHtml || pagination.mode) {
        const stopReasonLabels = {
          completed: '已完成',
          'max-pages': '达到最大页数',
          'total-pages': '达到总页数',
          'script-stop': '脚本停止',
          'no-next': '无下一页',
          duplicate: '下一页重复',
          disabled: '未启用'
        };
        const parts = [
          pagination.mode === 'template' ? '页码模板' : '自动识别下一页',
          `实际请求 ${pagination.requestedPages} 页`
        ];
        if (pagination.itemCount != null) {
          parts.push(`合并 ${pagination.itemCount} 条`);
        }
        if (pagination.totalPages != null) {
          parts.push(`总页数 ${pagination.totalPages}`);
        }
        if (pagination.stopReason) {
          parts.push(stopReasonLabels[pagination.stopReason] || pagination.stopReason);
        }
        metaItems.push(['HTML 分页', parts.join(' · ')]);
      } else {
        metaItems.push([
          '自动分页',
          `总数 ${pagination.total} 条 · 每页 ${pagination.pageSize} 条 · 计算 ${pagination.totalPages} 页 · 实际请求 ${pagination.requestedPages} 次${pagination.itemCount == null ? '' : ` · 合并 ${pagination.itemCount} 条`}`
        ]);
      }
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
    dom.downloadLink.textContent = result.downloadKind === 'zip' ? '下载结果包（ZIP）' : '下载原始结果';
    dom.downloadLink.hidden = !result.downloadUrl;
    return;
  }

  if (run.error) {
    const error = run.error;
    const errorResponse = error.details && error.details.response ? error.details.response : null;
    const errorRequest = error.details && error.details.request ? error.details.request : null;
    const errorMeta = [
      ['错误码', error.code || 'CRAWL_FAILED'],
      ['错误信息', error.message || '-'],
      ['请求方法', errorRequest && errorRequest.method ? errorRequest.method : '-'],
      ['实际请求地址', (errorRequest && errorRequest.url) || (errorResponse && errorResponse.url) || '-'],
      ['任务耗时', formatDuration(run.durationMs)],
      ['失败时间', formatTime(run.finishedAt)]
    ];
    if (error.details && error.details.stage) {
      errorMeta.splice(2, 0, [
        '失败阶段',
        error.details.stage === 'detail' ? '详情页' : '列表页'
      ]);
    }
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
    const previewParts = [];
    if (errorResponse) {
      previewParts.push(formatResponsePreview(errorResponse));
    }
    if (error.details && error.details.scriptError) {
      previewParts.push(`脚本错误：${error.message}`);
    } else if (!errorResponse) {
      previewParts.push(error.message || '');
    }
    dom.resultPreview.classList.remove('empty');
    dom.resultPreview.textContent = previewParts.filter(Boolean).join('\n\n');
    return;
  }

  renderMeta([]);
  dom.resultPreview.classList.add('empty');
  dom.resultPreview.textContent = '等待采集结果...';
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

function currentHtmlDebugScriptForStage(stage) {
  return stage === 'detail' ? dom.htmlDetailScript.value : dom.htmlListScript.value;
}

function syncHtmlDebugUI() {
  const debug = state.htmlDebug;
  const stage = debug.stage === 'detail' ? 'detail' : 'list';
  dom.htmlDebugStage.value = stage;
  dom.htmlDebugUrlField.hidden = stage !== 'detail';
  dom.htmlDebugScriptTitle.textContent = stage === 'detail' ? '详情解析脚本' : '列表解析脚本';
  const hasSnapshot = Boolean(debug.debugId);
  dom.htmlDebugCapture.disabled = debug.busy;
  dom.htmlDebugCapture.textContent = debug.busy ? '处理中...' : '抓取 HTML';
  dom.htmlDebugRun.disabled = debug.busy || !hasSnapshot;
  dom.htmlDebugApply.disabled = debug.busy || !hasSnapshot;
  dom.htmlDebugCopy.disabled = debug.busy || !debug.html;
}

function resetHtmlDebugSnapshot() {
  state.htmlDebug.debugId = null;
  state.htmlDebug.html = '';
  dom.htmlDebugSource.textContent = '点击“抓取 HTML”后在这里查看实际解析的源码';
  dom.htmlDebugMeta.textContent = '';
  dom.htmlDebugResult.textContent = '抓取并运行脚本后在此查看提取结果';
  dom.htmlDebugError.hidden = true;
  dom.htmlDebugError.textContent = '';
}

function openHtmlDebug() {
  if (state.configType !== 'html') {
    showToast('请先切换到 HTML 页面采集配置', 'error');
    return;
  }
  state.htmlDebug.drafts.list = dom.htmlListScript.value;
  state.htmlDebug.drafts.detail = dom.htmlDetailScript.value;
  state.htmlDebug.stage = 'list';
  dom.htmlDebugScript.value = state.htmlDebug.drafts.list || '';
  dom.htmlDebugUrl.value = '';
  dom.htmlDebugStatus.textContent = '尚未抓取';
  resetHtmlDebugSnapshot();
  syncHtmlDebugUI();
  if (typeof dom.htmlDebugDialog.showModal === 'function') {
    dom.htmlDebugDialog.showModal();
  } else {
    dom.htmlDebugDialog.setAttribute('open', 'open');
  }
}

function switchHtmlDebugStage(nextStage) {
  const stage = nextStage === 'detail' ? 'detail' : 'list';
  if (stage === state.htmlDebug.stage) {
    return;
  }
  state.htmlDebug.drafts[state.htmlDebug.stage] = dom.htmlDebugScript.value;
  state.htmlDebug.stage = stage;
  dom.htmlDebugScript.value = state.htmlDebug.drafts[stage] != null
    ? state.htmlDebug.drafts[stage]
    : currentHtmlDebugScriptForStage(stage);
  dom.htmlDebugStatus.textContent = '尚未抓取';
  resetHtmlDebugSnapshot();
  syncHtmlDebugUI();
}

function renderHtmlDebugScriptResult(result) {
  const scriptError = result && result.scriptError;
  if (scriptError) {
    dom.htmlDebugError.hidden = false;
    dom.htmlDebugError.textContent = `${scriptError.name || 'Error'}: ${scriptError.message || ''}`;
    dom.htmlDebugResult.textContent = '脚本执行失败，未产生提取结果';
    return;
  }
  dom.htmlDebugError.hidden = true;
  dom.htmlDebugError.textContent = '';
  let text = '';
  try {
    text = JSON.stringify(result ? result.extracted : null, null, 2);
  } catch {
    text = String(result ? result.extracted : '');
  }
  dom.htmlDebugResult.textContent = text == null || text === '' ? '（无提取结果）' : text;
}

function renderHtmlDebugCapture(payload) {
  const html = payload.html || '';
  const structured = payload.structured || null;
  state.htmlDebug.html = html;
  dom.htmlDebugSource.textContent = html || '（空 HTML）';
  const metaParts = [];
  if (payload.status != null) {
    metaParts.push(`HTTP ${payload.status}`);
  }
  if (payload.url) {
    metaParts.push(payload.url);
  }
  metaParts.push(`${payload.htmlLength != null ? payload.htmlLength : html.length} 字符`);
  if (payload.render) {
    metaParts.push(payload.render.settled
      ? `渲染稳定（${payload.render.waitMs}ms）`
      : `渲染等待超时（${payload.render.waitMs}ms）`);
  }
  if (payload.durationMs != null) {
    metaParts.push(`耗时 ${payload.durationMs}ms`);
  }
  if (structured) {
    if (structured.title) {
      metaParts.push(`title：${structured.title}`);
    }
    metaParts.push(`links ${(structured.links || []).length} · tables ${(structured.tables || []).length} · lists ${(structured.lists || []).length}`);
  }
  dom.htmlDebugMeta.textContent = metaParts.join(' · ');
  dom.htmlDebugStatus.textContent = payload.render
    ? (payload.render.settled ? '已抓取：渲染后的页面 HTML' : '已抓取：渲染等待超时，使用当前页面 HTML')
    : '已抓取：原始响应 HTML';
  renderHtmlDebugScriptResult({ extracted: payload.extracted, scriptError: payload.scriptError });
}

async function captureHtmlDebug() {
  if (state.htmlDebug.busy) {
    return;
  }
  const config = collectConfig();
  const validationError = validateClientConfig(config);
  if (validationError) {
    showToast(validationError, 'error');
    return;
  }
  if (state.htmlDebug.stage === 'detail' && !dom.htmlDebugUrl.value.trim()) {
    showToast('请填写要调试的详情页 URL', 'error');
    dom.htmlDebugUrl.focus();
    return;
  }
  state.htmlDebug.busy = true;
  dom.htmlDebugStatus.textContent = '抓取中...';
  dom.htmlDebugError.hidden = true;
  dom.htmlDebugResult.textContent = '抓取中...';
  syncHtmlDebugUI();
  try {
    const payload = await apiRequest('/api/html/debug/capture', {
      method: 'POST',
      body: JSON.stringify({
        config,
        stage: state.htmlDebug.stage,
        url: dom.htmlDebugUrl.value.trim(),
        script: dom.htmlDebugScript.value
      })
    });
    state.htmlDebug.debugId = payload.debugId || null;
    renderHtmlDebugCapture(payload);
    showToast('HTML 抓取完成', 'success');
  } catch (error) {
    state.htmlDebug.debugId = null;
    state.htmlDebug.html = '';
    dom.htmlDebugSource.textContent = '抓取失败，未获取到 HTML';
    dom.htmlDebugMeta.textContent = '';
    dom.htmlDebugStatus.textContent = `抓取失败：${error.message}`;
    dom.htmlDebugResult.textContent = '抓取失败后无法运行脚本';
    dom.htmlDebugError.hidden = true;
  } finally {
    state.htmlDebug.busy = false;
    syncHtmlDebugUI();
  }
}

async function runHtmlDebugScript() {
  if (state.htmlDebug.busy || !state.htmlDebug.debugId) {
    return;
  }
  state.htmlDebug.busy = true;
  dom.htmlDebugStatus.textContent = '运行脚本中...';
  syncHtmlDebugUI();
  try {
    const payload = await apiRequest('/api/html/debug/parse', {
      method: 'POST',
      body: JSON.stringify({
        debugId: state.htmlDebug.debugId,
        script: dom.htmlDebugScript.value,
        stage: state.htmlDebug.stage
      })
    });
    renderHtmlDebugScriptResult(payload);
    dom.htmlDebugStatus.textContent = payload.scriptError ? '脚本执行失败' : '脚本运行成功';
  } catch (error) {
    dom.htmlDebugStatus.textContent = `运行失败：${error.message}`;
    if (error.code === 'NOT_FOUND') {
      state.htmlDebug.debugId = null;
      state.htmlDebug.html = '';
    }
    dom.htmlDebugError.hidden = false;
    dom.htmlDebugError.textContent = error.message;
  } finally {
    state.htmlDebug.busy = false;
    syncHtmlDebugUI();
  }
}

function applyHtmlDebugScript() {
  if (state.htmlDebug.stage === 'detail') {
    dom.htmlDetailScript.value = dom.htmlDebugScript.value;
  } else {
    dom.htmlListScript.value = dom.htmlDebugScript.value;
  }
  state.htmlDebug.drafts[state.htmlDebug.stage] = dom.htmlDebugScript.value;
  markConfigDirty();
  showToast('脚本已应用到配置表单，记得点击“保存配置”', 'success');
}

async function copyHtmlDebugSource() {
  if (!state.htmlDebug.html) {
    return;
  }
  try {
    await navigator.clipboard.writeText(state.htmlDebug.html);
    showToast('HTML 已复制到剪贴板', 'success');
  } catch {
    showToast('复制失败，请手动选中源码复制', 'error');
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
  dom.htmlPaginationEnabled.addEventListener('change', syncHtmlPaginationState);
  dom.htmlPaginationMode.addEventListener('change', syncHtmlPaginationState);
  dom.htmlDetailEnabled.addEventListener('change', syncHtmlDetailState);
  dom.htmlDetailAttachmentsEnabled.addEventListener('change', syncHtmlDetailAttachmentsState);
  dom.htmlRenderEnabled.addEventListener('change', syncHtmlRenderState);
  dom.openHtmlDebug.addEventListener('click', openHtmlDebug);
  dom.htmlDebugClose.addEventListener('click', () => dom.htmlDebugDialog.close());
  dom.htmlDebugStage.addEventListener('change', () => switchHtmlDebugStage(dom.htmlDebugStage.value));
  dom.htmlDebugCapture.addEventListener('click', captureHtmlDebug);
  dom.htmlDebugRun.addEventListener('click', runHtmlDebugScript);
  dom.htmlDebugApply.addEventListener('click', applyHtmlDebugScript);
  dom.htmlDebugCopy.addEventListener('click', copyHtmlDebugSource);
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
  dom.configDialogTypeInputs.forEach((input) => {
    input.addEventListener('change', updateConfigDialogTypeHint);
  });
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
  syncConfigTypeUI();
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
