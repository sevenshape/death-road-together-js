#!/usr/bin/env node
'use strict';
// `npm test`: every tests/*.test.js under plain Node, one after the other; stops at the first that fails.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const dir = path.join(__dirname, '..', 'tests');
const files = fs.readdirSync(dir).filter(f => f.endsWith('.test.js')).sort();
for (const f of files) {
    process.stdout.write(`${f}: `);
    execFileSync(process.execPath, [path.join(dir, f)], { stdio: 'inherit' });
}
console.log(`${files.length} test files passed`);
