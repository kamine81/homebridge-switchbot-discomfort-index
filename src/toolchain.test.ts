import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const installedVersion = (packageName: string): string => {
  const packageJsonPath = resolve(
    process.cwd(),
    'node_modules',
    ...packageName.split('/'),
    'package.json',
  );
  const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {
    version: string;
  };
  return pkg.version;
};

describe('TypeScript toolchain', () => {
  it('uses the native compiler for builds', () => {
    expect(installedVersion('@typescript/native')).toMatch(/^7\./);
  });

  it('runs TypeScript 7 from the npm build script', () => {
    const tsc = resolve(process.cwd(), 'node_modules', '.bin', 'tsc');
    const version = execFileSync(tsc, ['--version'], { encoding: 'utf8' });
    expect(version).toMatch(/^Version 7\./);
  });

  it('keeps the TypeScript 6 API for typed lint rules', () => {
    expect(installedVersion('typescript')).toMatch(/^6\./);
  });
});
