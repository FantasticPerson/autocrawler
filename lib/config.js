'use strict';

const fs = require('fs/promises');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const CONFIG_PATH = process.env.CONFIG_PATH
  ? path.resolve(process.env.CONFIG_PATH)
  : path.join(ROOT_DIR, 'config.json');

const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);

const DEFAULT_CONFIG = {
  pageUrl: '',
  apiUrl: '',
  method: 'GET',
  queryParams: [],
  headers: [{ key: 'Accept', value: 'application/json' }],
  body: '',
  timeoutMs: 30000,
  waitAfterLoadMs: 800,
  outputDir: 'data',
  browserPath: '',
  browserProfileDir: '',
  loginKeywords: ['login', '登录', '认证']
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

function normalizeConfig(input = {}) {
  input = input || {};
  const method = String(input.method || DEFAULT_CONFIG.method).toUpperCase();

  return {
    pageUrl: String(input.pageUrl || '').trim(),
    apiUrl: String(input.apiUrl || '').trim(),
    method: ALLOWED_METHODS.has(method) ? method : DEFAULT_CONFIG.method,
    queryParams: normalizeRows(input.queryParams),
    headers: normalizeRows(input.headers),
    body: String(input.body == null ? '' : input.body),
    timeoutMs: toPositiveInt(input.timeoutMs, DEFAULT_CONFIG.timeoutMs),
    waitAfterLoadMs: toNonNegativeInt(input.waitAfterLoadMs, DEFAULT_CONFIG.waitAfterLoadMs),
    outputDir: String(input.outputDir || DEFAULT_CONFIG.outputDir).trim() || DEFAULT_CONFIG.outputDir,
    browserPath: String(input.browserPath || '').trim(),
    browserProfileDir: String(input.browserProfileDir || '').trim(),
    loginKeywords: normalizeLoginKeywords(input.loginKeywords)
  };
}

function validateConfig(input) {
  const config = normalizeConfig(input);

  if (!config.pageUrl) {
    throw configError('请填写会话页面 URL');
  }

  try {
    new URL(config.pageUrl);
  } catch {
    throw configError('会话页面 URL 格式不正确');
  }

  if (!config.apiUrl) {
    throw configError('请填写请求接口地址');
  }

  try {
    new URL(config.apiUrl, config.pageUrl);
  } catch {
    throw configError('请求接口地址格式不正确');
  }

  if (!ALLOWED_METHODS.has(config.method)) {
    throw configError('不支持的请求方法');
  }

  if (config.timeoutMs > 180000) {
    throw configError('请求超时不能超过 180 秒');
  }

  if (config.body && !['GET', 'HEAD'].includes(config.method)) {
    const contentType = config.headers.find((item) => item.key.toLowerCase() === 'content-type');
    const isJson = !contentType || contentType.value.toLowerCase().includes('json');
    if (isJson) {
      try {
        JSON.parse(config.body);
      } catch {
        throw configError('请求体不是合法的 JSON，请修正或设置其他 Content-Type');
      }
    }
  }

  return config;
}

async function loadConfig() {
  try {
    const raw = await fs.readFile(CONFIG_PATH, 'utf8');
    return normalizeConfig(JSON.parse(raw));
  } catch (error) {
    if (error.code === 'ENOENT') {
      return normalizeConfig(DEFAULT_CONFIG);
    }
    if (error instanceof SyntaxError) {
      throw new Error(`配置文件格式错误：${CONFIG_PATH}`);
    }
    throw error;
  }
}

async function saveConfig(input) {
  const config = validateConfig(input);
  await fs.mkdir(path.dirname(CONFIG_PATH), { recursive: true });
  await fs.writeFile(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  return config;
}

async function saveBrowserSettings(input = {}) {
  const current = await loadConfig();
  input = input || {};
  const hasBrowserPath = Object.prototype.hasOwnProperty.call(input, 'browserPath');
  const hasBrowserProfileDir = Object.prototype.hasOwnProperty.call(input, 'browserProfileDir');
  const config = normalizeConfig({
    ...current,
    browserPath: hasBrowserPath ? input.browserPath : current.browserPath,
    browserProfileDir: hasBrowserProfileDir ? input.browserProfileDir : current.browserProfileDir
  });

  await fs.mkdir(path.dirname(CONFIG_PATH), { recursive: true });
  await fs.writeFile(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  return config;
}

function resolveOutputDir(outputDir) {
  const safeDir = String(outputDir || DEFAULT_CONFIG.outputDir).trim() || DEFAULT_CONFIG.outputDir;
  return path.isAbsolute(safeDir) ? safeDir : path.resolve(ROOT_DIR, safeDir);
}

module.exports = {
  ALLOWED_METHODS,
  CONFIG_PATH,
  DEFAULT_CONFIG,
  ROOT_DIR,
  loadConfig,
  normalizeConfig,
  normalizeRows,
  resolveOutputDir,
  saveBrowserSettings,
  saveConfig,
  validateConfig
};
