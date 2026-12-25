'use strict';

// Puts Python's own archive in vendor/, which the build packs into the app. It
// is one file there, so the app opens no slower, and is unpacked on first use.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { source } = require('../runner');

module.exports = async () => {
  const token = process.env.GH_TOKEN;
  // The token is only for listing releases, so it goes to GitHub's API alone.
  const fetcher = (url, options) => fetch(url, token && url.startsWith('https://api.github.com/')
    ? { ...options, headers: { ...options.headers, Authorization: `Bearer ${token}` } } : options);
  const { url, sha } = await source('python', fetcher);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Python could not be downloaded (HTTP ${response.status}).`);
  const data = Buffer.from(await response.arrayBuffer());
  if (crypto.createHash('sha256').update(data).digest('hex') !== sha.toLowerCase()) throw new Error('Python did not match its SHA-256.');
  const folder = path.join(__dirname, '..', 'vendor');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'python.tar.gz'), data);
  console.log(`  • packed Python (${Math.round(data.length / 1048576)} MB)`);
};
