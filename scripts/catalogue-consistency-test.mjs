// The ten languages of the interface say the same things: same keys, same placeholders, no empty
// text, no text left in English by accident. Reads the source files only: no node, no index, no build.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFile, readdir } from 'node:fs/promises';
registerHooks({ resolve(specifier, context, next) { try { return next(specifier, context); } catch (error) { if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(`${specifier}.ts`, context); throw error; } } });

const root = new URL('../', import.meta.url);
const { locales, message, catalogueKeys, catalogueTables } = await import('../src/i18n.ts');
const { homeGuideCopy, homeDataCopy, homePageTitles } = await import('../src/home-guide-copy.ts');
const { frenchSpacing } = await import('../src/french-spacing.ts');
const { seoDescriptions } = await import('../src/seo-descriptions.ts');
const { explorerCopy } = await import('../src/explorer-copy.ts');
const { notFoundPageCopy } = await import('../src/page-metadata.ts');
const translated = locales.filter(locale => locale !== 'en');
const pages = {};
for (const file of (await readdir(new URL('src/source-messages/', root))).filter(name => name.endsWith('.ts')).sort()) {
  const exported = Object.values(await import(`../src/source-messages/${file}`));
  assert.equal(exported.length, 1, `${file} exports one catalogue`);
  pages[`source-messages/${file}`] = exported[0];
}
// source-copy.ts only joins the files above.
const tables = { ...catalogueTables, ...pages };
delete tables.sourceCopy;
const placeholders = text => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]))].sort().join(' ');
const report = problems => assert.equal(problems.length, 0, `\n${problems.join('\n')}`);

// Texts that are rightly the same as in English, by language.
const sameAsEnglish = {
  // File formats, product names and a technical term every language keeps.
  '*': ['solidity-metadata', 'solidity-hardhat', 'solidity-foundry', 'dex', 'nonce'],
  // The French word has the same spelling, or is the loanword French uses.
  fr: ['transactions', 'Transactions', 'Transaction', 'usageTransaction', 'description', 'Page {page}', 'usagePages', 'usageRobots', 'approvalActiveOne', 'approvalRevoked', 'Pagination', 'Type', 'Date', 'Collection',
    'Observation', 'confirmations', 'argumentNumber', 'Source {number}', 'pageSection', 'tag:information', 'tag:note', 'Social', 'Points',
    'average', 'walletConnectQr', 'pools', 's', 'Blockchain', 'Hash', 'Gas'],
  // Spanish and Portuguese keep the crypto loanwords; "s" is the unit symbol of the second.
  es: ['usageRobots', 'tokens', 'Tokens', 'Token', 'Endpoints', 'Bundler', 'Paymaster', 'pools', 's', 'Blockchain', 'Hash', 'Gas', 'No'],
  pt: ['tokens', 'Tokens', 'Token', 'Endpoints', 'Bundler', 'Paymaster', 'pools', 's', 'Blockchain', 'Hash', 'logs', 'Log', 'nfts', 'DEX POOLS', 'Status', 'STATUS'],
  // "Gas" is the usual term in Chinese interfaces.
  zh: ['Gas'],
};

const keepsEnglish = (locale, key) => sameAsEnglish['*'].includes(key) || Boolean(sameAsEnglish[locale]?.includes(key));

test('every file of src/source-messages is joined into the interface', async () => {
  for (const [file, table] of Object.entries(pages)) for (const locale of locales) for (const key of Object.keys(table[locale] || {})) {
    assert.equal(message(locale, key), locale === 'fr' ? frenchSpacing(table.fr[key]) : table[locale][key], `${file} · ${locale} · ${key}: another text is shown`);
  }
});

test('every table has the same keys in the ten languages', () => {
  const problems = [];
  for (const [name, table] of Object.entries(tables)) {
    const keys = new Set(Object.values(table).flatMap(Object.keys));
    for (const locale of locales) for (const key of keys) {
      if (key in (table[locale] || {})) continue;
      // Older tables are completed by another one, and may use the English text itself as the key.
      const elsewhere = Object.entries(tables).some(([other, rows]) => other !== name && key in (rows[locale] || {}));
      const isEnglishText = locale === 'en' && (/^[^a-z]|\s/.test(key) || key === 'available');
      if (name in pages || !elsewhere && !isEnglishText && !keepsEnglish(locale, key)) problems.push(`${name} · ${locale}: missing ${key}`);
    }
  }
  report(problems);
});

test('no text is empty and every translation keeps the placeholders of the English text', () => {
  const problems = [];
  for (const [name, table] of Object.entries(tables)) for (const [locale, rows] of Object.entries(table)) for (const [key, text] of Object.entries(rows)) {
    if (typeof text !== 'string' || !text.trim()) problems.push(`${name} · ${locale} · ${key}: empty`);
    else if (placeholders(text) !== placeholders(table.en?.[key] ?? message('en', key))) problems.push(`${name} · ${locale} · ${key}: placeholders {${placeholders(text)}}`);
  }
  report(problems);
});

test('a key has one text', () => {
  const problems = [];
  const names = Object.keys(tables);
  for (const [index, name] of names.entries()) for (const other of names.slice(index + 1)) for (const locale of locales) {
    for (const [key, text] of Object.entries(tables[name][locale] || {})) {
      const second = tables[other][locale]?.[key];
      if (second !== undefined && second !== text) problems.push(`${locale} · ${key}: "${text}" in ${name}, "${second}" in ${other}`);
    }
  }
  report(problems);
});

test('a French line never starts with a punctuation mark', async () => {
  const ordinary = / [:;?!%»]|« |\d \d{3}(?!\d)/;
  assert.equal(frenchSpacing('Durée : 10 000 blocs ; « Ink » ? 95 % !'), 'Durée\u00a0: 10\u00a0000 blocs\u00a0; «\u00a0Ink\u00a0»\u00a0? 95\u00a0%\u00a0!');
  for (const code of ['https://inkexplorer.xyz/api?x=1', 'src/Token.sol:Token', '{"error":"indexUnavailable"}', 'le 12 mai 2026 à 10:30', '3 blocs']) assert.equal(frenchSpacing(code), code);
  const problems = [];
  // What scripts/generate-locales.mjs writes for the browser is message() for each of these keys.
  const generator = await readFile(new URL('scripts/generate-locales.mjs', root), 'utf8');
  assert.match(generator, /keys\.map\(key=>\[key,message\(locale,key\)\]\)/);
  for (const key of catalogueKeys()) {
    const text = message('fr', key);
    if (ordinary.test(text)) problems.push(`${key}: ${text}`);
  }
  // Texts read without message(): write the no-break space in them if one ever needs it.
  const summaries = JSON.parse(await readFile(new URL('src/ecosystem-summaries/fr.json', root), 'utf8'));
  for (const text of [...homeGuideCopy.fr, ...homeDataCopy.fr, homePageTitles.fr, ...notFoundPageCopy('fr'), ...Object.values(summaries),
    ...Object.values(seoDescriptions).map(key => explorerCopy.fr[key] || '')]) if (ordinary.test(text)) problems.push(text);
  report(problems);
});

// Portuguese is Brazilian on the whole site. These are the European forms found in the older files.
const europeanPortuguese = /utilizador|ficheiro|sec[cç]?ção|\bregist(?:os?|ad[oa]s?|ar)\b|percentagem|contact[oe]|\bpartilh|telemóvel|ecrã|\bequipa\b|\bsítio\b|\bquota|em direto|de momento|(?:está|estão|continua|continuam) a \p{L}+r\b|^a \p{L}+(?:ar|er|ir)\b|ligação|ligar|descarregar|definições|descodific|detet[aá]|eletrónic|aspeto|retrospetiv|transac[cç]|\b(?:in)?activ|colecção|saltar|levantamento|\bnoutr|aplicaç(?:ão|ões)|\bnum(?:a)?\b|pedidos?\b/iu;
test('Portuguese keeps to its Brazilian form', () => {
  const problems = [];
  for (const [name, table] of Object.entries(tables)) for (const [key, text] of Object.entries(table.pt || {})) {
    const found = text.match(europeanPortuguese);
    if (found) problems.push(`${name} · ${key}: "${found[0]}" in "${text}"`);
  }
  for (const text of [...homeGuideCopy.pt, ...homeDataCopy.pt, homePageTitles.pt, ...notFoundPageCopy('pt')]) if (europeanPortuguese.test(text)) problems.push(text);
  report(problems);
});

test('Japanese has one word for a transaction of the chain', () => {
  // 取引 stays where it means trading: a volume, an exchange, or a token traded in a pool.
  const trading = new Set(['tokenNodePrice', 'tokenListMarket', 'tokenListPrices']), problems = [];
  for (const key of catalogueKeys()) if (!trading.has(key) && /取引(?![量高所])/.test(message('ja', key))) problems.push(`${key}: ${message('ja', key)}`);
  for (const text of [...homeGuideCopy.ja, ...homeDataCopy.ja]) if (/取引(?![量高所])/.test(text)) problems.push(text);
  report(problems);
});

test('no text silently stays in English', () => {
  const problems = [];
  for (const key of catalogueKeys()) for (const locale of translated) {
    if (message(locale, key) === message('en', key) && !keepsEnglish(locale, key)) problems.push(`${locale} · ${key}: ${message('en', key)}`);
  }
  report(problems);
});

// Texts no call names: the key comes from a variable. Each group says where its value is made.
const readThroughVariable = {
  // src/Statistics.tsx translates the titles and descriptions (charts and sections) the statistics service sends with
  // /stats/lines (seen in the answers for Ink and Ink Sepolia on 2026-12-23).
  'statistics service': [
    'Accounts', 'Active AA wallets', 'Active account abstraction wallets (ERC-4337) number per period', 'Active accounts',
    'Active accounts number per period', 'Active bundlers', 'Active paymasters', 'Active user ops bundlers number per period',
    'Active user ops paymasters number per period', 'Average amount of ETH spent on gas fees per transaction', 'Average amount of gas used per block',
    'Average amount of reward', 'Average block gas limit', 'Average block rewards', 'Average block size', 'Average gas price',
    'Average price (Gwei) per unit of gas', 'Average transaction fee', 'Blocks', 'Contracts', 'Cumulative EIP-7702 authorization growth over time',
    'Cumulative account abstraction wallets (ERC-4337) growth over time', 'Cumulative account growth over time',
    'Cumulative contract growth over time', 'Cumulative gas used over time', 'Cumulative transaction growth over time',
    'Cumulative user operation (ERC-4337) growth over time', 'Cumulative verified contract growth over time', 'New AA wallets',
    'New EIP-7702 authorizations', 'New accounts', 'New blocks', 'New contracts', 'New transactions', 'New user operations', 'New verified contracts',
    'Number of AA wallets', 'Number of EIP-7702 authorizations', 'Number of ETH transfers', 'Number of accounts',
    'Number of new EIP-7702 authorizations', 'Number of new blocks added to the chain', 'Number of new contracts in the network',
    'Number of new transactions', 'Number of new user operations as per the ERC-4337 standard',
    'Number of newly added account abstraction wallets (ERC-4337)', 'Number of newly added accounts', 'Number of newly verified contracts',
    'Number of transactions', 'Number of user operations', 'Percentage of gas used compared to the gas limit',
    'Space (in bytes) taken up by all block fields', 'Success rate for all included transactions', 'Sum of ETH spent on gas fees', 'Tokens', 'Transaction fees',
    'Transaction success rate',
  ],
  // The state of a withdrawal (src/LedgerPages.tsx) or of a dispute game (src/ExplorerPages.tsx), as the index writes it.
  'index status': [
    'Challenger wins', 'Defender wins', 'In progress', 'Ready for relay', 'Ready to prove', 'Relayed', 'Waiting a game to resolve',
    'Waiting for challenge period', 'Waiting for state root',
  ],
  // The form for a public tag (src/ExplorerPages.tsx) lists the types the index accepts, as `tag:${type}`.
  'tag type': [
    'tag:classifier', 'tag:factory', 'tag:generic', 'tag:information', 'tag:internal', 'tag:name', 'tag:note', 'tag:protocol', 'tag:token_reputation',
  ],
  // pageAliases in src/i18n.ts: "Account" is written in the calls, and takes the text of this key.
  'alias': ['account'],
};
test('every text has a reader', async () => {
  // A key is read by its name in a call, in a list of labels, or as the name of an error the server answers with.
  const code = [];
  for (const folder of ['src/', 'server/', 'server/node/', 'cloudflare/']) for (const name of (await readdir(new URL(folder, root))).filter(name => /\.(tsx?|mjs|json)$/.test(name)))
    if (!name.endsWith('-copy.ts') && name !== 'i18n.ts') code.push(await readFile(new URL(folder + name, root), 'utf8'));
  const source = code.join('\n'), allowed = new Set(Object.values(readThroughVariable).flat()), known = new Set(catalogueKeys()), problems = [];
  const named = key => ['"', "'", '`'].some(quote => source.includes(quote + key + quote));
  // "key#one" is the singular of "key", chosen by the same call.
  for (const key of known) if (!named(key.replace(/#one$/, '')) && !allowed.has(key)) problems.push(`no reader: ${key}`);
  // The list stays exact: an entry leaves it with its text, or when a call names it.
  for (const key of allowed) if (!known.has(key)) problems.push(`listed, but no such text: ${key}`); else if (named(key)) problems.push(`listed, but a call names it: ${key}`);
  report(problems);
});

test('a text never writes how many blocks our node keeps', () => {
  // The server gives the number with its answer; a text takes it as {count} or {blocks}.
  const window = /(?<!\p{Nd})(?:10|१०|١٠|১০)[.,٬\s]?(?:000|०००|٠٠٠|০০০)(?!\p{Nd})|(?<!\p{Nd})(?:9|९|٩|৯)[.,٬\s]?(?:9|९|٩|৯)\p{Nd}{2}(?!\p{Nd})|[1一]\s?万/u, problems = [];
  for (const [name, table] of Object.entries(tables)) for (const [locale, rows] of Object.entries(table)) for (const [key, text] of Object.entries(rows)) {
    if (window.test(text)) problems.push(`${name} · ${locale} · ${key}: ${text}`);
  }
  report(problems);
});

test('every text the source asks for exists', async () => {
  const known = new Set(catalogueKeys()), problems = [];
  // The same word in every language, written directly in the call.
  const literal = new Set(['URL']);
  for (const file of (await readdir(new URL('src/', root))).filter(name => /\.tsx?$/.test(name))) {
    const source = await readFile(new URL(`src/${file}`, root), 'utf8');
    for (const [, , key] of source.matchAll(/\b(?:t|tf|message|formatMessage)\(\s*(?:(?:props\.)?(?:locale|activeLocale|language)\s*,\s*)?(["'])((?:\\.|(?!\1).)+)\1/g)) {
      if (!known.has(key) && !literal.has(key)) problems.push(`${file}: ${key}`);
    }
  }
  report(problems);
});
