# Member Scraper

Scrapes member data from the CyberAB.org catalog in two phases:
1. **URL Collection** - Gathers all member detail page URLs
2. **Data Extraction** - Visits each URL and extracts contact information

## Setup

```bash
npm install
```

## Usage

### Step 1: Collect Member URLs

**Single browser (simple):**
```bash
npm run collect-urls

# Or with page range for manual parallelization:
node collect-urls.js --start=1 --end=50 --node=worker1
```

**Parallel collection (faster):**
```bash
npm run collect-parallel

# Customize parallelization:
node collect-urls-parallel.js --browsers=8 --headless
```

Collected URLs are saved to `./collected-urls/all-member-urls.json`

### Step 2: Scrape Member Data

**Single browser:**
```bash
npm run scrape-members
```

**Parallel scraping (faster):**
```bash
npm run scrape-parallel

# Or customize:
node scrape-members.js --workers=8 --headless

# Resume interrupted scraping:
node scrape-members.js --workers=4 --headless --resume
```

Extracted data is saved to `./scraped-data/members.json`

## Command Line Options

### collect-urls.js
| Option | Description |
|--------|-------------|
| `--start=N` | Start from page N |
| `--end=N` | Stop at page N |
| `--node=ID` | Node identifier for output files |

### collect-urls-parallel.js
| Option | Description |
|--------|-------------|
| `--browsers=N` | Number of parallel browsers (default: 4) |
| `--total-pages=N` | Total pages to scrape (auto-detected if not set) |
| `--headless` | Run in headless mode |

### scrape-members.js
| Option | Description |
|--------|-------------|
| `--input=FILE` | Custom input JSON file |
| `--resume` | Resume from last progress |
| `--workers=N` | Number of parallel browser workers (default: 1) |
| `--headless` | Run in headless mode (default when workers > 1) |
| `--no-headless` | Force visible browser windows |
| `--delay=MS` | Delay between requests per worker (default: 300) |

## Output Format

### members.json
```json
{
  "totalMembers": 150,
  "scrapedAt": "2025-01-25T12:00:00.000Z",
  "members": [
    {
      "url": "https://cyberab.org/...",
      "name": "Company Name",
      "email": "contact@example.com",
      "phone": "+1-234-567-8900",
      "address": "123 Main St, City, ST 12345, USA",
      "addressParts": {
        "street": "123 Main St",
        "cityStateZip": "City, ST 12345",
        "country": "USA"
      },
      "website": "https://example.com",
      "scrapedAt": "2025-01-25T12:00:00.000Z"
    }
  ]
}
```

## Browserbase Cloud Scraping (Recommended)

Use Browserbase for cloud-based scraping with automatic IP rotation to avoid rate limiting.

### Setup

1. Sign up at [browserbase.com](https://browserbase.com)
2. Get your API key and Project ID from the dashboard
3. Set environment variables:

```bash
export BROWSERBASE_API_KEY="your_api_key_here"
export BROWSERBASE_PROJECT_ID="your_project_id_here"
```

### Usage

```bash
# Run with 8 parallel cloud browsers (each gets unique IP)
npm run scrape-browserbase

# Or customize:
node scrape-members-browserbase.js --workers=8 --resume

# Test locally without Browserbase:
node scrape-members-browserbase.js --workers=2 --local
```

### Benefits
- **No IP rate limiting** - Each worker gets a unique IP address
- **Higher parallelism** - Safe to use 8+ workers since IPs are distributed
- **Faster delays** - Can use 500ms delays instead of 2000ms
- **Anti-detection** - Browserbase handles fingerprinting and stealth

### scrape-members-browserbase.js Options
| Option | Description |
|--------|-------------|
| `--workers=N` | Number of parallel browser sessions (default: 4) |
| `--delay=MS` | Delay between requests (default: 500) |
| `--resume` | Resume from last progress |
| `--local` | Fall back to local browsers (for testing) |

## Parallel Execution on Multiple Machines

For distributed scraping across multiple nodes:

**Node 1:**
```bash
node collect-urls.js --start=1 --end=50 --node=node1
```

**Node 2:**
```bash
node collect-urls.js --start=51 --end=100 --node=node2
```

Then combine the output files manually or use the parallel script on a single machine for simpler operation.
