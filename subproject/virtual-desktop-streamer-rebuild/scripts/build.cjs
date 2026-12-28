#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

const rootDir = path.resolve(__dirname, '..');
const csproj = process.argv[2] || path.join(rootDir, 'src', 'VirtualDesktop.Streamer', 'VirtualDesktop.Streamer.csproj');
const round = process.argv[3] || `round-${Date.now()}`;
const prevReport = process.argv[4] || '';

const logsDir = path.join(rootDir, 'artifacts', 'logs');
const reportsDir = path.join(rootDir, 'artifacts', 'reports');
fs.mkdirSync(logsDir, { recursive: true });
fs.mkdirSync(reportsDir, { recursive: true });

const logFile = path.join(logsDir, `build-${round}.log`);
const reportFile = path.join(reportsDir, `build-${round}.json`);

const buildArgs = [
  'build',
  csproj,
  '-c', 'Release',
  '-p:EnableWindowsTargeting=true',
  '-p:UseSharedCompilation=false',
  '-v:minimal',
  '--no-incremental'
];

console.log(`[build.cjs] 开始构建 (${round}): dotnet ${buildArgs.join(' ')}`);
const start = Date.now();
const res = spawnSync('dotnet', buildArgs, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
const elapsed = ((Date.now() - start) / 1000).toFixed(1);
const combined = (res.stdout || '') + '\n' + (res.stderr || '');
fs.writeFileSync(logFile, combined, 'utf8');
console.log(`[build.cjs] 构建结束: exit=${res.status}, 耗时=${elapsed}s, 日志=${logFile}`);

// 运行错误统计
const analyzerProj = path.join(rootDir, 'tools', 'BuildErrorAnalyzer', 'BuildErrorAnalyzer.csproj');
const analyzerDll = path.join(rootDir, 'tools', 'BuildErrorAnalyzer', 'bin', 'Release', 'net10.0', 'BuildErrorAnalyzer.dll');
if (!fs.existsSync(analyzerDll)) {
  execFileSync('dotnet', ['build', analyzerProj, '-c', 'Release', '-v', 'quiet'], { stdio: 'inherit' });
}
const analyzeArgs = [analyzerDll, logFile, reportFile];
if (prevReport) analyzeArgs.push(prevReport);
execFileSync('dotnet', analyzeArgs, { stdio: 'inherit' });

process.exit(res.status ?? 1);
