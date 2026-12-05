'use strict';

const express = require('express');
const path = require('path');

const app = express();
const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = '0.0.0.0';

// Do not expose server, database migrations, Edge Functions, tests, or dotfiles publicly
const BLOCKED_FILES = new Set([
  '/server.js', '/package.json', '/package-lock.json', '/bun.lock',
  '/schema.sql', '/AYIFIN_SUPERADMIN_PRO_MIGRATION.sql', '/AYIFIN_AUTH_SECURITY_MIGRATION.sql',
  '/metadata.json', '/README.md',
]);
const BLOCKED_PREFIXES = ['/migrations', '/supabase', '/tests'];
app.use((req, res, next) => {
  const p = req.path || '';
  if (
    BLOCKED_FILES.has(p) ||
    BLOCKED_PREFIXES.some(prefix => p === prefix || p.startsWith(prefix + '/')) ||
    p.split('/').some(seg => seg.startsWith('.') && seg.length > 1)
  ) {
    return res.status(404).send('Not found');
  }
  next();
});

app.use(express.static(__dirname, { index: 'index.html' }));

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`AYIFIN server listening on http://${HOST}:${PORT}`);
});
