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

  it('keeps the TypeScript 6 API for typed lint rules', () => {
    expect(installedVersion('typescript')).toMatch(/^6\./);
  });
});
