/**
 * Member Data Scraping Script
 * 
 * Reads collected member URLs and extracts detailed information.
 * Supports parallel processing with multiple browser workers.
 * Saves results to a local JSON file with progress tracking.
 * 
 * Usage:
 *   node scrape-members.js                           # Single browser
 *   node scrape-members.js --workers=4 --headless    # 4 parallel browsers
 *   node scrape-members.js --input=custom-urls.json  # Custom input file
 *   node scrape-members.js --resume                  # Resume from last progress
 */

import { chromium } from 'playwright';
import fs from 'fs/promises';
import path from 'path';

const DEFAULT_INPUT = './collected-urls/all-member-urls.json';
const OUTPUT_DIR = './scraped-data';
const OUTPUT_FILE = 'members.json';
const PROGRESS_FILE = 'scrape-progress.json';

function parseArgs() {
  const args = process.argv.slice(2);
  const config = {
    inputFile: DEFAULT_INPUT,
    resume: false,
    workers: 1,
    headless: true,
    delay: 1500,        // ms between requests per worker (conservative default)
    maxRetries: 3,      // retries on rate limit
    backoffMultiplier: 2, // exponential backoff multiplier
    maxDelay: 15000     // max delay cap in ms
  };

  for (const arg of args) {
    if (arg.startsWith('--input=')) {
      config.inputFile = arg.split('=')[1];
    } else if (arg === '--resume') {
      config.resume = true;
    } else if (arg.startsWith('--workers=')) {
      config.workers = parseInt(arg.split('=')[1], 10);
    } else if (arg === '--headless') {
      config.headless = true;
    } else if (arg === '--no-headless') {
      config.headless = false;
    } else if (arg.startsWith('--delay=')) {
      config.delay = parseInt(arg.split('=')[1], 10);
    } else if (arg.startsWith('--retries=')) {
      config.maxRetries = parseInt(arg.split('=')[1], 10);
    } else if (arg.startsWith('--max-delay=')) {
      config.maxDelay = parseInt(arg.split('=')[1], 10);
    }
  }

  return config;
}

async function extractMemberData(page, url, workerId = 0) {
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

    // Wait for the main content to load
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

      // Extract address (special handling for multi-line)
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

      // Extract email
      extracted.email = extractContactField('fa-envelope');

      // Extract phone
      extracted.phone = extractContactField('fa-phone');

      // Extract website
      extracted.website = extractContactField('fa-globe');

      // Try to extract company name if separate from person name
      try {
        const companyElement = document.querySelector('.company-name, [class*="company"], h2');
        if (companyElement && companyElement !== nameHeading) {
          extracted.company = companyElement.textContent.trim();
        }
      } catch (e) {
        // Company name not found separately
      }

      // Extract any additional info from the page
      try {
        // Look for description or bio
        const descElement = document.querySelector('.description, .bio, [class*="about"]');
        if (descElement) {
          extracted.description = descElement.textContent.trim();
        }

        // Look for categories or tags
        const tags = document.querySelectorAll('.badge, .tag, .category');
        if (tags.length > 0) {
          extracted.tags = Array.from(tags).map(t => t.textContent.trim());
        }

        // Look for social links
        const socialLinks = document.querySelectorAll('a[href*="linkedin"], a[href*="twitter"], a[href*="facebook"]');
        if (socialLinks.length > 0) {
          extracted.socialLinks = Array.from(socialLinks).map(a => ({
            platform: a.href.includes('linkedin') ? 'linkedin' : 
                      a.href.includes('twitter') ? 'twitter' : 
                      a.href.includes('facebook') ? 'facebook' : 'other',
            url: a.href
          }));
        }
      } catch (e) {
        // Additional info extraction failed
      }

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

// Worker function for parallel processing with rate limit handling
async function workerTask(workerId, urls, config, progressCallback) {
  console.log(`🔧 Worker ${workerId} starting with ${urls.length} URLs`);
  
  const browser = await chromium.launch({ headless: config.headless });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
  });
  const page = await context.newPage();
  
  const results = [];
  let successCount = 0;
  let errorCount = 0;
  let rateLimitCount = 0;
  let currentDelay = config.delay;
  const maxRetries = config.maxRetries || 3;
  const backoffMultiplier = config.backoffMultiplier || 2;
  const maxDelay = config.maxDelay || 10000;

  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    let retries = 0;
    let result = null;
    
    while (retries <= maxRetries) {
      try {
        result = await extractMemberData(page, url, workerId);
        
        // Handle rate limiting with exponential backoff
        if (result.rateLimited) {
          rateLimitCount++;
          retries++;
          
          if (retries <= maxRetries) {
            // Exponential backoff
            const waitTime = Math.min(currentDelay * Math.pow(backoffMultiplier, retries), maxDelay);
            console.log(`   Worker ${workerId} [${i + 1}/${urls.length}] 🚫 Rate limited, waiting ${waitTime}ms (retry ${retries}/${maxRetries})`);
            await page.waitForTimeout(waitTime);
            
            // Increase base delay for future requests when rate limited
            currentDelay = Math.min(currentDelay * 1.5, maxDelay);
            continue;
          }
        } else if (result.success) {
          // Successful request - gradually reduce delay back to normal
          currentDelay = Math.max(config.delay, currentDelay * 0.9);
        }
        
        break; // Success or non-retryable error
        
      } catch (e) {
        result = {
          success: false,
          data: { url, error: e.message, scrapedAt: new Date().toISOString() }
        };
        break;
      }
    }
    
    results.push({ url, ...result });
    
    if (result.success) {
      successCount++;
      console.log(`   Worker ${workerId} [${i + 1}/${urls.length}] ✓ ${result.data.name || 'Unknown'}`);
    } else if (result.rateLimited) {
      errorCount++;
      console.log(`   Worker ${workerId} [${i + 1}/${urls.length}] 🚫 Rate limited (exhausted retries)`);
    } else {
      errorCount++;
      console.log(`   Worker ${workerId} [${i + 1}/${urls.length}] ⚠️ ${result.data.error}`);
    }
    
    // Report progress
    progressCallback(workerId, url, result);
    
    // Delay between requests (adaptive based on rate limiting)
    if (i < urls.length - 1) {
      await page.waitForTimeout(currentDelay);
    }
  }

  await browser.close();
  console.log(`✅ Worker ${workerId} complete: ${successCount} success, ${errorCount} errors, ${rateLimitCount} rate limits hit`);
  
  return results;
}

// Single-threaded mode (original behavior)
async function runSingleWorker(urls, config, progress, outputDir) {
  const browser = await chromium.launch({ headless: config.headless });
  const context = await browser.newContext();
  const page = await context.newPage();

  const startTime = Date.now();
  let successCount = 0;
  let errorCount = 0;

  try {
    for (let i = 0; i < urls.length; i++) {
      const url = urls[i];
      const overallProgress = progress.processedUrls.length + i + 1;

      console.log(`\n📄 [${overallProgress}/${progress.processedUrls.length + urls.length}] Processing: ${url}`);

      const result = await extractMemberData(page, url);

      if (result.success) {
        console.log(`   ✓ Extracted: ${result.data.name || 'Unknown'}`);
        if (result.data.email) console.log(`     Email: ${result.data.email}`);
        if (result.data.phone) console.log(`     Phone: ${result.data.phone}`);
        successCount++;
      } else {
        console.log(`   ⚠️ Error: ${result.data.error}`);
        errorCount++;
      }

      // Update progress
      progress.processedUrls.push(url);
      progress.members.push(result.data);
      progress.lastUpdated = new Date().toISOString();

      // Save progress every 10 items or on last item
      if (i % 10 === 9 || i === urls.length - 1) {
        await saveProgress(outputDir, progress);
        await saveMembers(outputDir, progress.members);
        console.log(`   💾 Progress saved (${progress.members.length} total members)`);
      }

      // Delay between requests
      if (i < urls.length - 1) {
        await page.waitForTimeout(config.delay);
      }
    }

  } finally {
    await browser.close();
  }

  return { successCount, errorCount, duration: Date.now() - startTime };
}

// Parallel mode with multiple workers
async function runParallelWorkers(urls, config, progress, outputDir) {
  const numWorkers = config.workers;
  const urlsPerWorker = Math.ceil(urls.length / numWorkers);
  
  // Distribute URLs across workers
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

  // Shared state for progress tracking (with mutex via queue)
  const completedResults = [];
  let totalProcessed = 0;
  
  const progressCallback = (workerId, url, result) => {
    completedResults.push({ url, result });
    totalProcessed++;
    
    // Save progress periodically (every 20 items across all workers)
    if (totalProcessed % 20 === 0) {
      // Async save - fire and forget to not block workers
      const allMembers = progress.members.concat(
        completedResults.map(r => r.result.data)
      );
      saveMembers(outputDir, allMembers).catch(() => {});
    }
  };

  const startTime = Date.now();

  // Run all workers in parallel
  const workerResults = await Promise.all(
    workerUrls.map((urlList, i) => workerTask(i, urlList, config, progressCallback))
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

  // Final save
  await saveProgress(outputDir, progress);
  await saveMembers(outputDir, progress.members);

  return { successCount, errorCount, duration: Date.now() - startTime };
}

async function main() {
  const config = parseArgs();
  console.log('🚀 Starting member data scraping...');
  console.log(`   Input: ${config.inputFile}`);
  console.log(`   Workers: ${config.workers}`);
  console.log(`   Headless: ${config.headless}`);
  console.log(`   Resume: ${config.resume}`);

  // Ensure output directory exists
  await fs.mkdir(OUTPUT_DIR, { recursive: true });

  // Load URLs to process
  let urls;
  try {
    const inputContent = await fs.readFile(config.inputFile, 'utf-8');
    const inputData = JSON.parse(inputContent);
    urls = inputData.urls || inputData;
    console.log(`📋 Loaded ${urls.length} URLs to process`);
  } catch (e) {
    console.error(`❌ Failed to load input file: ${e.message}`);
    console.log(`   Make sure to run the URL collection script first.`);
    console.log(`   Expected file: ${config.inputFile}`);
    process.exit(1);
  }

  // Load existing progress if resuming
  let progress = { processedUrls: [], members: [], lastUpdated: null };
  if (config.resume) {
    progress = await loadProgress(OUTPUT_DIR);
    console.log(`📂 Resuming: ${progress.processedUrls.length} URLs already processed`);
  }

  // Filter out already processed URLs
  const processedSet = new Set(progress.processedUrls);
  const urlsToProcess = urls.filter(url => !processedSet.has(url));
  console.log(`📊 URLs remaining: ${urlsToProcess.length}`);

  if (urlsToProcess.length === 0) {
    console.log('✅ All URLs already processed!');
    return;
  }

  let stats;
  
  try {
    if (config.workers > 1) {
      // Parallel mode
      stats = await runParallelWorkers(urlsToProcess, config, progress, OUTPUT_DIR);
    } else {
      // Single worker mode
      stats = await runSingleWorker(urlsToProcess, config, progress, OUTPUT_DIR);
    }

    const duration = (stats.duration / 1000).toFixed(1);

    console.log(`\n✅ Scraping complete!`);
    console.log(`   Duration: ${duration}s`);
    console.log(`   Success: ${stats.successCount}`);
    console.log(`   Errors: ${stats.errorCount}`);
    console.log(`   Total members: ${progress.members.length}`);
    console.log(`   Output: ${path.join(OUTPUT_DIR, OUTPUT_FILE)}`);

  } catch (error) {
    console.error('\n❌ Fatal error:', error.message);
    // Save whatever we have
    await saveProgress(OUTPUT_DIR, progress);
    await saveMembers(OUTPUT_DIR, progress.members);
    console.log('   💾 Progress saved before exit');
  }
}

main();
