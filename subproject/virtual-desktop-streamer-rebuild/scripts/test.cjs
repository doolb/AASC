#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const rootDir = path.resolve(__dirname, '..');
const { originalFile } = require('./dependency-folder.cjs');

const rebuiltExe = process.argv[2] || path.join(rootDir, 'src', 'VirtualDesktop.Streamer', 'bin', 'Release', 'net471', 'VirtualDesktop.Streamer.exe');
const origExe = process.argv[3] || originalFile(rootDir);
const reportPath = path.join(rootDir, 'artifacts', 'reports', 'compatibility-test.json');

const proj = path.join(rootDir, 'tools', 'CompatibilityTests', 'CompatibilityTests.csproj');
const dll = path.join(rootDir, 'tools', 'CompatibilityTests', 'bin', 'Release', 'net10.0', 'CompatibilityTests.dll');

execFileSync('dotnet', ['build', proj, '-c', 'Release', '-v', 'quiet'], { stdio: 'inherit' });
execFileSync('dotnet', [dll, rebuiltExe, origExe, reportPath], { stdio: 'inherit' });
