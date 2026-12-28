#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const rootDir = path.resolve(__dirname, '..');
const inputExe = process.argv[2] || path.join(rootDir, 'artifacts', 'normalized', 'VirtualDesktop.Streamer.preprocessed.exe');
const outDir = process.argv[3] || path.join(rootDir, 'artifacts', 'decompiled', 'ilspy9-preprocessed');
const { dependencyFolder } = require('./dependency-folder.cjs');
const depDir = dependencyFolder();
const refDir = process.env.VD_NET471_REFERENCES || path.join(
  process.env.HOME || process.env.USERPROFILE,
  '.nuget', 'packages', 'microsoft.netframework.referenceassemblies.net471', '1.0.3', 'build', '.NETFramework', 'v4.7.1'
);

const proj = path.join(rootDir, 'tools', 'ModernDecompiler', 'ModernDecompiler.csproj');
const dll = path.join(rootDir, 'tools', 'ModernDecompiler', 'bin', 'Release', 'net10.0', 'ModernDecompiler.dll');

execFileSync('dotnet', ['build', proj, '-c', 'Release', '-v', 'quiet'], { stdio: 'inherit' });
execFileSync('dotnet', [dll, inputExe, outDir, depDir, refDir], { stdio: 'inherit' });
