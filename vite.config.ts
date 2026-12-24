import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import {existsSync, readFileSync} from "node:fs";
import {dirname, relative, resolve, sep} from "node:path";
import {createHash} from "node:crypto";
import {themeBootstrapHash} from "./server/theme-bootstrap-policy.mjs";
import {replaceStartupShell} from "./server/startup-shell.mjs";
import { explorerToolPrefetchMarker, localeScriptsMarker } from "./scripts/explorer-tool-prefetch.mjs";

function embedThemeBootstrap(html:string) {
  const script=readFileSync(new URL("./public/theme.js",import.meta.url),"utf8");
  const hash="sha256-"+createHash("sha256").update(script).digest("base64");
  if(hash!==themeBootstrapHash||/<\/script|<!--/i.test(script))throw new Error("Theme bootstrap must match its exact CSP hash");
  const external='<script src="/theme.js"></script>';
  if(!html.includes(external))throw new Error("Theme bootstrap insertion point is missing");
  return replaceStartupShell(html.replace(external,`<script data-theme-bootstrap>${script}</script>`));
}

// Ink's brand kit names Satoshi. Its licence (ITF FFL) allows self-hosting on
// the licensee's own site but forbids redistribution, so the font is never part
// of this repository. An operator who holds their own official copy points
// INK_PRIVATE_FONT_DIR at the directory containing the unmodified
// Satoshi-Variable.woff2; other builds keep the distributable Plus Jakarta Sans.
const privateFontDir=process.env.INK_PRIVATE_FONT_DIR;
const brandFontStack='"Ink Number Space", "Ink Language Names Devanagari", "Ink Language Names Bengali", "Satoshi", "Plus Jakarta Sans Variable", "Noto Sans Devanagari Variable", "Noto Sans Bengali Variable", Arial, sans-serif';
function privateBrandFont():Plugin|null {
  if(!privateFontDir)return null;
  const font=resolve(privateFontDir,"Satoshi-Variable.woff2");
  if(!existsSync(font))throw new Error(`INK_PRIVATE_FONT_DIR has no Satoshi-Variable.woff2: ${privateFontDir}`);
  if(!relative(import.meta.dirname,font).startsWith(".."))throw new Error("Keep the licensed font outside the repository");
  const fromRoot=relative(import.meta.dirname,font).split(sep).join("/");
  return {
    name:"private-brand-font", enforce:"pre",
    transform(code,id) {
      if(!id.endsWith("/src/fonts.css"))return;
      const url=relative(dirname(id),font).split(sep).join("/");
      // Higher specificity than the :root and picker stacks set later in the cascade.
      return `@font-face{font-family:"Satoshi";font-style:normal;font-weight:300 900;font-display:swap;src:url("${url}") format("woff2")}\n${code}\nhtml:root,html .language-picker{--font-ui:${brandFontStack}}\n`;
    },
    transformIndexHtml:{order:"pre",handler(html) {
      const jakarta=/<link rel="preload" href="\/node_modules\/@fontsource-variable\/plus-jakarta-sans\/files\/plus-jakarta-sans-latin-wght-normal\.woff2"[^>]*>/;
      if(!jakarta.test(html))throw new Error("Primary font preload is missing");
      return html.replace(jakarta,`<link rel="preload" href="${fromRoot}" as="font" type="font/woff2" crossorigin />`);
    }},
  };
}

export default defineConfig({
  plugins: [privateBrandFont(), {name:"early-theme",transformIndexHtml:{order:"pre",handler:embedThemeBootstrap}}, {
    name: "explorer-tool-script-hints",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html, { bundle }) {
        return bundle ? html.replace("</head>", explorerToolPrefetchMarker(bundle) + localeScriptsMarker(bundle) + "</head>") : html;
      },
    },
  }, { name:"browser-locale-catalogue", enforce:"pre", resolveId(source,importer) { if(source === "./i18n" && importer?.includes("/src/")) return new URL("./src/i18n-browser.ts",import.meta.url).pathname; } },react()],
  // Keep fonts and small images cacheable and compatible with the strict CSP.
  // Failed modulepreloads can poison WebKit's resource cache across reloads
  // (WebKit #270357). Native module imports still cache successful chunks and
  // allow the independent document shell to recover after a failed download.
  build: { assetsInlineLimit: 0, modulePreload: false, rolldownOptions: { output: {
    // Retire URLs that an already-open WebKit tab may have cached as failed.
    // Successful chunks keep stable, content-hashed URLs on future builds.
    chunkFileNames: 'assets/module-[name]-[hash].js',
    // Keep the entry's static dependency chain in one request without restoring
    // modulepreloads that can poison WebKit's failed-resource cache. Deferred
    // route and wallet modules remain separate.
    codeSplitting: { groups: [{ name: 'initial', tags: ['$initial'] }] },
  } } },
  server: { proxy: { "/api": "http://127.0.0.1:4188" } },
});
