#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const rootDir = path.resolve(__dirname, '..');
const { originalFile } = require('./dependency-folder.cjs');
const inputExe = process.argv[2] || originalFile(rootDir, false);
const defaultCmp = path.join(path.dirname(inputExe), 'VirtualDesktop.Streamer.exe');
const compareExe = process.argv[3] || process.env.VD_COMPARE_EXE ||
  (path.resolve(inputExe) !== path.resolve(defaultCmp) && fs.existsSync(defaultCmp) ? defaultCmp : '');

const reportsDir = path.join(rootDir, 'artifacts', 'reports');
fs.mkdirSync(reportsDir, { recursive: true });

const inspectorDll = path.join(rootDir, 'tools', 'AssemblyInspector', 'bin', 'Release', 'net10.0', 'AssemblyInspector.dll');
const depDll = path.join(rootDir, 'tools', 'DependencyAnalyzer', 'bin', 'Release', 'net10.0', 'DependencyAnalyzer.dll');

if (!fs.existsSync(inspectorDll)) {
  execFileSync('dotnet', ['build', path.join(rootDir, 'tools', 'AssemblyInspector', 'AssemblyInspector.csproj'), '-c', 'Release', '-v', 'quiet'], { stdio: 'inherit' });
}
if (!fs.existsSync(depDll)) {
  execFileSync('dotnet', ['build', path.join(rootDir, 'tools', 'DependencyAnalyzer', 'DependencyAnalyzer.csproj'), '-c', 'Release', '-v', 'quiet'], { stdio: 'inherit' });
}

const inspectArgs = [inspectorDll, inputExe, path.join(reportsDir, 'assembly-inspect.json')];
if (compareExe) inspectArgs.push(compareExe);
execFileSync('dotnet', inspectArgs, { stdio: 'inherit' });

execFileSync('dotnet', [
  depDll,
  inputExe,
  path.join(reportsDir, 'dependency-inventory.json'),
  path.join(reportsDir, 'dependency-inventory.md')
], { stdio: 'inherit' });
