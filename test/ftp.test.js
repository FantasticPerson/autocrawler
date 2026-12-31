'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');

const { parseFtpUrl, testFtpConnection, uploadCrawlResult } = require('../lib/ftp');

function createMockClient(handler) {
  const calls = [];
  const client = {
    ftp: { verbose: true },
    async access(options) {
      calls.push(['access', options]);
      await handler.access(options);
    },
    async cd(dir) {
      calls.push(['cd', dir]);
    },
    async ensureDir(dir) {
      calls.push(['ensureDir', dir]);
    },
    async uploadFrom(source, remoteName) {
      calls.push(['uploadFrom', source, remoteName]);
      if (typeof source === 'string') {
        await handler.upload(source, remoteName);
      } else {
        const chunks = [];
        await new Promise((resolve, reject) => {
          source.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
          source.on('end', resolve);
          source.on('error', reject);
        });
        await handler.upload(Buffer.concat(chunks), remoteName);
      }
    },
    async pwd() {
      return '/';
    },
    close() {
      calls.push(['close']);
    }
  };
  return { client, calls };
}

test('FTP 地址解析支持默认端口、显式端口与路径', () => {
  assert.deepEqual(parseFtpUrl('ftp://127.0.0.1'), {
    host: '127.0.0.1',
    port: 21,
    secure: false,
    basePath: ''
  });
  assert.deepEqual(parseFtpUrl('ftp://127.0.0.1:1001/upload/results/'), {
    host: '127.0.0.1',
    port: 1001,
    secure: false,
    basePath: '/upload/results'
  });
  assert.deepEqual(parseFtpUrl('ftps://ftp.example.test'), {
    host: 'ftp.example.test',
    port: 990,
    secure: true,
    basePath: ''
  });
  assert.throws(() => parseFtpUrl('http://127.0.0.1'), /ftp/);
});

test('FTP 上传 JSON 结果到远程目录并隐藏密码', async () => {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const dir = await fs.mkdtemp(path.join(tmpRoot, 'ftp-json-test-'));
  const filePath = path.join(dir, 'crawl-20261231-120000-abcd1234.json');
  await fs.writeFile(filePath, '{"ok":true}', 'utf8');

  const uploaded = {};
  const logs = [];
  const mock = createMockClient({
    async access() {},
    async upload(source, remoteName) {
      uploaded[remoteName] = await fs.readFile(source, 'utf8');
    }
  });

  try {
    const result = await uploadCrawlResult({
      ftpConfig: {
        enabled: true,
        url: 'ftp://127.0.0.1:1001',
        user: 'root',
        password: 'secret-pass',
        remoteDir: '/results'
      },
      resultFilePath: filePath,
      attachmentFiles: [],
      log: (message) => logs.push(message),
      Client: function MockClient() { return mock.client; }
    });

    assert.equal(result.ok, true);
    assert.equal(result.remotePath, '/results/crawl-20261231-120000-abcd1234.json');
    assert.equal(result.fileName, 'crawl-20261231-120000-abcd1234.json');
    assert.equal(result.sizeBytes, '{"ok":true}'.length);
    assert.deepEqual(uploaded, { 'crawl-20261231-120000-abcd1234.json': '{"ok":true}' });

    const accessCall = mock.calls.find((call) => call[0] === 'access');
    assert.equal(accessCall[1].host, '127.0.0.1');
    assert.equal(accessCall[1].port, 1001);
    assert.equal(accessCall[1].user, 'root');
    assert.equal(accessCall[1].password, 'secret-pass');
    assert.ok(mock.calls.some((call) => call[0] === 'ensureDir' && call[1] === '/results'));
    assert.ok(mock.calls.some((call) => call[0] === 'close'));
    assert.ok(logs.some((line) => line.includes('FTP 上传完成')));
    assert.ok(!logs.join('\n').includes('secret-pass'));
    assert.ok(!JSON.stringify(result).includes('secret-pass'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('带附件时上传 ZIP 结果包', async () => {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const dir = await fs.mkdtemp(path.join(tmpRoot, 'ftp-zip-test-'));
  const filePath = path.join(dir, 'crawl-test.json');
  const attachmentDir = path.join(dir, 'attachments', 'run1');
  await fs.mkdir(attachmentDir, { recursive: true });
  await fs.writeFile(filePath, '{"detail":true}', 'utf8');
  await fs.writeFile(path.join(attachmentDir, '年报.txt'), 'report-body', 'utf8');

  const uploaded = {};
  const mock = createMockClient({
    async access() {},
    async upload(source, remoteName) {
      uploaded[remoteName] = source;
    }
  });

  try {
    const result = await uploadCrawlResult({
      ftpConfig: {
        enabled: true,
        url: 'ftp://127.0.0.1:1001',
        user: 'root',
        password: 'secret-pass',
        remoteDir: '/results'
      },
      resultFilePath: filePath,
      attachmentFiles: ['attachments/run1/年报.txt'],
      Client: function MockClient() { return mock.client; }
    });

    assert.equal(result.ok, true);
    assert.equal(result.fileName, 'crawl-test.zip');
    assert.equal(result.remotePath, '/results/crawl-test.zip');
    const stream = uploaded['crawl-test.zip'];
    assert.ok(Buffer.isBuffer(stream));
    assert.equal(stream.subarray(0, 2).toString('utf8'), 'PK');
    assert.ok(stream.includes(Buffer.from('crawl-test.json')));
    assert.ok(stream.includes(Buffer.from('attachments/run1/年报.txt')));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('FTP 连接失败时返回可见错误且不泄露密码', async () => {
  const tmpRoot = path.resolve(__dirname, '..', '.tmp');
  await fs.mkdir(tmpRoot, { recursive: true });
  const dir = await fs.mkdtemp(path.join(tmpRoot, 'ftp-fail-test-'));
  const filePath = path.join(dir, 'crawl-test.json');
  await fs.writeFile(filePath, '{}', 'utf8');
  const logs = [];
  const mock = createMockClient({
    async access() {
      throw new Error('530 Login incorrect for secret-pass');
    },
    async upload() {}
  });

  try {
    const result = await uploadCrawlResult({
      ftpConfig: {
        enabled: true,
        url: 'ftp://127.0.0.1:1001',
        user: 'root',
        password: 'secret-pass',
        remoteDir: '/results'
      },
      resultFilePath: filePath,
      log: (message) => logs.push(message),
      Client: function MockClient() { return mock.client; }
    });
    assert.equal(result.ok, false);
    assert.match(result.error.message, /530 Login incorrect/);
    assert.ok(!result.error.message.includes('secret-pass'));
    assert.ok(!logs.join('\n').includes('secret-pass'));
    assert.ok(mock.calls.some((call) => call[0] === 'close'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('测试 FTP 连接返回目录信息，错误经脱敏抛出', async () => {
  const okClient = createMockClient({ async access() {}, async upload() {} });
  const ok = await testFtpConnection({
    url: 'ftp://127.0.0.1:1001',
    user: 'root',
    password: 'secret-pass'
  }, { Client: function MockClient() { return okClient.client; } });
  assert.equal(ok.ok, true);
  assert.equal(ok.host, '127.0.0.1');
  assert.equal(ok.port, 1001);

  const failClient = createMockClient({
    async access() {
      throw new Error('connect ECONNREFUSED secret-pass');
    },
    async upload() {}
  });
  await assert.rejects(
    () => testFtpConnection({
      url: 'ftp://127.0.0.1:1001',
      user: 'root',
      password: 'secret-pass'
    }, { Client: function MockClient() { return failClient.client; } }),
    (error) => error.status === 502
      && /ECONNREFUSED/.test(error.message)
      && !error.message.includes('secret-pass')
  );
});
