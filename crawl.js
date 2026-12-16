'use strict';

const { loadConfig } = require('./lib/config');
const { runCrawl } = require('./lib/crawler');

function timestamp() {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

async function main() {
  const config = await loadConfig();
  const result = await runCrawl(config, {
    log(message) {
      console.log(`[${timestamp()}] ${message}`);
    }
  });

  console.log(JSON.stringify({
    ok: true,
    status: result.response.status,
    contentType: result.response.contentType,
    durationMs: result.durationMs,
    outputFile: result.outputFile
  }, null, 2));
}

main().catch((error) => {
  const code = error.code || 'CRAWL_FAILED';
  console.error(`[${timestamp()}] ${code}: ${error.message}`);
  if (error.details && error.details.response) {
    console.error(JSON.stringify(error.details.response, null, 2));
  }
  process.exitCode = 1;
});
