/**
 * Convert members.json to CSV format
 * 
 * Usage:
 *   node json-to-csv.js                              # Uses default input/output
 *   node json-to-csv.js --input=custom.json          # Custom input file
 *   node json-to-csv.js --output=output.csv          # Custom output file
 *   node json-to-csv.js --exclude-errors             # Skip failed scrapes
 */

import fs from 'fs/promises';
import path from 'path';

const DEFAULT_INPUT = './scraped-data/members.json';
const DEFAULT_OUTPUT = './scraped-data/members.csv';

// CSV column schema - consistent order for all rows
const CSV_COLUMNS = [
  'name',
  'email',
  'phone',
  'website',
  'company',
  'address',
  'street',
  'city_state_zip',
  'country',
  'linkedin',
  'twitter',
  'facebook',
  'url',
  'scraped_at',
  'error'
];

function parseArgs() {
  const args = process.argv.slice(2);
  const config = {
    inputFile: DEFAULT_INPUT,
    outputFile: DEFAULT_OUTPUT,
    excludeErrors: false
  };

  for (const arg of args) {
    if (arg.startsWith('--input=')) {
      config.inputFile = arg.split('=')[1];
    } else if (arg.startsWith('--output=')) {
      config.outputFile = arg.split('=')[1];
    } else if (arg === '--exclude-errors') {
      config.excludeErrors = true;
    }
  }

  return config;
}

// Escape CSV value (handle commas, quotes, newlines)
function escapeCSV(value) {
  if (value === null || value === undefined) {
    return '';
  }
  
  const str = String(value);
  
  // If contains comma, quote, or newline, wrap in quotes and escape internal quotes
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  
  return str;
}

// Extract social link by platform
function getSocialLink(socialLinks, platform) {
  if (!Array.isArray(socialLinks)) return '';
  const link = socialLinks.find(l => l.platform === platform);
  return link ? link.url : '';
}

// Convert a member object to CSV row
function memberToRow(member) {
  return [
    member.name || '',
    member.email || '',
    member.phone || '',
    member.website || '',
    member.company || '',
    member.address || '',
    member.addressParts?.street || '',
    member.addressParts?.cityStateZip || '',
    member.addressParts?.country || '',
    getSocialLink(member.socialLinks, 'linkedin'),
    getSocialLink(member.socialLinks, 'twitter'),
    getSocialLink(member.socialLinks, 'facebook'),
    member.url || '',
    member.scrapedAt || '',
    member.error || ''
  ].map(escapeCSV).join(',');
}

async function main() {
  const config = parseArgs();
  
  console.log('📊 Converting JSON to CSV...');
  console.log(`   Input:  ${config.inputFile}`);
  console.log(`   Output: ${config.outputFile}`);

  // Load JSON
  let data;
  try {
    const content = await fs.readFile(config.inputFile, 'utf-8');
    data = JSON.parse(content);
  } catch (e) {
    console.error(`❌ Failed to read input file: ${e.message}`);
    process.exit(1);
  }

  const members = data.members || data;
  
  if (!Array.isArray(members)) {
    console.error('❌ Invalid JSON structure: expected "members" array');
    process.exit(1);
  }

  console.log(`   Total records: ${members.length}`);

  // Filter out errors if requested
  let filteredMembers = members;
  if (config.excludeErrors) {
    filteredMembers = members.filter(m => !m.error);
    console.log(`   After filtering errors: ${filteredMembers.length}`);
  }

  // Count stats
  const withEmail = filteredMembers.filter(m => m.email && m.email.length > 0).length;
  const withPhone = filteredMembers.filter(m => m.phone && m.phone.length > 0).length;
  const withErrors = members.filter(m => m.error).length;

  // Generate CSV
  const headerRow = CSV_COLUMNS.join(',');
  const dataRows = filteredMembers.map(memberToRow);
  const csvContent = [headerRow, ...dataRows].join('\n');

  // Write output
  try {
    await fs.writeFile(config.outputFile, csvContent, 'utf-8');
  } catch (e) {
    console.error(`❌ Failed to write output file: ${e.message}`);
    process.exit(1);
  }

  console.log(`\n✅ CSV created successfully!`);
  console.log(`   Output: ${config.outputFile}`);
  console.log(`   Rows: ${filteredMembers.length}`);
  console.log(`   With email: ${withEmail}`);
  console.log(`   With phone: ${withPhone}`);
  if (withErrors > 0) {
    console.log(`   Errors (${config.excludeErrors ? 'excluded' : 'included'}): ${withErrors}`);
  }
}

main();
