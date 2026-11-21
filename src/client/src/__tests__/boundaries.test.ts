// Client module boundaries, checked by reading every source file's imports
// (tests excluded). The rules:
//
// - Only hooks/ talk to the server: nothing under features/ imports api/.
// - features/layout is pure: it imports only itself and src/shared, no
//   packages at all (so no React, Pixi or three.js), no other feature, and
//   nothing from lib/, hooks/, state/, api/ or app/.
// - A feature imports another feature only when that feature is layout,
//   except in the composition root (App.tsx, wall/WallShell.tsx and
//   wall/shell/), which puts the features together. In particular modal and
//   hall never import wall.
// - lib/, hooks/, state/, api/ and app/ import no feature but layout.
// - Features don't import each other in a cycle.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const CLIENT_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface SourceImport {
  /** The importing file, relative to src/client/src. */
  from: string;
  /** The import as written. */
  specifier: string;
  /** Where a relative import points, relative to src/client/src (null for packages). */
  target: string | null;
}

const IMPORT_PATTERN =
  /(?:\bimport\s+(?:type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?|\bexport\s+(?:type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)|\bimport\s*\(\s*)(['"])([^'"]+)\1/g;

function listSources(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === '__tests__' || name === 'node_modules') continue;
      files.push(...listSources(full));
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts')) {
      files.push(full);
    }
  }
  return files;
}

function parseImports(file: string, text: string): SourceImport[] {
  const imports: SourceImport[] = [];
  const from = path.relative(CLIENT_SRC, file).split(path.sep).join('/');
  for (const match of text.matchAll(IMPORT_PATTERN)) {
    const specifier = match[2]!;
    const target = specifier.startsWith('.')
      ? path
          .relative(CLIENT_SRC, path.resolve(path.dirname(file), specifier))
          .split(path.sep)
          .join('/')
          .replace(/\.js$/, '')
      : null;
    imports.push({ from, specifier, target });
  }
  return imports;
}

/** The feature a client path is in (`features/<name>/...`), or null. */
function featureOf(clientPath: string): string | null {
  const match = /^features\/([^/]+)\//.exec(clientPath);
  return match ? match[1]! : null;
}

function isCompositionRoot(clientPath: string): boolean {
  return (
    clientPath === 'App.tsx' ||
    clientPath === 'features/wall/WallShell.tsx' ||
    clientPath.startsWith('features/wall/shell/')
  );
}

function topLevel(clientPath: string): string {
  return clientPath.split('/')[0]!;
}

function boundaryViolations(imports: readonly SourceImport[]): string[] {
  const violations: string[] = [];
  for (const imp of imports) {
    const fromFeature = featureOf(imp.from);
    const toFeature = imp.target ? featureOf(imp.target) : null;
    const where = `${imp.from} imports '${imp.specifier}'`;
    if (fromFeature && imp.target && topLevel(imp.target) === 'api') {
      violations.push(`${where}: features reach the server through hooks/, not api/`);
    }
    if (fromFeature === 'layout') {
      const insideLayout = toFeature === 'layout';
      const shared = imp.target?.startsWith('../../shared/') === true;
      if (!imp.target) {
        violations.push(`${where}: layout is pure and imports no packages`);
      } else if (!insideLayout && !shared) {
        violations.push(`${where}: layout imports only itself and src/shared`);
      }
      continue;
    }
    if (toFeature && toFeature !== 'layout' && toFeature !== fromFeature) {
      if (fromFeature === null && !isCompositionRoot(imp.from)) {
        violations.push(`${where}: ${topLevel(imp.from)}/ imports no feature but layout`);
      } else if (fromFeature !== null && !isCompositionRoot(imp.from)) {
        violations.push(`${where}: only the composition root imports across features`);
      }
      if ((fromFeature === 'modal' || fromFeature === 'hall') && toFeature === 'wall') {
        violations.push(`${where}: ${fromFeature} never imports wall`);
      }
    }
  }
  return violations;
}

/** Each cycle in the feature graph, as a path like `a -> b -> a`. */
function featureCycles(imports: readonly SourceImport[]): string[] {
  const edges = new Map<string, Set<string>>();
  for (const imp of imports) {
    const from = featureOf(imp.from);
    const to = imp.target ? featureOf(imp.target) : null;
    if (!from || !to || from === to) continue;
    if (!edges.has(from)) edges.set(from, new Set());
    edges.get(from)!.add(to);
  }
  const cycles: string[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const stack: string[] = [];
  const visit = (node: string): void => {
    state.set(node, 'visiting');
    stack.push(node);
    for (const next of edges.get(node) ?? []) {
      if (state.get(next) === 'visiting') {
        cycles.push([...stack.slice(stack.indexOf(next)), next].join(' -> '));
      } else if (!state.has(next)) {
        visit(next);
      }
    }
    stack.pop();
    state.set(node, 'done');
  };
  for (const node of edges.keys()) if (!state.has(node)) visit(node);
  return cycles;
}

function clientImports(): SourceImport[] {
  return listSources(CLIENT_SRC).flatMap((file) => parseImports(file, readFileSync(file, 'utf8')));
}

describe('client module boundaries', () => {
  const imports = clientImports();

  it('reads the imports of the client sources', () => {
    // Guards against a scan that silently finds nothing.
    expect(imports.length).toBeGreaterThan(200);
    expect(imports.some((imp) => imp.from === 'features/wall/WallShell.tsx')).toBe(true);
    expect(imports.some((imp) => featureOf(imp.from) === 'layout')).toBe(true);
  });

  it('keeps every boundary', () => {
    expect(boundaryViolations(imports)).toEqual([]);
  });

  it('has no import cycle between features', () => {
    expect(featureCycles(imports)).toEqual([]);
  });

  it('catches each kind of violation', () => {
    const file = (clientPath: string) => path.join(CLIENT_SRC, clientPath);
    const fake = [
      ...parseImports(file('features/wall/Thing.tsx'), "import { a } from '../../api/curation.js';"),
      ...parseImports(file('features/layout/thing.ts'), "import { useMemo } from 'react';"),
      ...parseImports(file('features/layout/other.ts'), "import { b } from '../wall/pixiScene.js';"),
      ...parseImports(file('features/modal/Thing.tsx'), "import type { C } from '../wall/x.js';"),
      ...parseImports(file('features/hall/thing.ts'), 'const m = import("../wall/y.js");'),
      ...parseImports(file('lib/thing.ts'), "export { d } from '../features/modal/z.js';"),
    ];
    const found = boundaryViolations(fake);
    expect(found.some((v) => v.includes('through hooks/'))).toBe(true);
    expect(found.some((v) => v.includes('imports no packages'))).toBe(true);
    expect(found.some((v) => v.includes('only itself and src/shared'))).toBe(true);
    expect(found.some((v) => v.includes('modal never imports wall'))).toBe(true);
    expect(found.some((v) => v.includes('hall never imports wall'))).toBe(true);
    expect(found.some((v) => v.includes('lib/ imports no feature but layout'))).toBe(true);
    const cyclic = [
      ...parseImports(file('features/wall/WallShell.tsx'), "import { M } from '../modal/M.js';"),
      ...parseImports(file('features/modal/M.tsx'), "import { W } from '../wall/W.js';"),
    ];
    expect(featureCycles(cyclic)).toEqual(['wall -> modal -> wall']);
  });
});
