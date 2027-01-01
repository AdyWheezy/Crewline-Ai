#!/usr/bin/env node
// Kept to words that every Node understands, so an old one can still say what is wrong.
var needs = require('../package.json').engines.node.replace(/[^0-9.]/g, '').split('.').map(Number);
var has = process.versions.node.split('.').map(Number);
if (has[0] < needs[0] || (has[0] === needs[0] && has[1] < needs[1])) {
  console.error('Crewline needs Node ' + needs[0] + '.' + needs[1] + ' or newer. This is Node ' + process.versions.node + '.\nGet a newer one from https://nodejs.org, then try again.');
  process.exit(1);
}
if (!require('fs').existsSync(require('path').join(__dirname, '..', 'dist', 'main.js'))) {
  console.error('Crewline is not built yet. Run "npm run build" first.');
  process.exit(1);
}
// Node keeps what it worked out about the program, so the next start is quicker.
require('module').enableCompileCache();
require('../dist/main.js').run();
