'use strict';

const fsp = require('fs/promises');
const path = require('path');
const yazl = require('yazl');
const { Client } = require('basic-ftp');

const DEFAULT_TIMEOUT_MS = 30000;

function createFtpError(message, code = 'FTP_ERROR', status) {
  const error = new Error(message);
  error.code = code;
  if (status) {
    error.status = status;
  }
  return error;
}

function normalizeRemoteDir(value) {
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

function normalizeFtpInput(input = {}) {
  const value = input && typeof input === 'object' ? input : {};
  return {
    enabled: Boolean(value.enabled),
    url: String(value.url || '').trim(),
    user: String(value.user || '').trim(),
    password: String(value.password == null ? '' : value.password),
    remoteDir: normalizeRemoteDir(value.remoteDir)
  };
}

function decodePathSafe(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseFtpUrl(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) {
    throw createFtpError('请填写 FTP 地址', 'FTP_CONFIG_INVALID', 400);
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw createFtpError('FTP 地址格式不正确，例如 ftp://192.168.1.10:21', 'FTP_CONFIG_INVALID', 400);
  }
  if (!['ftp:', 'ftps:'].includes(url.protocol)) {
    throw createFtpError('FTP 地址仅支持 ftp:// 或 ftps://', 'FTP_CONFIG_INVALID', 400);
  }
  if (!url.hostname) {
    throw createFtpError('FTP 地址缺少主机名', 'FTP_CONFIG_INVALID', 400);
  }
  const secure = url.protocol === 'ftps:';
  const port = url.port ? Number(url.port) : (secure ? 990 : 21);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw createFtpError('FTP 端口不合法', 'FTP_CONFIG_INVALID', 400);
  }
  const basePath = url.pathname && url.pathname !== '/'
    ? normalizeRemoteDir(decodePathSafe(url.pathname))
    : '';
  return { host: url.hostname, port, secure, basePath };
}

function sanitizeFtpMessage(error, password) {
  let message = error && error.message ? String(error.message) : String(error || 'FTP 操作失败');
  const secret = String(password || '');
  if (secret) {
    message = message.split(secret).join('***');
  }
  message = message.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (message.length > 500) {
    message = `${message.slice(0, 500)}...`;
  }
  return message || 'FTP 操作失败';
}

function joinRemotePath(remoteDir, fileName) {
  const dir = normalizeRemoteDir(remoteDir) || '/';
  const safeName = path.posix.basename(String(fileName || '').replace(/\\/g, '/'));
  if (!safeName || safeName === '.' || safeName === '..') {
    throw createFtpError('上传文件名不合法', 'FTP_FILENAME_INVALID', 400);
  }
  return dir === '/' ? `/${safeName}` : `${dir}/${safeName}`;
}

function buildResultZipStream(resultFilePath, attachments) {
  const zip = new yazl.ZipFile();
  zip.addFile(resultFilePath, path.basename(resultFilePath));
  for (const entry of attachments) {
    zip.addFile(entry.absoluteFile, entry.entryName);
  }
  zip.end();
  return zip.outputStream;
}

function createClient(ClientClass, timeoutMs) {
  const client = new ClientClass(timeoutMs || DEFAULT_TIMEOUT_MS);
  if (client && client.ftp && Object.prototype.hasOwnProperty.call(client.ftp, 'verbose')) {
    client.ftp.verbose = false;
  }
  return client;
}

async function testFtpConnection(ftpConfig, options = {}) {
  const ftp = normalizeFtpInput(ftpConfig);
  const parsed = parseFtpUrl(ftp.url);
  if (!ftp.user) {
    throw createFtpError('请填写 FTP 用户名', 'FTP_CONFIG_INVALID', 400);
  }
  const ClientClass = options.Client || Client;
  const client = createClient(ClientClass, options.timeoutMs);
  try {
    await client.access({
      host: parsed.host,
      port: parsed.port,
      user: ftp.user,
      password: ftp.password,
      secure: parsed.secure
    });
    let directory = parsed.basePath || '/';
    try {
      directory = await client.pwd();
    } catch {
      // 部分服务器不支持 PWD 时使用默认目录。
    }
    return {
      ok: true,
      host: parsed.host,
      port: parsed.port,
      directory,
      message: `连接成功（${parsed.host}:${parsed.port}，目录 ${directory}）`
    };
  } catch (error) {
    const code = error && error.code ? String(error.code) : 'FTP_CONNECT_FAILED';
    throw createFtpError(sanitizeFtpMessage(error, ftp.password), code, 502);
  } finally {
    try {
      client.close();
    } catch {
      // 关闭连接失败不影响测试结果。
    }
  }
}

async function uploadCrawlResult({
  ftpConfig,
  resultFilePath,
  attachmentFiles = [],
  log = () => {},
  Client: ClientClass = Client,
  timeoutMs
}) {
  const ftp = normalizeFtpInput(ftpConfig);
  if (!ftp.enabled) {
    return null;
  }
  const startedAt = Date.now();
  let parsed = null;
  let remotePath = '';
  try {
    parsed = parseFtpUrl(ftp.url);
    if (!ftp.user) {
      throw createFtpError('请填写 FTP 用户名', 'FTP_CONFIG_INVALID', 400);
    }
    if (!resultFilePath) {
      throw createFtpError('结果文件为空', 'FTP_RESULT_MISSING', 400);
    }
    const resultStat = await fsp.stat(resultFilePath).catch(() => null);
    if (!resultStat || !resultStat.isFile()) {
      throw createFtpError('结果文件不存在', 'FTP_RESULT_MISSING', 404);
    }

    const baseDir = path.resolve(path.dirname(resultFilePath));
    const existingAttachments = [];
    for (const relativeFile of Array.isArray(attachmentFiles) ? attachmentFiles : []) {
      const absoluteFile = path.resolve(baseDir, relativeFile);
      if (!absoluteFile.startsWith(`${baseDir}${path.sep}`)) {
        continue;
      }
      try {
        const stat = await fsp.stat(absoluteFile);
        if (stat.isFile()) {
          existingAttachments.push({
            absoluteFile,
            entryName: String(relativeFile).split(path.sep).join('/')
          });
        }
      } catch {
        // 附件不存在时跳过，只上传结果 JSON。
      }
    }

    const useZip = existingAttachments.length > 0;
    const fileName = useZip
      ? `${path.basename(resultFilePath, path.extname(resultFilePath))}.zip`
      : path.basename(resultFilePath);
    const remoteDir = ftp.remoteDir || parsed.basePath || '/';
    remotePath = joinRemotePath(remoteDir, fileName);
    const sizeBytes = useZip ? null : resultStat.size;

    log(`开始上传结果到 FTP：${parsed.host}:${parsed.port} ${remotePath}`);
    const client = createClient(ClientClass, timeoutMs);
    let stream = null;
    try {
      await client.access({
        host: parsed.host,
        port: parsed.port,
        user: ftp.user,
        password: ftp.password,
        secure: parsed.secure
      });
      if (remoteDir && remoteDir !== '/') {
        await client.ensureDir(remoteDir);
      } else if (typeof client.cd === 'function') {
        await client.cd('/');
      }
      if (useZip) {
        stream = buildResultZipStream(resultFilePath, existingAttachments);
        await client.uploadFrom(stream, fileName);
      } else {
        await client.uploadFrom(resultFilePath, fileName);
      }
    } finally {
      if (stream) {
        try {
          stream.destroy();
        } catch {
          // 流已关闭时忽略。
        }
      }
      try {
        client.close();
      } catch {
        // 关闭连接失败不影响上传结果。
      }
    }

    const durationMs = Date.now() - startedAt;
    const uploadedAt = new Date().toISOString();
    log(`FTP 上传完成：${remotePath}${sizeBytes == null ? '' : `（${sizeBytes} 字节）`}`);
    return {
      ok: true,
      host: parsed.host,
      port: parsed.port,
      fileName,
      remotePath,
      sizeBytes,
      durationMs,
      uploadedAt
    };
  } catch (error) {
    const message = sanitizeFtpMessage(error, ftp.password);
    const code = error && error.code ? String(error.code) : 'FTP_UPLOAD_FAILED';
    log(`FTP 上传失败：${message}`);
    return {
      ok: false,
      host: parsed ? parsed.host : '',
      port: parsed ? parsed.port : null,
      fileName: remotePath ? path.posix.basename(remotePath) : '',
      remotePath,
      sizeBytes: null,
      durationMs: Date.now() - startedAt,
      uploadedAt: new Date().toISOString(),
      error: { code, message }
    };
  }
}

module.exports = {
  parseFtpUrl,
  sanitizeFtpMessage,
  testFtpConnection,
  uploadCrawlResult
};
