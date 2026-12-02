import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

interface PackageManifest {
  engines: { node: string };
  devDependencies: Record<string, string>;
}

interface Lockfile {
  packages: Record<string, { engines?: { node?: string }; version?: string }>;
}

const read = (relativePath: string): string =>
  readFileSync(resolve(process.cwd(), relativePath), 'utf8');

const readJson = <T>(relativePath: string): T => JSON.parse(read(relativePath)) as T;

const SUPPORTED_NODE = '^22.12.0 || ^24.0.0 || ^26.0.0';

describe('Node support and test toolchain', () => {
  it('removes Node 20 from engines.node in the manifest and lockfile', () => {
    const manifest = readJson<PackageManifest>('package.json');
    const lockfile = readJson<Lockfile>('package-lock.json');

    expect(manifest.engines.node).toBe(SUPPORTED_NODE);
    expect(lockfile.packages['']?.engines?.node).toBe(SUPPORTED_NODE);
  });

  it('removes Node 20 from CI and runs coverage on Node 22', () => {
    const ci = read('.github/workflows/ci.yml');

    expect(ci).toContain("node-version: ['22.x', '24.x', '26.x']");
    expect(ci).toContain("if: matrix.node-version == '22.x'");
    expect(ci).not.toContain('20.x');
  });

  it('uses vitest 5 for the runner and coverage provider', () => {
    const manifest = readJson<PackageManifest>('package.json');
    const lockfile = readJson<Lockfile>('package-lock.json');

    expect(manifest.devDependencies.vitest).toMatch(/^\^5\./);
    expect(manifest.devDependencies['@vitest/coverage-v8']).toMatch(/^\^5\./);
    expect(lockfile.packages['node_modules/vitest']?.version).toMatch(/^5\./);
    expect(lockfile.packages['node_modules/@vitest/coverage-v8']?.version).toMatch(/^5\./);
  });

  it('no longer pins vitest major updates in Dependabot', () => {
    const dependabot = read('.github/dependabot.yml');
    // Fixed-indentation YAML: the @types/node assertion below fails loudly if this
    // section boundary moves, so no YAML parser is needed for this guard.
    const ignoreSection =
      dependabot.split('    ignore:')[1]?.split('\n  - package-ecosystem:')[0] ?? '';

    expect(ignoreSection).toContain("dependency-name: '@types/node'");
    expect(ignoreSection).not.toContain('vitest');
  });

  it('documents the Node 20 drop for existing users in the changelog', () => {
    const changelog = read('CHANGELOG.md');
    const unreleased = changelog.split('## [Unreleased]')[1]?.split('\n## [')[0] ?? '';

    expect(unreleased).toMatch(/Node(\.js)? 20/);
  });

  it('keeps contributor and developer docs in sync', () => {
    const contributing = read('CONTRIBUTING.md');
    const claude = read('CLAUDE.md');

    expect(contributing).toContain(`Supported Node.js versions: \`${SUPPORTED_NODE}\``);
    expect(contributing).toContain('Node 22/24/26 matrix');
    expect(claude).toContain(`\`engines.node\` (\`${SUPPORTED_NODE}\`)`);
  });
});
