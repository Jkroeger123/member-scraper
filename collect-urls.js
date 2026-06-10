/**
 * Member URL Collection Script
 * 
 * Collects all member detail URLs from the cyberab.org catalog.
 * Can be run with page range arguments for parallel execution across multiple nodes.
 * 
 * Usage:
 *   node collect-urls.js                    # Collect all pages
 *   node collect-urls.js --start=1 --end=10 # Collect pages 1-10 only
 *   node collect-urls.js --start=11 --end=20 # Collect pages 11-20 only
 */

import { chromium } from 'playwright';
import fs from 'fs/promises';
import path from 'path';

const BASE_URL = 'https://cyberab.org/Catalog#!/c/s/Results/Format/list/Page/{PAGE}/Size/9/Sort/NameAscending?typeId=5';
const OUTPUT_DIR = './collected-urls';

// Parse command line arguments
function parseArgs() {
  const args = process.argv.slice(2);
  const config = {
    startPage: 1,
    endPage: null, // null means go until last page
    nodeId: 'default'
  };

  for (const arg of args) {
    if (arg.startsWith('--start=')) {
      config.startPage = parseInt(arg.split('=')[1], 10);
    } else if (arg.startsWith('--end=')) {
      config.endPage = parseInt(arg.split('=')[1], 10);
    } else if (arg.startsWith('--node=')) {
      config.nodeId = arg.split('=')[1];
    }
  }

  return config;
}

async function collectUrlsFromPage(page, pageNumber) {
  const urls = [];
  const pageUrl = BASE_URL.replace('{PAGE}', pageNumber);
  
  console.log(`📄 Navigating to page ${pageNumber}...`);
  await page.goto(pageUrl);
  await page.waitForLoadState('networkidle');
  
  // Wait for results to load
  try {
    await page.waitForSelector('.col-12.mb-3.pointer', { state: 'visible', timeout: 10000 });
  } catch (e) {
    console.log(`⚠️  No results found on page ${pageNumber}`);
    return { urls: [], isLastPage: true };
  }

  const resultCards = page.locator('.col-12.mb-3.pointer');
  const count = await resultCards.count();
  console.log(`   Found ${count} results on page ${pageNumber}`);

  for (let i = 0; i < count; i++) {
    try {
      // Click on the result card to open details panel
      await resultCards.nth(i).click();
      
      // Wait for the details button to appear
      await page.waitForSelector('.btn.btn-lg.btn-primary', { state: 'visible', timeout: 5000 });
      
      // Extract the href from the details button
      const detailsBtn = page.locator('.btn.btn-lg.btn-primary').first();
      const btnHref = await detailsBtn.evaluate(el => {
        const parentLink = el.closest('a');
        return parentLink ? parentLink.href : null;
      });

      if (btnHref) {
        urls.push(btnHref);
        console.log(`   ✓ Collected URL ${i + 1}/${count}: ${btnHref}`);
      }
      
      // Small delay to avoid overwhelming the server
      await page.waitForTimeout(300);
      
    } catch (e) {
      console.log(`   ⚠️  Failed to extract URL for item ${i + 1}: ${e.message}`);
    }
  }

  // Check if there's a next page by looking at the next button state
  const nextButton = page.locator('button:has(i.fa-angle-right)').nth(1);
  let isLastPage = false;
  
  try {
    isLastPage = await nextButton.isDisabled();
  } catch (e) {
    // If button doesn't exist, assume last page
    isLastPage = true;
  }

  return { urls, isLastPage };
}

async function main() {
  const config = parseArgs();
  console.log('🚀 Starting URL collection...');
  console.log(`   Config: startPage=${config.startPage}, endPage=${config.endPage || 'auto'}, nodeId=${config.nodeId}`);

  // Ensure output directory exists
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();

  const allUrls = [];
  let currentPage = config.startPage;
  let isLastPage = false;

  try {
    while (!isLastPage) {
      // Check if we've exceeded the end page limit
      if (config.endPage && currentPage > config.endPage) {
        console.log(`📍 Reached configured end page (${config.endPage})`);
        break;
      }

      const { urls, isLastPage: lastPage } = await collectUrlsFromPage(page, currentPage);
      allUrls.push(...urls);
      isLastPage = lastPage;

      if (isLastPage) {
        console.log(`📍 Reached last page (${currentPage})`);
      } else {
        currentPage++;
      }

      // Save progress after each page
      const progressFile = path.join(OUTPUT_DIR, `urls-node-${config.nodeId}-progress.json`);
      await fs.writeFile(progressFile, JSON.stringify({
        nodeId: config.nodeId,
        startPage: config.startPage,
        currentPage,
        urlCount: allUrls.length,
        urls: allUrls,
        lastUpdated: new Date().toISOString()
      }, null, 2));
    }

    // Save final results
    const outputFile = path.join(OUTPUT_DIR, `urls-node-${config.nodeId}.json`);
    await fs.writeFile(outputFile, JSON.stringify({
      nodeId: config.nodeId,
      startPage: config.startPage,
      endPage: currentPage,
      totalUrls: allUrls.length,
      urls: allUrls,
      completedAt: new Date().toISOString()
    }, null, 2));

    console.log(`\n✅ Collection complete!`);
    console.log(`   Total URLs collected: ${allUrls.length}`);
    console.log(`   Saved to: ${outputFile}`);

  } catch (error) {
    console.error('❌ Error during collection:', error);
    
    // Save whatever we collected so far
    const errorFile = path.join(OUTPUT_DIR, `urls-node-${config.nodeId}-error.json`);
    await fs.writeFile(errorFile, JSON.stringify({
      nodeId: config.nodeId,
      error: error.message,
      urlsCollectedBeforeError: allUrls.length,
      urls: allUrls,
      failedAt: new Date().toISOString()
    }, null, 2));
    
  } finally {
    await browser.close();
  }
}

main();
