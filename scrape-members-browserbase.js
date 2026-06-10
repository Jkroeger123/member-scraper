/**
 * Member Data Scraping Script - Browserbase Edition
 * 
 * Uses Browserbase's cloud browser infrastructure for:
 * - Automatic IP rotation (avoids rate limiting)
 * - Parallel browser sessions across their infrastructure
 * - Anti-detection and fingerprint management
 * 
 * Setup:
 *   1. Sign up at https://browserbase.com
 *   2. Get your API key from the dashboard
 *   3. Create a .env file with BROWSERBASE_API_KEY and BROWSERBASE_PROJECT_ID
 * 
 * Usage:
 *   node scrape-members-browserbase.js --workers=8
 *   node scrape-members-browserbase.js --workers=4 --resume
 */

import 'dotenv/config';
import { chromium } from 'playwright';
import fs from 'fs/promises';
import path from 'path';

const DEFAULT_INPUT = './collected-urls/all-member-urls.json';
const OUTPUT_DIR = './scraped-data';
const OUTPUT_FILE = 'members.json';
const PROGRESS_FILE = 'scrape-progress.json';

// Browserbase connection config
const BROWSERBASE_API_KEY = process.env.BROWSERBASE_API_KEY;
const BROWSERBASE_PROJECT_ID = process.env.BROWSERBASE_PROJECT_ID;

function parseArgs() {
  const args = process.argv.slice(2);
  const config = {
    inputFile: DEFAULT_INPUT,
    resume: false,
    workers: 1,           // Default to 1 for free plan
    delay: 1000,          // Reasonable delay without proxies
    maxRetries: 2,
    useBrowserbase: true,
    useProxies: false,    // Proxies require paid plan
    sequential: false     // Process URLs one session at a time (free plan friendly)
  };

  for (const arg of args) {
    if (arg.startsWith('--input=')) {
      config.inputFile = arg.split('=')[1];
    } else if (arg === '--resume') {
      config.resume = true;
    } else if (arg.startsWith('--workers=')) {
      config.workers = parseInt(arg.split('=')[1], 10);
    } else if (arg.startsWith('--delay=')) {
      config.delay = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--local') {
      config.useBrowserbase = false;
    } else if (arg === '--proxies') {
      config.useProxies = true; // Enable for paid plan
    } else if (arg === '--sequential') {
      config.sequential = true; // Run one session at a time
    }
  }

  // Free plan: force single worker if not using proxies
  if (config.useBrowserbase && !config.useProxies && config.workers > 1) {
    console.log('⚠️  Free plan detected (no --proxies flag). Forcing single worker.');
    console.log('   For parallel workers, upgrade to paid plan and add --proxies flag.\n');
    config.workers = 1;
  }

  return config;
}

async function createBrowserbaseSession(useProxies = false) {
  // Create a new session via Browserbase API
  const sessionConfig = {
    projectId: BROWSERBASE_PROJECT_ID
  };
  
  // Only enable proxies if on paid plan
  if (useProxies) {
    sessionConfig.proxies = true;
  }

  const response = await fetch('https://www.browserbase.com/v1/sessions', {
    method: 'POST',
    headers: {
      'x-bb-api-key': BROWSERBASE_API_KEY,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(sessionConfig)
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to create Browserbase session: ${response.status} - ${error}`);
  }

  const session = await response.json();
  return session;
}

async function connectToBrowserbase(session) {
  // Connect to Browserbase via CDP
  const wsUrl = `wss://connect.browserbase.com?apiKey=${BROWSERBASE_API_KEY}&sessionId=${session.id}`;
  const browser = await chromium.connectOverCDP(wsUrl);
  return browser;
}

async function extractMemberData(page, url) {
  try {
    const response = await page.goto(url, { timeout: 30000 });
    
    // Check for rate limiting (403 Forbidden)
    if (response && response.status() === 403) {
      return {
        success: false,
        rateLimited: true,
        data: {
          url,
          error: '403 Forbidden - Rate limited',
          scrapedAt: new Date().toISOString()
        }
      };
    }

    await page.waitForLoadState('networkidle');
    await page.waitForSelector('h1', { timeout: 10000 });

    const data = await page.evaluate(() => {
      const extracted = {
        url: window.location.href,
        scrapedAt: new Date().toISOString()
      };

      // Extract name from heading
      const nameHeading = document.querySelector('h1.mt-0.mb-5') || document.querySelector('h1');
      extracted.name = nameHeading ? nameHeading.textContent.trim() : '';

      // Helper function to safely extract contact info
      const extractContactField = (iconClass) => {
        try {
          const icon = document.querySelector(`td i.${iconClass}`);
          if (icon) {
            const td = icon.closest('td');
            const nextTd = td?.nextElementSibling;
            const link = nextTd?.querySelector('a');
            return link ? link.textContent.trim() : '';
          }
        } catch (e) {
          return '';
        }
        return '';
      };

      // Extract address
      try {
        const buildingIcon = document.querySelector('td i.fa-building');
        if (buildingIcon) {
          const td = buildingIcon.closest('td');
          const nextTd = td?.nextElementSibling;
          const addressLink = nextTd?.querySelector('a');
          
          if (addressLink) {
            const divs = addressLink.querySelectorAll('div');
            const parts = Array.from(divs).map(div => div.textContent.trim()).filter(p => p.length > 0);
            extracted.address = parts.join(', ');
            extracted.addressParts = {
              street: parts[0] || '',
              cityStateZip: parts[1] || '',
              country: parts[2] || ''
            };
          }
        }
      } catch (e) {
        extracted.address = '';
      }

      extracted.email = extractContactField('fa-envelope');
      extracted.phone = extractContactField('fa-phone');
      extracted.website = extractContactField('fa-globe');

      // Try to extract company name
      try {
        const companyElement = document.querySelector('.company-name, [class*="company"], h2');
        if (companyElement && companyElement !== nameHeading) {
          extracted.company = companyElement.textContent.trim();
        }
      } catch (e) {}

      // Extract additional info
      try {
        const descElement = document.querySelector('.description, .bio, [class*="about"]');
        if (descElement) {
          extracted.description = descElement.textContent.trim();
        }

        const tags = document.querySelectorAll('.badge, .tag, .category');
        if (tags.length > 0) {
          extracted.tags = Array.from(tags).map(t => t.textContent.trim());
        }

        const socialLinks = document.querySelectorAll('a[href*="linkedin"], a[href*="twitter"], a[href*="facebook"]');
        if (socialLinks.length > 0) {
          extracted.socialLinks = Array.from(socialLinks).map(a => ({
            platform: a.href.includes('linkedin') ? 'linkedin' : 
                      a.href.includes('twitter') ? 'twitter' : 
                      a.href.includes('facebook') ? 'facebook' : 'other',
            url: a.href
          }));
        }
      } catch (e) {}

      return extracted;
    });

    return { success: true, data };

  } catch (error) {
    return {
      success: false,
      data: {
        url,
        error: error.message,
        scrapedAt: new Date().toISOString()
      }
    };
  }
}

async function loadProgress(outputDir) {
  try {
    const progressPath = path.join(outputDir, PROGRESS_FILE);
    const content = await fs.readFile(progressPath, 'utf-8');
    return JSON.parse(content);
  } catch {
    return { processedUrls: [], members: [], lastUpdated: null };
  }
}

async function saveProgress(outputDir, progress) {
  const progressPath = path.join(outputDir, PROGRESS_FILE);
  await fs.writeFile(progressPath, JSON.stringify(progress, null, 2));
}

async function saveMembers(outputDir, members) {
  const outputPath = path.join(outputDir, OUTPUT_FILE);
  await fs.writeFile(outputPath, JSON.stringify({
    totalMembers: members.length,
    scrapedAt: new Date().toISOString(),
    members
  }, null, 2));
}

// Browserbase worker - each worker gets its own browser session
async function browserbaseWorkerTask(workerId, urls, config, progressCallback) {
  console.log(`🌐 Worker ${workerId} creating Browserbase session...`);
  
  let browser;
  let session;
  
  try {
    // Create a new Browserbase session (unique IP only if proxies enabled)
    session = await createBrowserbaseSession(config.useProxies);
    console.log(`   Worker ${workerId} got session: ${session.id}${config.useProxies ? ' (with proxy)' : ''}`);
    
    browser = await connectToBrowserbase(session);
    const context = browser.contexts()[0] || await browser.newContext();
    const page = await context.newPage();

    const results = [];
    let successCount = 0;
    let errorCount = 0;

    for (let i = 0; i < urls.length; i++) {
      const url = urls[i];
      
      try {
        const result = await extractMemberData(page, url);
        results.push({ url, ...result });
        
        if (result.success) {
          successCount++;
          console.log(`   Worker ${workerId} [${i + 1}/${urls.length}] ✓ ${result.data.name || 'Unknown'}`);
        } else {
          errorCount++;
          console.log(`   Worker ${workerId} [${i + 1}/${urls.length}] ⚠️ ${result.data.error}`);
        }
        
        progressCallback(workerId, url, result);
        
        if (i < urls.length - 1) {
          await page.waitForTimeout(config.delay);
        }
        
      } catch (e) {
        errorCount++;
        const errorResult = {
          success: false,
          data: { url, error: e.message, scrapedAt: new Date().toISOString() }
        };
        results.push({ url, ...errorResult });
        progressCallback(workerId, url, errorResult);
        console.log(`   Worker ${workerId} [${i + 1}/${urls.length}] ❌ ${e.message}`);
      }
    }

    console.log(`✅ Worker ${workerId} complete: ${successCount} success, ${errorCount} errors`);
    return results;

  } catch (e) {
    console.error(`❌ Worker ${workerId} failed to initialize: ${e.message}`);
    return urls.map(url => ({
      url,
      success: false,
      data: { url, error: `Worker init failed: ${e.message}`, scrapedAt: new Date().toISOString() }
    }));
    
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
}

// Local worker fallback (for testing without Browserbase)
async function localWorkerTask(workerId, urls, config, progressCallback) {
  console.log(`🔧 Worker ${workerId} starting locally with ${urls.length} URLs`);
  
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
  });
  const page = await context.newPage();
  
  const results = [];
  let successCount = 0;
  let errorCount = 0;

  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    
    try {
      const result = await extractMemberData(page, url);
      results.push({ url, ...result });
      
      if (result.success) {
        successCount++;
        console.log(`   Worker ${workerId} [${i + 1}/${urls.length}] ✓ ${result.data.name || 'Unknown'}`);
      } else {
        errorCount++;
        console.log(`   Worker ${workerId} [${i + 1}/${urls.length}] ⚠️ ${result.data.error}`);
      }
      
      progressCallback(workerId, url, result);
      
      if (i < urls.length - 1) {
        await page.waitForTimeout(config.delay);
      }
      
    } catch (e) {
      errorCount++;
      const errorResult = {
        success: false,
        data: { url, error: e.message, scrapedAt: new Date().toISOString() }
      };
      results.push({ url, ...errorResult });
      progressCallback(workerId, url, errorResult);
      console.log(`   Worker ${workerId} [${i + 1}/${urls.length}] ❌ ${e.message}`);
    }
  }

  await browser.close();
  console.log(`✅ Worker ${workerId} complete: ${successCount} success, ${errorCount} errors`);
  
  return results;
}

async function runParallelWorkers(urls, config, progress, outputDir) {
  const numWorkers = config.workers;
  const urlsPerWorker = Math.ceil(urls.length / numWorkers);
  
  const workerUrls = [];
  for (let i = 0; i < numWorkers; i++) {
    const start = i * urlsPerWorker;
    const end = Math.min((i + 1) * urlsPerWorker, urls.length);
    if (start < urls.length) {
      workerUrls.push(urls.slice(start, end));
    }
  }

  console.log(`\n📊 Work distribution across ${workerUrls.length} workers:`);
  workerUrls.forEach((workerUrlList, i) => {
    console.log(`   Worker ${i}: ${workerUrlList.length} URLs`);
  });
  console.log('');

  const completedResults = [];
  let totalProcessed = 0;
  
  const progressCallback = (workerId, url, result) => {
    completedResults.push({ url, result });
    totalProcessed++;
    
    if (totalProcessed % 20 === 0) {
      const allMembers = progress.members.concat(
        completedResults.map(r => r.result.data)
      );
      saveMembers(outputDir, allMembers).catch(() => {});
    }
  };

  const startTime = Date.now();

  // Choose worker type based on config
  const workerFn = config.useBrowserbase ? browserbaseWorkerTask : localWorkerTask;
  
  // Run all workers in parallel
  const workerResults = await Promise.all(
    workerUrls.map((urlList, i) => workerFn(i, urlList, config, progressCallback))
  );

  // Combine all results
  const allResults = workerResults.flat();
  
  let successCount = 0;
  let errorCount = 0;
  
  for (const result of allResults) {
    if (result.success) {
      successCount++;
    } else {
      errorCount++;
    }
    progress.processedUrls.push(result.url);
    progress.members.push(result.data);
  }
  
  progress.lastUpdated = new Date().toISOString();

  await saveProgress(outputDir, progress);
  await saveMembers(outputDir, progress.members);

  return { successCount, errorCount, duration: Date.now() - startTime };
}

async function main() {
  const config = parseArgs();
  
  console.log('🚀 Starting member data scraping (Browserbase Edition)...');
  console.log(`   Input: ${config.inputFile}`);
  console.log(`   Workers: ${config.workers}`);
  console.log(`   Mode: ${config.useBrowserbase ? 'Browserbase (cloud)' : 'Local'}`);
  console.log(`   Proxies: ${config.useProxies ? 'Enabled (paid plan)' : 'Disabled (free plan)'}`);
  console.log(`   Delay: ${config.delay}ms`);
  console.log(`   Resume: ${config.resume}`);

  // Validate Browserbase config
  if (config.useBrowserbase) {
    if (!BROWSERBASE_API_KEY) {
      console.error('\n❌ BROWSERBASE_API_KEY environment variable not set!');
      console.log('   Set it with: export BROWSERBASE_API_KEY="your_api_key"');
      console.log('   Or run with --local flag to use local browsers');
      process.exit(1);
    }
    if (!BROWSERBASE_PROJECT_ID) {
      console.error('\n❌ BROWSERBASE_PROJECT_ID environment variable not set!');
      console.log('   Set it with: export BROWSERBASE_PROJECT_ID="your_project_id"');
      process.exit(1);
    }
    console.log(`   Browserbase API Key: ${BROWSERBASE_API_KEY.slice(0, 8)}...`);
    console.log(`   Project ID: ${BROWSERBASE_PROJECT_ID}`);
  }

  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  // Load URLs
  let urls;
  try {
    const inputContent = await fs.readFile(config.inputFile, 'utf-8');
    const inputData = JSON.parse(inputContent);
    urls = inputData.urls || inputData;
    console.log(`📋 Loaded ${urls.length} URLs to process`);
  } catch (e) {
    console.error(`❌ Failed to load input file: ${e.message}`);
    process.exit(1);
  }

  // Load progress if resuming
  let progress = { processedUrls: [], members: [], lastUpdated: null };
  if (config.resume) {
    progress = await loadProgress(OUTPUT_DIR);
    console.log(`📂 Resuming: ${progress.processedUrls.length} URLs already processed`);
  }

  // Filter processed URLs
  const processedSet = new Set(progress.processedUrls);
  const urlsToProcess = urls.filter(url => !processedSet.has(url));
  console.log(`📊 URLs remaining: ${urlsToProcess.length}`);

  if (urlsToProcess.length === 0) {
    console.log('✅ All URLs already processed!');
    return;
  }

  try {
    const stats = await runParallelWorkers(urlsToProcess, config, progress, OUTPUT_DIR);
    const duration = (stats.duration / 1000).toFixed(1);

    console.log(`\n✅ Scraping complete!`);
    console.log(`   Duration: ${duration}s`);
    console.log(`   Success: ${stats.successCount}`);
    console.log(`   Errors: ${stats.errorCount}`);
    console.log(`   Total members: ${progress.members.length}`);
    console.log(`   Output: ${path.join(OUTPUT_DIR, OUTPUT_FILE)}`);

  } catch (error) {
    console.error('\n❌ Fatal error:', error.message);
    await saveProgress(OUTPUT_DIR, progress);
    await saveMembers(OUTPUT_DIR, progress.members);
    console.log('   💾 Progress saved before exit');
  }
}

main();
