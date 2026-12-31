'use strict';

const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const CONFIG_PATH = process.env.CONFIG_PATH
  ? path.resolve(process.env.CONFIG_PATH)
  : path.join(ROOT_DIR, 'config.json');
const CONFIGS_PATH = process.env.CONFIGS_PATH
  ? path.resolve(process.env.CONFIGS_PATH)
  : path.join(path.dirname(CONFIG_PATH), 'configs.json');

const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);
const BODY_TYPES = new Set(['json', 'form', 'text']);
const CONFIG_TYPES = new Set(['api', 'html']);
const HTML_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

const DEFAULT_HTML_CONFIG = {
  intervalMs: 1000,
  listScript: '',
  saveRaw: false,
  render: {
    enabled: false,
    selector: '',
    detailSelector: '',
    stableMs: 800,
    timeoutMs: 15000,
    pollMs: 200
  },
  pagination: {
    enabled: false,
    mode: 'auto',
    pageParam: 'page',
    startPage: 1,
    maxPages: 20
  },
  detail: {
    enabled: false,
    urlField: 'detailUrl',
    urlTemplate: '',
    idField: 'id',
    script: '',
    concurrency: 1,
    attachments: {
      enabled: false,
      field: 'attachments',
      dir: 'attachments',
      maxSizeMb: 50
    }
  }
};

const DEFAULT_FTP_CONFIG = {
  enabled: false,
  url: '',
  user: '',
  password: '',
  remoteDir: ''
};

const DEFAULT_CONFIG = {
  type: 'api',
  group: '',
  pageUrl: '',
  apiUrl: '',
  method: 'GET',
  queryParams: [],
  headers: [{ key: 'Accept', value: 'application/json' }],
  body: '',
  bodyType: 'json',
  timeoutMs: 30000,
  retryCount: 2,
  retryDelayMs: 800,
  waitAfterLoadMs: 800,
  keepPageOpen: false,
  outputDir: 'data',
  browserPath: '',
  browserProfileDir: '',
  loginKeywords: ['login', '登录', '认证'],
  pagination: {
    enabled: false,
    totalPath: '',
    pageParam: 'page',
    pageSizeParam: '',
    pageSize: 10,
    startPage: 1
  },
  detail: {
    enabled: false,
    listPath: '',
    idField: 'id',
    apiUrl: '',
    method: 'GET',
    queryParams: [],
    headers: [],
    body: '',
    bodyType: 'json',
    concurrency: 2,
    delayMs: 200
  },
  ftp: DEFAULT_FTP_CONFIG,
  html: DEFAULT_HTML_CONFIG
};

function configError(message) {
  const error = new Error(message);
  error.code = 'VALIDATION_ERROR';
  return error;
}

function toPositiveInt(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : fallback;
}

function toNonNegativeInt(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : fallback;
}

function normalizeConfigType(value) {
  const type = String(value == null ? '' : value).trim().toLowerCase();
  return CONFIG_TYPES.has(type) ? type : 'api';
}

function defaultHeadersForType(type) {
  if (type === 'html') {
    return [{ key: 'Accept', value: HTML_ACCEPT }];
  }
  return [{ key: 'Accept', value: 'application/json' }];
}

function normalizeHtmlMode(input) {
  input = input && typeof input === 'object' ? input : {};
  const defaults = DEFAULT_HTML_CONFIG;
  const render = input.render && typeof input.render === 'object' ? input.render : {};
  const pagination = input.pagination && typeof input.pagination === 'object' ? input.pagination : {};
  const detail = input.detail && typeof input.detail === 'object' ? input.detail : {};
  const detailAttachments = detail.attachments && typeof detail.attachments === 'object' ? detail.attachments : {};
  const mode = String(pagination.mode || defaults.pagination.mode).trim().toLowerCase();

  return {
    intervalMs: toNonNegativeInt(input.intervalMs, defaults.intervalMs),
    listScript: String(input.listScript == null ? '' : input.listScript),
    saveRaw: Boolean(input.saveRaw),
    render: {
      enabled: Boolean(render.enabled),
      selector: String(render.selector == null ? '' : render.selector).trim(),
      detailSelector: String(render.detailSelector == null ? '' : render.detailSelector).trim(),
      stableMs: toNonNegativeInt(render.stableMs, defaults.render.stableMs),
      timeoutMs: toPositiveInt(render.timeoutMs, defaults.render.timeoutMs),
      pollMs: toPositiveInt(render.pollMs, defaults.render.pollMs)
    },
    pagination: {
      enabled: Boolean(pagination.enabled),
      mode: mode === 'template' ? 'template' : 'auto',
      pageParam: String(pagination.pageParam || defaults.pagination.pageParam).trim() || defaults.pagination.pageParam,
      startPage: toNonNegativeInt(pagination.startPage, defaults.pagination.startPage),
      maxPages: toPositiveInt(pagination.maxPages, defaults.pagination.maxPages)
    },
    detail: {
      enabled: Boolean(detail.enabled),
      urlField: String(detail.urlField || defaults.detail.urlField).trim() || defaults.detail.urlField,
      urlTemplate: String(detail.urlTemplate || '').trim(),
      idField: String(detail.idField || defaults.detail.idField).trim() || defaults.detail.idField,
      script: String(detail.script == null ? '' : detail.script),
      concurrency: toPositiveInt(detail.concurrency, defaults.detail.concurrency),
      attachments: {
        enabled: Boolean(detailAttachments.enabled),
        field: String(detailAttachments.field == null ? '' : detailAttachments.field).trim()
          || defaults.detail.attachments.field,
        dir: String(detailAttachments.dir == null ? '' : detailAttachments.dir).trim()
          || defaults.detail.attachments.dir,
        maxSizeMb: toPositiveInt(detailAttachments.maxSizeMb, defaults.detail.attachments.maxSizeMb)
      }
    }
  };
}

function normalizeRows(rows) {
  if (Array.isArray(rows)) {
    return rows.map((row) => ({
      key: String(row && row.key != null ? row.key : '').trim(),
      value: String(row && row.value != null ? row.value : '')
    }));
  }

  if (rows && typeof rows === 'object') {
    return Object.entries(rows).map(([key, value]) => ({
      key,
      value: String(value == null ? '' : value)
    }));
  }

  return [];
}

function normalizeLoginKeywords(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }

  if (typeof value === 'string') {
    return value
      .split(/[,，\n]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }

  return DEFAULT_CONFIG.loginKeywords.slice();
}

function normalizeDetail(input) {
  input = input && typeof input === 'object' ? input : {};
  const defaults = DEFAULT_CONFIG.detail;
  const method = String(input.method || defaults.method).toUpperCase();
  const headers = normalizeRows(input.headers);

  return {
    enabled: Boolean(input.enabled),
    listPath: String(input.listPath || '').trim(),
    idField: String(input.idField || defaults.idField).trim() || defaults.idField,
    apiUrl: String(input.apiUrl || '').trim(),
    method: ALLOWED_METHODS.has(method) ? method : defaults.method,
    queryParams: normalizeRows(input.queryParams),
    headers,
    body: String(input.body == null ? '' : input.body),
    bodyType: normalizeBodyType(input.bodyType, headers),
    concurrency: toPositiveInt(input.concurrency, defaults.concurrency),
    delayMs: toNonNegativeInt(input.delayMs, defaults.delayMs)
  };
}

function normalizePagination(input) {
  input = input && typeof input === 'object' ? input : {};
  const defaults = DEFAULT_CONFIG.pagination;

  return {
    enabled: Boolean(input.enabled),
    totalPath: String(input.totalPath || '').trim(),
    pageParam: String(input.pageParam || defaults.pageParam).trim() || defaults.pageParam,
    pageSizeParam: String(input.pageSizeParam || '').trim(),
    pageSize: toPositiveInt(input.pageSize, defaults.pageSize),
    startPage: toNonNegativeInt(input.startPage, defaults.startPage)
  };
}

function normalizeBodyType(value, headers) {
  const bodyType = String(value || '').trim().toLowerCase();
  if (BODY_TYPES.has(bodyType)) {
    return bodyType;
  }

  const contentType = (headers || []).find((item) => item.key.toLowerCase() === 'content-type');
  if (contentType) {
    const valueLower = String(contentType.value || '').toLowerCase();
    if (valueLower.includes('json')) {
      return 'json';
    }
    if (valueLower.includes('x-www-form-urlencoded')) {
      return 'form';
    }
    return 'text';
  }

  return 'json';
}

function hasIdPlaceholder(detail) {
  const values = [detail.apiUrl];
  for (const item of detail.queryParams) {
    values.push(item.key, item.value);
  }
  for (const item of detail.headers) {
    values.push(item.key, item.value);
  }
  if (!['GET', 'HEAD'].includes(detail.method)) {
    values.push(detail.body);
  }
  return values.some((value) => String(value).includes('{{id}}'));
}

function hasPaginationTarget(config) {
  const pagination = config.pagination;
  const values = [config.apiUrl];
  for (const item of config.queryParams) {
    values.push(item.key, item.value);
  }
  for (const item of config.headers) {
    values.push(item.key, item.value);
  }
  if (!['GET', 'HEAD'].includes(config.method)) {
    values.push(config.body);
  }
  if (values.some((value) => String(value || '').includes('{{page}}'))) {
    return true;
  }

  if (config.queryParams.some((item) => item.key === pagination.pageParam)) {
    return true;
  }

  if (config.headers.some((item) => item.key === pagination.pageParam)) {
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
      const parsed = JSON.parse(convertBody(candidate, 'json') || 'null');
      return Boolean(
        parsed
        && typeof parsed === 'object'
        && !Array.isArray(parsed)
        && Object.prototype.hasOwnProperty.call(parsed, pagination.pageParam)
      );
    }
    if (config.bodyType === 'form') {
      return new URLSearchParams(convertBody(candidate, 'form')).has(pagination.pageParam);
    }
  } catch {
    return false;
  }

  return false;
}

function parseJsonText(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function looksLikeJson(text) {
  return /^[\[{]/.test(String(text || '').trim());
}

function convertBodyToJson(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) {
    return '';
  }

  const parsed = parseJsonText(trimmed);
  if (parsed.ok) {
    return JSON.stringify(parsed.value);
  }

  if (trimmed.includes('=')) {
    const params = new URLSearchParams(trimmed);
    const result = {};
    for (const [key, value] of params.entries()) {
      if (Object.prototype.hasOwnProperty.call(result, key)) {
        result[key] = Array.isArray(result[key]) ? result[key].concat(value) : [result[key], value];
      } else {
        result[key] = value;
      }
    }
    return JSON.stringify(result);
  }

  throw new Error('请求体无法转换为 JSON，请填写 JSON 对象或 a=1&b=2 表单');
}

function appendFormValue(params, key, value) {
  if (value == null) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      appendFormValue(params, key, item);
    }
    return;
  }
  if (typeof value === 'object') {
    params.append(key, JSON.stringify(value));
    return;
  }
  params.append(key, String(value));
}

function convertBodyToForm(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) {
    return '';
  }

  const parsed = parseJsonText(trimmed);
  if (!parsed.ok) {
    if (looksLikeJson(trimmed)) {
      throw new Error('请求体 JSON 格式不正确，无法转换为表单');
    }
    return trimmed;
  }

  const params = new URLSearchParams();
  if (Array.isArray(parsed.value)) {
    if (!parsed.value.every((item) => item && typeof item === 'object' && 'key' in item)) {
      throw new Error('请求体 JSON 数组需为 [{ "key": "...", "value": "..." }] 才能转换为表单');
    }
    for (const item of parsed.value) {
      appendFormValue(params, String(item.key), item.value);
    }
    return params.toString();
  }

  if (parsed.value && typeof parsed.value === 'object') {
    for (const [key, value] of Object.entries(parsed.value)) {
      appendFormValue(params, key, value);
    }
    return params.toString();
  }

  throw new Error('请求体 JSON 需为对象或键值数组才能转换为表单');
}

function convertBody(body, bodyType) {
  if (!body) {
    return '';
  }
  if (bodyType === 'json') {
    return convertBodyToJson(body);
  }
  if (bodyType === 'form') {
    return convertBodyToForm(body);
  }
  return String(body);
}

function validateRequestBody(body, method, bodyType, allowIdPlaceholder = false) {
  if (!body || ['GET', 'HEAD'].includes(method)) {
    return;
  }

  const candidate = allowIdPlaceholder ? String(body).split('{{id}}').join('0') : body;
  try {
    convertBody(candidate, bodyType);
  } catch (error) {
    throw configError(error.message);
  }
}

function normalizeRetryCount(value) {
  if (value == null || value === '') {
    return DEFAULT_CONFIG.retryCount;
  }
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return DEFAULT_CONFIG.retryCount;
  }
  return Math.min(5, Math.max(0, Math.round(num)));
}

function normalizeRetryDelayMs(value) {
  if (value == null || value === '') {
    return DEFAULT_CONFIG.retryDelayMs;
  }
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return DEFAULT_CONFIG.retryDelayMs;
  }
  return Math.min(10000, Math.max(0, Math.round(num)));
}

function normalizeConfig(input = {}) {
  input = input || {};
  const type = normalizeConfigType(input.type);
  const method = String(input.method || DEFAULT_CONFIG.method).toUpperCase();
  const headers = Object.prototype.hasOwnProperty.call(input, 'headers')
    ? normalizeRows(input.headers)
    : defaultHeadersForType(type);

  return {
    type,
    group: normalizeGroupName(input.group),
    pageUrl: String(input.pageUrl || '').trim(),
    apiUrl: String(input.apiUrl || '').trim(),
    method: ALLOWED_METHODS.has(method) ? method : DEFAULT_CONFIG.method,
    queryParams: normalizeRows(input.queryParams),
    headers,
    body: String(input.body == null ? '' : input.body),
    bodyType: normalizeBodyType(input.bodyType, headers),
    timeoutMs: toPositiveInt(input.timeoutMs, DEFAULT_CONFIG.timeoutMs),
    retryCount: normalizeRetryCount(input.retryCount),
    retryDelayMs: normalizeRetryDelayMs(input.retryDelayMs),
    waitAfterLoadMs: toNonNegativeInt(input.waitAfterLoadMs, DEFAULT_CONFIG.waitAfterLoadMs),
    keepPageOpen: Boolean(input.keepPageOpen),
    outputDir: String(input.outputDir || DEFAULT_CONFIG.outputDir).trim() || DEFAULT_CONFIG.outputDir,
    browserPath: String(input.browserPath || '').trim(),
    browserProfileDir: String(input.browserProfileDir || '').trim(),
    loginKeywords: normalizeLoginKeywords(input.loginKeywords),
    pagination: normalizePagination(input.pagination),
    detail: normalizeDetail(input.detail),
    ftp: normalizeFtp(input.ftp),
    html: normalizeHtmlMode(input.html)
  };
}

function normalizeFtpRemoteDir(value) {
  let dir = String(value == null ? '' : value).trim().replace(/\\/g, '/');
  if (!dir) {
    return '';
  }
  dir = dir.replace(/\/+/g, '/');
  if (!dir.startsWith('/')) {
    dir = `/${dir}`;
  }
  if (dir.length > 1) {
    dir = dir.replace(/\/+$/, '');
  }
  return dir;
}

function normalizeFtp(input = {}) {
  const value = input && typeof input === 'object' ? input : {};
  return {
    enabled: Boolean(value.enabled),
    url: String(value.url || '').trim(),
    user: String(value.user || '').trim(),
    password: String(value.password == null ? '' : value.password),
    remoteDir: normalizeFtpRemoteDir(value.remoteDir)
  };
}

function validateFtpConfig(config) {
  const ftp = config.ftp;
  if (!ftp || !ftp.enabled) {
    return;
  }
  if (!ftp.url) {
    throw configError('启用 FTP 上传后请填写 FTP 地址');
  }
  let parsed;
  try {
    parsed = new URL(ftp.url);
  } catch {
    throw configError('FTP 地址格式不正确，例如 ftp://192.168.1.10:21');
  }
  if (!['ftp:', 'ftps:'].includes(parsed.protocol)) {
    throw configError('FTP 地址仅支持 ftp:// 或 ftps://');
  }
  if (!parsed.hostname) {
    throw configError('FTP 地址缺少主机名');
  }
  if (!ftp.user) {
    throw configError('启用 FTP 上传后请填写 FTP 用户名');
  }
  if (/[\u0000-\u001f\u007f]/.test(ftp.user) || /[\u0000-\u001f\u007f]/.test(ftp.password)) {
    throw configError('FTP 用户名或密码包含非法控制字符');
  }
  if (ftp.remoteDir.split('/').includes('..')) {
    throw configError('FTP 远程目录不能包含 ..');
  }
}

function validateParserScript(script, label) {
  const trimmed = String(script || '').trim().replace(/;+\s*$/, '');
  if (!trimmed) {
    return;
  }

  try {
    new Function('ctx', `return (\n${trimmed}\n);`);
  } catch {
    throw configError(`${label}需为合法的函数表达式，例如 (ctx) => ({ items: [] })`);
  }
}

function validateApiConfig(config) {
  if (!config.apiUrl) {
    throw configError('请填写请求接口地址');
  }

  try {
    new URL(config.apiUrl, config.pageUrl);
  } catch {
    throw configError('请求接口地址格式不正确');
  }

  const pagination = config.pagination;
  const validationBody = pagination.enabled
    ? String(config.body || '')
        .split('{{page}}').join('1')
        .split('{{pageSize}}').join(String(pagination.pageSize))
    : config.body;
  validateRequestBody(validationBody, config.method, config.bodyType);

  if (pagination.enabled) {
    if (!pagination.totalPath) {
      throw configError('请填写分页总数路径，例如 total 或 data.total');
    }

    if (pagination.pageSize > 10000) {
      throw configError('每页条数不能超过 10000');
    }

    if (!hasPaginationTarget(config)) {
      throw configError('启用自动分页后，请在请求地址、参数、请求头或请求体中使用 {{page}} 占位符，或让页码参数名与请求字段名一致');
    }
  }

  if (config.detail.enabled) {
    if (!config.detail.apiUrl) {
      throw configError('请填写详情接口地址');
    }

    try {
      new URL(config.detail.apiUrl, config.pageUrl);
    } catch {
      throw configError('详情接口地址格式不正确');
    }

    if (config.detail.concurrency > 10) {
      throw configError('详情并发数不能超过 10');
    }

    if (config.detail.delayMs > 60000) {
      throw configError('详情请求间隔不能超过 60 秒');
    }

    validateRequestBody(
      config.detail.body,
      config.detail.method,
      config.detail.bodyType,
      true
    );

    if (!hasIdPlaceholder(config.detail)) {
      throw configError('详情请求中缺少 {{id}} 占位符，请将其写入接口地址、参数、请求头或请求体');
    }
  }
}

function validateHtmlConfig(config) {
  if (!config.apiUrl) {
    throw configError('请填写列表页面 URL');
  }

  try {
    new URL(config.apiUrl, config.pageUrl);
  } catch {
    throw configError('列表页面 URL 格式不正确');
  }

  validateParserScript(config.html.listScript, '列表解析脚本');

  if (config.html.intervalMs > 60000) {
    throw configError('爬取间隔不能超过 60 秒');
  }

  const render = config.html.render;
  if (render.enabled) {
    if (render.stableMs < 100 || render.stableMs > 60000) {
      throw configError('页面稳定判定时长需在 100 到 60000 毫秒之间');
    }
    if (render.timeoutMs < 500 || render.timeoutMs > 180000) {
      throw configError('页面稳定等待超时需在 500 到 180000 毫秒之间');
    }
    if (render.pollMs < 50 || render.pollMs > 5000) {
      throw configError('页面稳定检测间隔需在 50 到 5000 毫秒之间');
    }
  }

  const pagination = config.html.pagination;
  const templatePagination = pagination.enabled && pagination.mode === 'template';
  const validationBody = templatePagination
    ? String(config.body || '')
        .split('{{page}}').join(String(pagination.startPage))
        .split('{{pageSize}}').join('1')
    : config.body;
  validateRequestBody(validationBody, config.method, config.bodyType);

  if (pagination.enabled) {
    if (pagination.maxPages < 1 || pagination.maxPages > 1000) {
      throw configError('最大页数需在 1 到 1000 之间');
    }

    if (pagination.mode === 'template') {
      if (!pagination.pageParam) {
        throw configError('请填写页码参数名');
      }
      if (pagination.startPage < 0) {
        throw configError('起始页需为不小于 0 的整数');
      }

      const templateConfig = {
        ...config,
        pagination: {
          enabled: true,
          pageParam: pagination.pageParam,
          pageSizeParam: '',
          pageSize: 1,
          startPage: pagination.startPage
        }
      };
      if (!hasPaginationTarget(templateConfig)) {
        throw configError('HTML 页码模板分页需要在列表页面 URL、参数、请求头或请求体中使用 {{page}} 占位符，或让页码参数名与请求字段名一致');
      }

      if (render.enabled) {
        const urlText = String(config.apiUrl || '');
        const queryRows = Array.isArray(config.queryParams) ? config.queryParams : [];
        const urlHasPlaceholder = urlText.includes('{{page}}');
        const queryHasPlaceholder = queryRows.some((item) => (
          String(item && item.key != null ? item.key : '').includes('{{page}}')
          || String(item && item.value != null ? item.value : '').includes('{{page}}')
        ));
        let urlHasPageParam = false;
        try {
          const parsedUrl = new URL(urlText, config.pageUrl);
          urlHasPageParam = parsedUrl.searchParams.has(pagination.pageParam);
        } catch {
          urlHasPageParam = false;
        }
        const queryHasPageParam = queryRows.some((item) => (
          String(item && item.key != null ? item.key : '').trim() === pagination.pageParam
        ));
        if (!urlHasPlaceholder && !queryHasPlaceholder && !urlHasPageParam && !queryHasPageParam) {
          throw configError('渲染抓取模式下页码模板分页需在列表页面 URL 或参数中体现页码（{{page}} 或页码参数名）');
        }
      }
    }
  }

  const detail = config.html.detail;
  if (detail.enabled) {
    if (detail.concurrency > 10) {
      throw configError('详情并发数不能超过 10');
    }

    validateParserScript(detail.script, '详情解析脚本');

    if (detail.urlTemplate) {
      if (!detail.urlTemplate.includes('{{id}}')) {
        throw configError('详情 URL 模板中缺少 {{id}} 占位符');
      }
      try {
        const listBaseUrl = new URL(config.apiUrl, config.pageUrl).toString();
        new URL(detail.urlTemplate.split('{{id}}').join('0'), listBaseUrl);
      } catch {
        throw configError('详情 URL 模板格式不正确');
      }
    } else if (!detail.urlField) {
      throw configError('请填写详情 URL 字段，或设置包含 {{id}} 的详情 URL 模板');
    }

    const attachments = detail.attachments;
    if (attachments && attachments.enabled) {
      if (!attachments.field) {
        throw configError('请填写附件字段名');
      }
      if (!attachments.dir
        || path.isAbsolute(attachments.dir)
        || attachments.dir.split(/[\\/]+/).includes('..')) {
        throw configError('附件保存目录需为结果目录下的相对路径，且不能包含 ..');
      }
      if (attachments.maxSizeMb < 1 || attachments.maxSizeMb > 200) {
        throw configError('附件大小上限需在 1 到 200 MB 之间');
      }
    }
  }
}

function validateConfig(input) {
  input = input || {};
  const rawType = input.type == null || input.type === ''
    ? 'api'
    : String(input.type).trim().toLowerCase();
  if (!CONFIG_TYPES.has(rawType)) {
    throw configError('不支持的配置类型');
  }

  const config = normalizeConfig({ ...input, type: rawType });

  if (!config.pageUrl) {
    throw configError('请填写会话页面 URL');
  }

  try {
    new URL(config.pageUrl);
  } catch {
    throw configError('会话页面 URL 格式不正确');
  }

  if (!ALLOWED_METHODS.has(config.method)) {
    throw configError('不支持的请求方法');
  }

  if (config.timeoutMs > 180000) {
    throw configError('请求超时不能超过 180 秒');
  }

  if (config.type === 'html') {
    validateHtmlConfig(config);
  } else {
    validateApiConfig(config);
  }

  validateFtpConfig(config);

  if (config.group.length > 40) {
    throw configError('任务分组不能超过 40 个字符');
  }
  if (/[\u0000-\u001f\u007f]/.test(config.group)) {
    throw configError('任务分组包含非法控制字符');
  }

  return config;
}

function normalizeGroupName(value) {
  return String(value == null ? '' : value).trim().replace(/\s+/g, ' ');
}

function getConfigPaths(options = {}) {
  const configPath = options.configPath ? path.resolve(options.configPath) : CONFIG_PATH;
  const configsPath = options.configsPath
    ? path.resolve(options.configsPath)
    : options.configPath
      ? path.join(path.dirname(configPath), 'configs.json')
      : CONFIGS_PATH;
  return { configPath, configsPath };
}

let configStoreQueue = Promise.resolve();

function withConfigStoreLock(task) {
  const result = configStoreQueue.then(task, task);
  configStoreQueue = result.catch(() => {});
  return result;
}

function configStoreError(message, code = 'CONFIG_ERROR', status = 400) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

function normalizeConfigName(value, fallback = '未命名配置') {
  return String(value == null ? '' : value).trim().slice(0, 80) || fallback;
}

function requireConfigName(value) {
  const name = String(value == null ? '' : value).trim();
  if (!name) {
    throw configStoreError('请填写配置名称', 'VALIDATION_ERROR');
  }
  if (name.length > 80) {
    throw configStoreError('配置名称不能超过 80 个字符', 'VALIDATION_ERROR');
  }
  return name;
}

function generateConfigId() {
  return `cfg_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function normalizeUpdatedAt(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

async function loadLegacyConfigFile(configPath) {
  try {
    const raw = await fs.readFile(configPath, 'utf8');
    return normalizeConfig(JSON.parse(raw));
  } catch (error) {
    if (error.code === 'ENOENT') {
      return normalizeConfig(DEFAULT_CONFIG);
    }
    if (error instanceof SyntaxError) {
      throw new Error(`配置文件格式错误：${configPath}`);
    }
    throw error;
  }
}

async function readConfigStore(paths) {
  let raw;
  try {
    raw = await fs.readFile(paths.configsPath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`配置库文件格式错误：${paths.configsPath}`);
  }

  if (!parsed || !Array.isArray(parsed.configs) || !parsed.configs.length) {
    return null;
  }

  const seenIds = new Set();
  const configs = [];
  for (const item of parsed.configs) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    let id = String(item.id || '').trim();
    if (!id || seenIds.has(id)) {
      id = generateConfigId();
    }
    seenIds.add(id);
    configs.push({
      id,
      name: normalizeConfigName(item.name),
      updatedAt: normalizeUpdatedAt(item.updatedAt),
      config: normalizeConfig(item.config)
    });
  }

  if (!configs.length) {
    return null;
  }

  const activeId = configs.some((entry) => entry.id === parsed.activeId)
    ? String(parsed.activeId)
    : configs[0].id;
  return { version: 1, activeId, configs };
}

async function ensureConfigStore(paths) {
  const existing = await readConfigStore(paths);
  if (existing) {
    return existing;
  }

  const config = await loadLegacyConfigFile(paths.configPath);
  return {
    version: 1,
    activeId: 'default',
    configs: [
      {
        id: 'default',
        name: '默认配置',
        updatedAt: new Date().toISOString(),
        config
      }
    ]
  };
}

function activeConfigEntry(store) {
  return store.configs.find((entry) => entry.id === store.activeId) || store.configs[0];
}

function findConfigEntry(store, id) {
  const entry = store.configs.find((item) => item.id === String(id));
  if (!entry) {
    throw configStoreError('采集配置不存在', 'CONFIG_NOT_FOUND', 404);
  }
  return entry;
}

async function persistConfigStore(store, paths) {
  const active = activeConfigEntry(store);
  store.activeId = active.id;

  await fs.mkdir(path.dirname(paths.configsPath), { recursive: true });
  await fs.writeFile(
    paths.configsPath,
    `${JSON.stringify({ version: 1, activeId: store.activeId, configs: store.configs }, null, 2)}\n`,
    'utf8'
  );

  await fs.mkdir(path.dirname(paths.configPath), { recursive: true });
  await fs.writeFile(paths.configPath, `${JSON.stringify(active.config, null, 2)}\n`, 'utf8');
}

function summarizeConfigEntry(entry, activeId) {
  const type = entry.config.type || 'api';
  const paginationEnabled = type === 'html'
    ? Boolean(entry.config.html.pagination.enabled)
    : Boolean(entry.config.pagination.enabled);
  const detailEnabled = type === 'html'
    ? Boolean(entry.config.html.detail.enabled)
    : Boolean(entry.config.detail.enabled);
  const renderEnabled = type === 'html'
    ? Boolean(entry.config.html.render && entry.config.html.render.enabled)
    : false;

  return {
    id: entry.id,
    name: entry.name,
    group: entry.config.group || '',
    type,
    updatedAt: entry.updatedAt,
    isActive: entry.id === activeId,
    pageUrl: entry.config.pageUrl,
    apiUrl: entry.config.apiUrl,
    method: entry.config.method,
    paginationEnabled,
    detailEnabled,
    renderEnabled,
    ftpEnabled: Boolean(entry.config.ftp && entry.config.ftp.enabled)
  };
}

function buildConfigResponse(store, entry, paths) {
  return {
    configPath: paths.configPath,
    configsPath: paths.configsPath,
    activeId: store.activeId,
    configId: entry.id,
    configName: entry.name,
    updatedAt: entry.updatedAt,
    config: entry.config,
    configs: store.configs.map((item) => summarizeConfigEntry(item, store.activeId))
  };
}

async function loadConfig(options = {}) {
  const paths = getConfigPaths(options);
  return withConfigStoreLock(async () => {
    const store = await ensureConfigStore(paths);
    return activeConfigEntry(store).config;
  });
}

async function getConfigState(options = {}) {
  const paths = getConfigPaths(options);
  return withConfigStoreLock(async () => {
    const store = await ensureConfigStore(paths);
    return buildConfigResponse(store, activeConfigEntry(store), paths);
  });
}

async function getConfigById(id, options = {}) {
  const paths = getConfigPaths(options);
  return withConfigStoreLock(async () => {
    const store = await ensureConfigStore(paths);
    const entry = findConfigEntry(store, id);
    return buildConfigResponse(store, entry, paths);
  });
}

function createDefaultConfig(type = 'api') {
  const normalizedType = String(type == null ? '' : type).trim().toLowerCase() || 'api';
  if (!CONFIG_TYPES.has(normalizedType)) {
    throw configError('不支持的配置类型');
  }
  if (normalizedType === 'html') {
    return normalizeConfig({ type: 'html' });
  }
  return normalizeConfig({ ...DEFAULT_CONFIG, type: 'api' });
}

async function createConfig(input = {}, options = {}) {
  const paths = getConfigPaths(options);
  input = input && typeof input === 'object' ? input : {};
  const explicitType = input.type == null || input.type === ''
    ? ''
    : String(input.type).trim().toLowerCase();
  if (explicitType && !CONFIG_TYPES.has(explicitType)) {
    throw configStoreError('不支持的配置类型', 'VALIDATION_ERROR');
  }

  return withConfigStoreLock(async () => {
    const store = await ensureConfigStore(paths);
    const name = requireConfigName(input.name);
    if (store.configs.some((entry) => entry.name === name)) {
      throw configStoreError(`已存在同名配置：${name}`, 'CONFIG_NAME_EXISTS', 409);
    }

    let id = generateConfigId();
    while (store.configs.some((entry) => entry.id === id)) {
      id = generateConfigId();
    }
    const inputConfig = input.config && typeof input.config === 'object' ? input.config : null;
    const requestedType = explicitType
      || (inputConfig && inputConfig.type ? String(inputConfig.type).trim().toLowerCase() : 'api');
    if (!CONFIG_TYPES.has(requestedType)) {
      throw configStoreError('不支持的配置类型', 'VALIDATION_ERROR');
    }
    const config = inputConfig
      ? normalizeConfig({ ...inputConfig, type: requestedType })
      : createDefaultConfig(requestedType);
    const entry = {
      id,
      name,
      updatedAt: new Date().toISOString(),
      config
    };
    store.configs.push(entry);
    store.activeId = entry.id;
    await persistConfigStore(store, paths);
    return buildConfigResponse(store, entry, paths);
  });
}

async function updateConfig(id, input = {}, options = {}) {
  const paths = getConfigPaths(options);
  input = input && typeof input === 'object' ? input : {};
  return withConfigStoreLock(async () => {
    const store = await ensureConfigStore(paths);
    const entry = findConfigEntry(store, id);

    if (Object.prototype.hasOwnProperty.call(input, 'name')) {
      const name = requireConfigName(input.name);
      if (store.configs.some((item) => item.id !== entry.id && item.name === name)) {
        throw configStoreError(`已存在同名配置：${name}`, 'CONFIG_NAME_EXISTS', 409);
      }
      entry.name = name;
    }

    if (Object.prototype.hasOwnProperty.call(input, 'config')) {
      const inputConfig = input.config && typeof input.config === 'object' ? input.config : {};
      const incomingType = inputConfig.type == null || inputConfig.type === ''
        ? entry.config.type
        : String(inputConfig.type).trim().toLowerCase();
      if (incomingType !== entry.config.type) {
        throw configStoreError('配置类型创建后不可修改，请新建配置', 'CONFIG_TYPE_IMMUTABLE', 400);
      }
      entry.config = validateConfig({ ...inputConfig, type: entry.config.type });
    }

    entry.updatedAt = new Date().toISOString();
    await persistConfigStore(store, paths);
    return buildConfigResponse(store, entry, paths);
  });
}

async function activateConfig(id, options = {}) {
  const paths = getConfigPaths(options);
  return withConfigStoreLock(async () => {
    const store = await ensureConfigStore(paths);
    const entry = findConfigEntry(store, id);
    store.activeId = entry.id;
    await persistConfigStore(store, paths);
    return buildConfigResponse(store, entry, paths);
  });
}

async function deleteConfig(id, options = {}) {
  const paths = getConfigPaths(options);
  return withConfigStoreLock(async () => {
    const store = await ensureConfigStore(paths);
    const entry = findConfigEntry(store, id);
    if (store.configs.length <= 1) {
      throw configStoreError('至少保留一个采集配置', 'LAST_CONFIG', 409);
    }

    store.configs = store.configs.filter((item) => item.id !== entry.id);
    if (store.activeId === entry.id) {
      store.activeId = store.configs[0].id;
    }
    const active = activeConfigEntry(store);
    await persistConfigStore(store, paths);
    return {
      deletedId: entry.id,
      ...buildConfigResponse(store, active, paths)
    };
  });
}

async function saveConfig(input, options = {}) {
  const paths = getConfigPaths(options);
  return withConfigStoreLock(async () => {
    const store = await ensureConfigStore(paths);
    const entry = activeConfigEntry(store);
    input = input && typeof input === 'object' ? input : {};
    const incomingType = input.type == null || input.type === ''
      ? entry.config.type
      : String(input.type).trim().toLowerCase();
    if (incomingType !== entry.config.type) {
      throw configStoreError('配置类型创建后不可修改，请新建配置', 'CONFIG_TYPE_IMMUTABLE', 400);
    }
    const config = validateConfig({ ...input, type: entry.config.type });
    entry.config = config;
    entry.updatedAt = new Date().toISOString();
    await persistConfigStore(store, paths);
    return config;
  });
}

async function saveBrowserSettings(input = {}, options = {}) {
  const paths = getConfigPaths(options);
  return withConfigStoreLock(async () => {
    const store = await ensureConfigStore(paths);
    const entry = activeConfigEntry(store);
    const current = entry.config;
    input = input || {};
    const hasBrowserPath = Object.prototype.hasOwnProperty.call(input, 'browserPath');
    const hasBrowserProfileDir = Object.prototype.hasOwnProperty.call(input, 'browserProfileDir');
    entry.config = normalizeConfig({
      ...current,
      browserPath: hasBrowserPath ? input.browserPath : current.browserPath,
      browserProfileDir: hasBrowserProfileDir ? input.browserProfileDir : current.browserProfileDir
    });
    entry.updatedAt = new Date().toISOString();
    await persistConfigStore(store, paths);
    return entry.config;
  });
}

function resolveOutputDir(outputDir) {
  const safeDir = String(outputDir || DEFAULT_CONFIG.outputDir).trim() || DEFAULT_CONFIG.outputDir;
  return path.isAbsolute(safeDir) ? safeDir : path.resolve(ROOT_DIR, safeDir);
}

module.exports = {
  ALLOWED_METHODS,
  BODY_TYPES,
  CONFIGS_PATH,
  CONFIG_PATH,
  CONFIG_TYPES,
  DEFAULT_CONFIG,
  DEFAULT_HTML_CONFIG,
  ROOT_DIR,
  activateConfig,
  convertBody,
  convertBodyToForm,
  convertBodyToJson,
  createConfig,
  createDefaultConfig,
  deleteConfig,
  getConfigById,
  getConfigState,
  hasIdPlaceholder,
  loadConfig,
  looksLikeJson,
  normalizeBodyType,
  normalizeConfig,
  normalizeConfigType,
  normalizeDetail,
  normalizeHtmlMode,
  normalizePagination,
  normalizeRows,
  resolveOutputDir,
  saveBrowserSettings,
  saveConfig,
  updateConfig,
  validateConfig,
  validateParserScript
};
