/**
 * Parallel URL Collection Orchestrator
 * 
 * Spawns multiple browser instances to collect URLs in parallel.
 * Each instance handles a different page range.
 * 
 * Usage:
 *   node collect-urls-parallel.js                    # 4 parallel browsers
 *   node collect-urls-parallel.js --browsers=8       # 8 parallel browsers
 *   node collect-urls-parallel.js --total-pages=100  # If you know total pages
 */

import { chromium } from 'playwright';
import fs from 'fs/promises';
import path from 'path';

const BASE_URL = 'https://cyberab.org/Catalog#!/c/s/Results/Format/list/Page/{PAGE}/Size/9/Sort/NameAscending?typeId=5';
const OUTPUT_DIR = './collected-urls';

function parseArgs() {
  const args = process.argv.slice(2);
  const config = {
    browsers: 4,
    totalPages: null, // Will be detected if not provided
    headless: false
  };

  for (const arg of args) {
    if (arg.startsWith('--browsers=')) {
      config.browsers = parseInt(arg.split('=')[1], 10);
    } else if (arg.startsWith('--total-pages=')) {
      config.totalPages = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--headless') {
      config.headless = true;
    }
  }

  return config;
}

async function detectTotalPages(browser) {
  console.log('🔍 Detecting total number of pages...');
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    await page.goto(BASE_URL.replace('{PAGE}', '1'));
    await page.waitForLoadState('networkidle');
    await page.waitForSelector('.col-12.mb-3.pointer', { state: 'visible', timeout: 10000 });

    // Look for pagination info - typically shows "Page X of Y" or similar
    // Try to find the last page number from pagination
    const paginationText = await page.evaluate(() => {
      // Look for pagination elements
      const paginator = document.querySelector('.pagination, .pager, [class*="pagination"]');
      if (paginator) {
        const lastPageBtn = paginator.querySelector('li:last-child a, button:last-child');
        if (lastPageBtn) return lastPageBtn.textContent;
      }
      
      // Alternative: look for "of X" pattern
      const text = document.body.innerText;
      const match = text.match(/of\s+(\d+)\s*pages?/i) || text.match(/page\s+\d+\s+of\s+(\d+)/i);
      return match ? match[1] : null;
    });

    if (paginationText && !isNaN(parseInt(paginationText))) {
      await context.close();
      return parseInt(paginationText);
    }

    // Fallback: binary search to find last page
    console.log('   Pagination not found, using binary search...');
    let low = 1, high = 200;
    
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      await page.goto(BASE_URL.replace('{PAGE}', mid));
      await page.waitForLoadState('networkidle');
      
      try {
        await page.waitForSelector('.col-12.mb-3.pointer', { state: 'visible', timeout: 5000 });
        low = mid;
      } catch {
        high = mid - 1;
      }
    }

    await context.close();
    return low;

  } catch (e) {
    console.log('⚠️  Could not detect total pages, defaulting to 50');
    await context.close();
    return 50;
  }
}

async function collectUrlsFromPage(page, pageNumber) {
  const urls = [];
  const pageUrl = BASE_URL.replace('{PAGE}', pageNumber);

  await page.goto(pageUrl);
  await page.waitForLoadState('networkidle');

  try {
    await page.waitForSelector('.col-12.mb-3.pointer', { state: 'visible', timeout: 10000 });
  } catch (e) {
    return { urls: [], hasResults: false };
  }

  const resultCards = page.locator('.col-12.mb-3.pointer');
  const count = await resultCards.count();

  for (let i = 0; i < count; i++) {
    try {
      await resultCards.nth(i).click();
      await page.waitForSelector('.btn.btn-lg.btn-primary', { state: 'visible', timeout: 5000 });

      const detailsBtn = page.locator('.btn.btn-lg.btn-primary').first();
      const btnHref = await detailsBtn.evaluate(el => {
        const parentLink = el.closest('a');
        return parentLink ? parentLink.href : null;
      });

      if (btnHref) {
        urls.push(btnHref);
      }

      await page.waitForTimeout(200);
    } catch (e) {
      // Skip failed items
    }
  }

  return { urls, hasResults: true };
}

async function workerTask(workerId, pages, headless) {
  console.log(`🔧 Worker ${workerId} starting (pages: ${pages[0]}-${pages[pages.length - 1]})`);
  
  const browser = await chromium.launch({ headless });
  const context = await browser.newContext();
  const page = await context.newPage();
  
  const collectedUrls = [];

  for (const pageNum of pages) {
    try {
      const { urls, hasResults } = await collectUrlsFromPage(page, pageNum);
      collectedUrls.push(...urls);
      console.log(`   Worker ${workerId}: Page ${pageNum} - collected ${urls.length} URLs (total: ${collectedUrls.length})`);
      
      if (!hasResults) {
        console.log(`   Worker ${workerId}: No results on page ${pageNum}, stopping`);
        break;
      }
    } catch (e) {
      console.log(`   Worker ${workerId}: Error on page ${pageNum}: ${e.message}`);
    }
  }

  await browser.close();
  console.log(`✅ Worker ${workerId} complete: ${collectedUrls.length} URLs`);
  
  return collectedUrls;
}

async function main() {
  const config = parseArgs();
  console.log('🚀 Starting parallel URL collection...');
  console.log(`   Browsers: ${config.browsers}, Headless: ${config.headless}`);

  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  // First, detect total pages if not provided
  const browser = await chromium.launch({ headless: true });
  const totalPages = config.totalPages || await detectTotalPages(browser);
  await browser.close();
  
  console.log(`📊 Total pages to scrape: ${totalPages}`);

  // Distribute pages across workers
  const pagesPerWorker = Math.ceil(totalPages / config.browsers);
  const workerPages = [];
  
  for (let i = 0; i < config.browsers; i++) {
    const start = i * pagesPerWorker + 1;
    const end = Math.min((i + 1) * pagesPerWorker, totalPages);
    if (start <= totalPages) {
      workerPages.push(Array.from({ length: end - start + 1 }, (_, j) => start + j));
    }
  }

  console.log(`📋 Work distribution:`);
  workerPages.forEach((pages, i) => {
    console.log(`   Worker ${i}: pages ${pages[0]}-${pages[pages.length - 1]}`);
  });

  // Run workers in parallel
  const startTime = Date.now();
  const results = await Promise.all(
    workerPages.map((pages, i) => workerTask(i, pages, config.headless))
  );

  // Combine all results
  const allUrls = results.flat();
  const uniqueUrls = [...new Set(allUrls)];
  
  const duration = ((Date.now() - startTime) / 1000).toFixed(1);
  
  console.log(`\n✅ Parallel collection complete!`);
  console.log(`   Duration: ${duration}s`);
  console.log(`   Total URLs: ${allUrls.length}`);
  console.log(`   Unique URLs: ${uniqueUrls.length}`);

  // Save combined results
  const outputFile = path.join(OUTPUT_DIR, 'all-member-urls.json');
  await fs.writeFile(outputFile, JSON.stringify({
    totalUrls: uniqueUrls.length,
    collectedAt: new Date().toISOString(),
    durationSeconds: parseFloat(duration),
    browsers: config.browsers,
    urls: uniqueUrls
  }, null, 2));

  console.log(`   Saved to: ${outputFile}`);
}

main();
