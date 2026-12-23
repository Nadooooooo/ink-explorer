// Rolldown can extract shared code into separate chunks. Follow static imports
// only so opening a tool does not fetch optional wallet, locale or tab modules.
export function explorerToolPrefetchMarker(bundle) {
  const chunks = Object.values(bundle).filter(file => file.type === "chunk");
  const isToolsModule = id => id?.replaceAll("\\", "/").endsWith("/src/ExplorerPages.tsx");
  const tools = chunks.find(chunk => isToolsModule(chunk.facadeModuleId))
    ?? chunks.find(chunk => chunk.moduleIds.some(isToolsModule));
  if (!tools) throw new Error("Cannot find ExplorerPages in the browser bundle");

  function collect(fileName, visited) {
    const chunk = bundle[fileName];
    if (chunk?.type !== "chunk" || visited.has(fileName)) return;
    visited.add(fileName);
    for (const dependency of chunk.imports) collect(dependency, visited);
  }

  const initial = new Set();
  for (const chunk of chunks) if (chunk.isEntry) collect(chunk.fileName, initial);
  const required = new Set();
  collect(tools.fileName, required);
  const paths = [...required].filter(file => !initial.has(file)).map(file => "/" + file);
  if (paths.some(path => !/^\/assets\/[a-zA-Z0-9_-]+\.js$/.test(path))) {
    throw new Error("Explorer tool scripts must use local build asset paths");
  }
  return paths.length ? `<!-- ink-tool-scripts: ${paths.join(" ")} -->` : "";
}

const assetPath = /^\/assets\/[a-zA-Z0-9_-]+\.js$/;
/** The message file of each language but English, which the entry holds. renderPage names the one its document needs. */
export function localeScriptsMarker(bundle) {
  const files = Object.values(bundle).filter(file => file.type === "chunk").flatMap(chunk => {
    const language = /\/src\/locales\/([a-z]{2})\.json$/.exec((chunk.facadeModuleId ?? "").replaceAll("\\", "/"))?.[1];
    return language && !chunk.isEntry ? [`${language}=/${chunk.fileName}`] : [];
  }).sort();
  if (!files.length || files.some(entry => !assetPath.test(entry.slice(3)))) throw new Error("Cannot find the message files in the browser bundle");
  return `<!-- ink-locale-scripts: ${files.join(" ")} -->`;
}
