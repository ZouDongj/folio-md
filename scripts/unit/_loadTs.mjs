import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';

const urlCache = new Map();

function resolveLocalTs(fromFile, specifier) {
  const base = path.resolve(path.dirname(fromFile), specifier);
  for (const candidate of [base, `${base}.ts`, path.join(base, 'index.ts')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile() && candidate.endsWith('.ts')) {
      return candidate;
    }
  }
  return null;
}

function toDataModuleUrl(absPath) {
  const resolved = path.resolve(absPath);
  if (urlCache.has(resolved)) return urlCache.get(resolved);

  const source = fs.readFileSync(resolved, 'utf8');
  let js = stripTypeScriptTypes(source, { mode: 'transform', sourceUrl: resolved });
  js = js.replace(
    /(\b(?:import|export)\b[^'"]*?\bfrom\s*)(['"])(\.[^'"]+)\2/g,
    (full, prefix, quote, spec) => {
      const target = resolveLocalTs(resolved, spec);
      if (!target) return full;
      return `${prefix}${quote}${toDataModuleUrl(target)}${quote}`;
    }
  );
  const url = `data:text/javascript;base64,${Buffer.from(js, 'utf8').toString('base64')}`;
  urlCache.set(resolved, url);
  return url;
}

/**
 * Loads a pure TypeScript module in Node 24 unit tests using built-in `stripTypeScriptTypes`,
 * resolving relative `.ts` imports recursively without mutating `package.json`.
 */
export async function loadTsModule(absPath) {
  return import(toDataModuleUrl(absPath));
}
