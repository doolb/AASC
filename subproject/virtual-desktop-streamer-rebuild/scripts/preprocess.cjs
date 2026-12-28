#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const rootDir = path.resolve(__dirname, '..');
const { originalFile } = require('./dependency-folder.cjs');

const inputExe = process.argv[2] || originalFile(rootDir);
const normDir = path.join(rootDir, 'artifacts', 'normalized');
const repDir = path.join(rootDir, 'artifacts', 'reports');
fs.mkdirSync(normDir, { recursive: true });
fs.mkdirSync(repDir, { recursive: true });

const outputExe = path.join(normDir, 'VirtualDesktop.Streamer.preprocessed.exe');
const symbolMap = path.join(normDir, 'symbol-map.tsv');
const reportJson = path.join(repDir, 'il-preprocess.json');

const toolProj = path.join(rootDir, 'tools', 'IlPreprocessor', 'IlPreprocessor.csproj');
const toolDll = path.join(rootDir, 'tools', 'IlPreprocessor', 'bin', 'Release', 'net10.0', 'IlPreprocessor.dll');

execFileSync('dotnet', ['build', toolProj, '-c', 'Release', '-v', 'quiet'], { stdio: 'inherit' });
execFileSync('dotnet', [toolDll, inputExe, outputExe, symbolMap, reportJson], { stdio: 'inherit' });
