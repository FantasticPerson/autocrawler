'use strict';

const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  buildLaunchArgs,
  expandHome,
  findBrowserPath,
  getCandidatePaths,
  launchBrowser,
  normalizeStartUrl,
  resolveProfileDir
} = require('../lib/browser');
const { normalizeConfig } = require('../lib/config');

test('浏览器路径和 Profile 配置字段会被标准化', () => {
  const config = normalizeConfig({
    pageUrl: 'https://example.test/home',
    apiUrl: '/api/list',
    browserPath: '  C:\\Program Files\\PoliceBrowser\\browser.exe  ',
    browserProfileDir: '  ~/.autoplay-browser-profile  '
  });

  assert.equal(config.browserPath, 'C:\\Program Files\\PoliceBrowser\\browser.exe');
  assert.equal(config.browserProfileDir, '~/.autoplay-browser-profile');
});

test('展开 Home 目录并解析独立 Profile 目录', () => {
  const home = path.join(os.tmpdir(), 'autoplay-home');

  assert.equal(expandHome('~', home), home);
  assert.equal(expandHome('~/profile', home), path.join(home, 'profile'));
  assert.equal(resolveProfileDir('~/profile', { home }), path.resolve(path.join(home, 'profile')));
  assert.equal(resolveProfileDir('', { home }), path.join(home, '.autoplay-browser-profile'));
});

test('仅允许 HTTP / HTTPS 地址作为启动页', () => {
  assert.equal(normalizeStartUrl('https://example.test/home'), 'https://example.test/home');
  assert.equal(normalizeStartUrl('http://example.test'), 'http://example.test/');
  assert.equal(normalizeStartUrl('file:///etc/passwd'), '');
  assert.equal(normalizeStartUrl('javascript:alert(1)'), '');
  assert.equal(normalizeStartUrl('http://[invalid'), '');
  assert.equal(normalizeStartUrl('   '), '');
});

test('启动参数包含 CDP 端口、独立 Profile 与可选启动页', () => {
  const args = buildLaunchArgs({
    port: 9333,
    profileDir: '/tmp/autoplay-profile',
    startUrl: 'https://example.test/home'
  });

  assert.ok(args.includes('--remote-debugging-port=9333'));
  assert.ok(args.includes('--user-data-dir=/tmp/autoplay-profile'));
  assert.ok(args.includes('--remote-allow-origins=*'));
  assert.ok(args.includes('--no-first-run'));
  assert.ok(args.includes('--no-default-browser-check'));
  assert.equal(args[args.length - 1], 'https://example.test/home');

  const withoutUrl = buildLaunchArgs({
    profileDir: '/tmp/autoplay-profile',
    startUrl: 'file:///etc/passwd'
  });
  assert.equal(withoutUrl.length, 5);
});

test('候选路径覆盖 macOS 与 Windows 的公安浏览器 / Chrome / Edge', () => {
  const darwin = getCandidatePaths({ platform: 'darwin', env: {}, home: '/Users/demo' });
  assert.ok(darwin.includes('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'));
  assert.ok(darwin.includes('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'));

  const win = getCandidatePaths({
    platform: 'win32',
    env: {
      ProgramFiles: 'C:\\Program Files',
      ProgramW6432: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
      LOCALAPPDATA: 'C:\\Users\\win10\\AppData\\Local'
    },
    home: 'C:\\Users\\win10'
  });
  assert.equal(win[0], 'C:\\Users\\win10\\AppData\\Local\\Qaxbrowser\\Application\\qaxbrowser.exe');
  assert.ok(win.includes('C:\\Program Files\\Qaxbrowser\\Application\\qaxbrowser.exe'));
  assert.ok(win.includes('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'));
  assert.ok(win.includes('C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'));
  assert.ok(win.includes('C:\\Users\\win10\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe'));
  assert.equal(new Set(win).size, win.length);

  const winFallback = getCandidatePaths({
    platform: 'win32',
    env: { USERPROFILE: 'C:\\Users\\win10' },
    home: 'C:\\Users\\win10'
  });
  assert.equal(winFallback[0], 'C:\\Users\\win10\\AppData\\Local\\Qaxbrowser\\Application\\qaxbrowser.exe');
});

test('识别存在的浏览器路径并拒绝不存在的路径', async () => {
  assert.equal(await findBrowserPath(process.execPath), path.resolve(process.execPath));

  await assert.rejects(
    () => findBrowserPath(path.join(os.tmpdir(), `autoplay-missing-browser-${process.pid}`)),
    (error) => error.code === 'BROWSER_NOT_FOUND'
  );
});

test('Profile 路径不可创建时返回明确的启动错误', async () => {
  await assert.rejects(
    () => launchBrowser({
      browserPath: process.execPath,
      browserProfileDir: __filename
    }),
    (error) => error.code === 'BROWSER_LAUNCH_FAILED' && error.message.includes('Profile')
  );
});
