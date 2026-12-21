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

  const summary = {
    ok: true,
    status: result.response.status,
    contentType: result.response.contentType,
    durationMs: result.durationMs,
    outputFile: result.outputFile
  };

  if (result.pagination && result.pagination.enabled) {
    summary.pagination = {
      total: result.pagination.total,
      totalPages: result.pagination.totalPages,
      requestedPages: result.pagination.requestedPages,
      itemCount: result.pagination.itemCount
    };
  }

  if (result.detail && result.detail.enabled) {
    summary.detail = {
      total: result.detail.total,
      succeeded: result.detail.succeeded,
      failed: result.detail.failed,
      skipped: result.detail.skipped
    };
  }

  console.log(JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  const code = error.code || 'CRAWL_FAILED';
  console.error(`[${timestamp()}] ${code}: ${error.message}`);
  if (error.details && error.details.response) {
    console.error(JSON.stringify(error.details.response, null, 2));
  }
  process.exitCode = 1;
});
