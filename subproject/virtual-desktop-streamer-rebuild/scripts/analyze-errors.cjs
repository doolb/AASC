#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const rootDir = path.resolve(__dirname, '..');
const logFile = process.argv[2];
const outJson = process.argv[3];
const prevJson = process.argv[4];
if (!logFile || !outJson) {
  console.error('用法: node scripts/analyze-errors.cjs <logFile> <outJson> [prevJson]');
  process.exit(2);
}

const analyzerProj = path.join(rootDir, 'tools', 'BuildErrorAnalyzer', 'BuildErrorAnalyzer.csproj');
const analyzerDll = path.join(rootDir, 'tools', 'BuildErrorAnalyzer', 'bin', 'Release', 'net10.0', 'BuildErrorAnalyzer.dll');
if (!fs.existsSync(analyzerDll)) {
  execFileSync('dotnet', ['build', analyzerProj, '-c', 'Release', '-v', 'quiet'], { stdio: 'inherit' });
}
const args = [analyzerDll, logFile, outJson];
if (prevJson) args.push(prevJson);
execFileSync('dotnet', args, { stdio: 'inherit' });
