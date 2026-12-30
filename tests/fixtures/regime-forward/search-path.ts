// tests/fixtures/regime-forward/search-path.ts — puts a directory first on the executable search path, so a suite can
// run a stub in place of the real python3.

/** The name this process's environment gives its executable search path: its case is the platform's. */
function searchPathName(): string {
  const name = Object.keys(process.env).find((k) => /^path$/i.test(k));
  if (name === undefined) throw new Error('search-path: this environment has no executable search path');
  return name;
}

/** Puts `dir` first on the search path, and returns the function that restores it. */
export function searchFirst(dir: string): () => void {
  const name = searchPathName(), old = process.env[name];
  process.env[name] = `${dir}:${old}`;
  return () => { process.env[name] = old; };
}
