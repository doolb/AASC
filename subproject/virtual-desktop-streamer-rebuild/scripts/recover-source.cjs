#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { execFileSync } = require('node:child_process');

const rootDir = path.resolve(__dirname, '..');
const srcDir = process.argv[2] || path.join(rootDir, 'src', 'VirtualDesktop.Streamer');
const reportPath = path.join(rootDir, 'artifacts', 'reports', 'source-recovery.json');

const proj = path.join(rootDir, 'tools', 'SourceRecovery', 'SourceRecovery.csproj');
const dll = path.join(rootDir, 'tools', 'SourceRecovery', 'bin', 'Release', 'net10.0', 'SourceRecovery.dll');

execFileSync('dotnet', ['build', proj, '-c', 'Release', '-v', 'quiet'], { stdio: 'inherit' });
execFileSync('dotnet', [dll, srcDir, reportPath], { stdio: 'inherit' });
