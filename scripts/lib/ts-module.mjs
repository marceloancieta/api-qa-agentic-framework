// Import a TypeScript module of `helpers/` from a script. Node strips types by itself only from 22.18
// on, and `engines` accepts any 22, so the file goes through the TypeScript compiler the repository
// already depends on (as scripts/lib/corpus.mjs does to read specs) and is imported from memory.
// Types are not checked here; `npm run types:check` does that.

import { readFileSync } from 'node:fs';
import ts from 'typescript';

/**
 * The exports of the TypeScript file `file`. An import from memory has no folder, so the module may
 * import Node's built-in modules only; a relative or package import fails when it is loaded.
 */
export async function importTypeScript(file) {
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
}
