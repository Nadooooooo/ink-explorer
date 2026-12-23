// The ten languages of the interface say the same things: same keys, same placeholders, no empty
// text, no text left in English by accident. Reads the source files only: no node, no index, no build.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFile, readdir } from 'node:fs/promises';
registerHooks({ resolve(specifier, context, next) { try { return next(specifier, context); } catch (error) { if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(`${specifier}.ts`, context); throw error; } } });

const root = new URL('../', import.meta.url);
const { locales, message, catalogueKeys, catalogueTables } = await import('../src/i18n.ts');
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
  fr: ['transactions', 'Transactions', 'Transaction', 'usageTransaction', 'description', 'Page', 'Page {page}', 'usagePages', 'Pagination', 'Type', 'Date', 'Collection',
    'Observation', '{count} observations', 'confirmations', 'argumentNumber', 'Source {number}', 'pageSection', 'tag:information', 'tag:note', 'Social', 'Points',
    'average', 'Standard', 'walletConnectQr', 'pools', 's', 'Blockchain', 'Hash', 'Gas'],
  // Spanish and Portuguese keep the crypto loanwords; "s" is the unit symbol of the second.
  es: ['tokens', 'Tokens', 'Token', 'Token {symbol} {id}', 'Endpoints', 'Bundler', 'Paymaster', 'pools', 's', 'Blockchain', 'Hash', 'Gas', 'No'],
  pt: ['tokens', 'Tokens', 'Token', 'Token {symbol} {id}', 'Endpoints', 'Bundler', 'Paymaster', 'pools', 's', 'Blockchain', 'Hash', 'logs', 'Log', 'nfts', 'DEX POOLS'],
  // "Gas" is the usual term in Chinese interfaces.
  zh: ['Gas'],
};

const keepsEnglish = (locale, key) => sameAsEnglish['*'].includes(key) || Boolean(sameAsEnglish[locale]?.includes(key));

// Keys written in two older files. message() reads one of them first; the other text is
// never shown. This list must only get shorter.
// methodSelector is a defect: the filter label and the tooltip of an unknown method share one key.
const shadowed = new Set([
  'methodSelector',
  'Verify Ink contract source code and inspect compiler settings, ABI and proxy implementations.',
  'Suggest a public label for an Ink address or contract, with evidence for community review.',
  'Dapps',
  'Gas estimates describe L2 execution. The total transaction fee also includes the L1 data fee.',
  'User operation',
  'Cumulative account growth over time',
  'Active accounts number per period',
  'Average amount of ETH spent on gas fees per transaction',
  'Sum of ETH spent on gas fees',
  'Cumulative transaction growth over time',
  'Success rate for all included transactions',
  'Cumulative EIP-7702 authorization growth over time',
  'Space (in bytes) taken up by all block fields',
  'Completed token transfers',
  'Cumulative gas used over time',
  'Percentage of gas used compared to the gas limit',
  'Average amount of gas used per block',
  'Cumulative contract growth over time',
  'Number of newly verified contracts',
  'Cumulative verified contract growth over time',
  'Cumulative user operation (ERC-4337) growth over time',
  'Number of new user operations as per the ERC-4337 standard',
  'Number of newly added account abstraction wallets (ERC-4337)',
  'Cumulative account abstraction wallets (ERC-4337) growth over time',
  'Active account abstraction wallets (ERC-4337) number per period',
  'Active user ops bundlers number per period',
  'Active user ops paymasters number per period',
  'Source code',
  'Updated',
  'Average transaction fee',
]);

test('every file of src/source-messages is joined into the interface', async () => {
  for (const [file, table] of Object.entries(pages)) for (const locale of locales) for (const key of Object.keys(table[locale] || {})) {
    assert.equal(message(locale, key), table[locale][key], `${file} · ${locale} · ${key}: another text is shown`);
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
      if (second !== undefined && second !== text && !shadowed.has(key)) problems.push(`${locale} · ${key}: "${text}" in ${name}, "${second}" in ${other}`);
    }
  }
  report(problems);
});

test('no text silently stays in English', () => {
  const problems = [];
  for (const key of catalogueKeys()) for (const locale of translated) {
    if (message(locale, key) === message('en', key) && !keepsEnglish(locale, key)) problems.push(`${locale} · ${key}: ${message('en', key)}`);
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
