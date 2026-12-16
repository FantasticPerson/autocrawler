'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

class BrowserLaunchError extends Error {
  constructor(message, code = 'BROWSER_LAUNCH_FAILED', details = {}) {
    super(message);
    this.name = 'BrowserLaunchError';
    this.code = code;
    this.details = details;
  }
}

function expandHome(value, home = os.homedir()) {
  const input = String(value || '').trim();
  if (!input) {
    return '';
  }
  if (input === '~') {
    return home;
  }
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return path.join(home, input.slice(2));
  }
  return input;
}

function getCandidatePaths(options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const home = options.home || os.homedir();
  const candidates = [];

  const add = (candidate) => {
    if (candidate && !candidates.includes(candidate)) {
      candidates.push(candidate);
    }
  };

  if (platform === 'darwin') {
    add('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    add('/Applications/Chromium.app/Contents/MacOS/Chromium');
    add('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
    add(path.join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'));
    add(path.join(home, 'Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'));
  } else if (platform === 'win32') {
    const appRoots = [
      env.ProgramFiles,
      env.ProgramW6432,
      env['ProgramFiles(x86)']
    ].filter(Boolean);
    const localRoots = [
      env.LOCALAPPDATA,
      env.USERPROFILE ? path.win32.join(env.USERPROFILE, 'AppData', 'Local') : ''
    ].filter(Boolean);

    for (const root of localRoots) {
      add(path.win32.join(root, 'Qaxbrowser', 'Application', 'qaxbrowser.exe'));
    }
    for (const root of appRoots) {
      add(path.win32.join(root, 'Qaxbrowser', 'Application', 'qaxbrowser.exe'));
    }

    const roots = appRoots.concat(localRoots);
    for (const root of roots) {
      add(path.win32.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      add(path.win32.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
      add(path.win32.join(root, 'Chromium', 'Application', 'chrome.exe'));
    }
  } else {
    add('/usr/bin/google-chrome');
    add('/usr/bin/google-chrome-stable');
    add('/usr/bin/chromium');
    add('/usr/bin/chromium-browser');
  }

  return candidates;
}

async function isExecutableFile(filePath) {
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) {
      return false;
    }
    if (process.platform !== 'win32') {
      await fsp.access(filePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

async function findBrowserPath(configuredPath, options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const home = options.home || os.homedir();
  const configured = expandHome(configuredPath, home);
  const candidates = configured
    ? [path.resolve(configured)]
    : getCandidatePaths({ platform, env, home });

  for (const candidate of candidates) {
    if (await isExecutableFile(candidate)) {
      return candidate;
    }
  }

  if (configured) {
    throw new BrowserLaunchError(`浏览器程序不存在或不可执行：${candidates[0]}`, 'BROWSER_NOT_FOUND', {
      candidates
    });
  }

  throw new BrowserLaunchError(
    '未检测到公安浏览器、Chrome、Edge 或 Chromium，请在高级设置中填写浏览器程序路径。Windows 公安浏览器默认位于 %LOCALAPPDATA%\\Qaxbrowser\\Application\\qaxbrowser.exe。',
    'BROWSER_NOT_FOUND',
    { candidates }
  );
}

function resolveProfileDir(profileDirInput, options = {}) {
  const home = options.home || os.homedir();
  const expanded = expandHome(profileDirInput, home);
  if (!expanded) {
    return path.join(home, '.autoplay-browser-profile');
  }
  return path.resolve(expanded);
}

function normalizeStartUrl(startUrl) {
  const value = String(startUrl || '').trim();
  if (!value) {
    return '';
  }

  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // 启动时忽略非法 URL，不阻塞浏览器打开。
  }

  return '';
}

function buildLaunchArgs({ port = 9222, profileDir, startUrl = '' } = {}) {
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--remote-allow-origins=*',
    '--no-first-run',
    '--no-default-browser-check'
  ];

  const normalizedStartUrl = normalizeStartUrl(startUrl);
  if (normalizedStartUrl) {
    args.push(normalizedStartUrl);
  }

  return args;
}

async function launchBrowser({
  browserPath = '',
  browserProfileDir = '',
  startUrl = '',
  cdpPort = 9222
} = {}) {
  const executable = await findBrowserPath(browserPath);
  const profileDir = resolveProfileDir(browserProfileDir);
  try {
    await fsp.mkdir(profileDir, { recursive: true });
  } catch (error) {
    throw new BrowserLaunchError(`无法创建浏览器 Profile 目录：${error.message}`, 'BROWSER_LAUNCH_FAILED', {
      browserProfileDir: profileDir
    });
  }

  const args = buildLaunchArgs({ port: cdpPort, profileDir, startUrl });
  let child;

  try {
    child = spawn(executable, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    });
  } catch (error) {
    throw new BrowserLaunchError(`启动浏览器失败：${error.message}`, 'BROWSER_LAUNCH_FAILED', {
      browserPath: executable
    });
  }

  await new Promise((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      child.removeListener('spawn', onSpawn);
      child.removeListener('error', onError);
    };

    const onSpawn = () => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve();
    };

    const onError = (error) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(new BrowserLaunchError(`启动浏览器失败：${error.message}`, 'BROWSER_LAUNCH_FAILED', {
        browserPath: executable
      }));
    };

    child.once('spawn', onSpawn);
    child.once('error', onError);
  });

  child.unref();

  return {
    pid: child.pid,
    browserPath: executable,
    browserProfileDir: profileDir,
    startUrl: normalizeStartUrl(startUrl)
  };
}

module.exports = {
  BrowserLaunchError,
  buildLaunchArgs,
  expandHome,
  findBrowserPath,
  getCandidatePaths,
  launchBrowser,
  normalizeStartUrl,
  resolveProfileDir
};
