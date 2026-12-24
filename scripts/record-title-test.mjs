import assert from 'node:assert/strict';
import { test } from 'node:test';
import { documentName, namedDescription, namedTitle, recordName, tokenTitle } from '../src/record-title.ts';

const letters = text => [...text].length;

test('the name of a record comes first, and the whole title stays within 90 letters', () => {
  assert.equal(namedTitle('USDC', 'Ink token 0x2D27… — Ink Explorer'), 'USDC · Ink token 0x2D27… — Ink Explorer');
  assert.equal(namedTitle('', 'Ink token 0x2D27… — Ink Explorer'), 'Ink token 0x2D27… — Ink Explorer');
  const long = namedTitle('N'.repeat(48), 'T'.repeat(60));
  assert.ok(letters(long) <= 90 && long.includes('… · '), long);
});

test('the description with a name stays within 180 letters, whatever the length of either', () => {
  const route = 'Owner, artwork, attributes and transfer history for NFT #545 from collection 0x1b35d13a2E2528f192637F14B05f0Dc0e7dEB566 on Ink Mainnet.';
  const named = namedDescription(documentName('A collection whose name is as long as a name may be here'), route);
  assert.ok(letters(named) <= 180, String(letters(named)));
  assert.ok(named.endsWith(` · ${route}`), 'the description of the route is kept whole');
  assert.equal(namedDescription('USDC', 'Holders and transfers.'), 'USDC · Holders and transfers.');
  assert.equal(namedDescription('', route), route);
});

test('a name written by a stranger cannot reorder the title nor fill it', () => {
  assert.equal(documentName('\u202eevil\u0007 name\u200f '), 'evil name');
  assert.equal(letters(documentName('x'.repeat(200))), 48);
  assert.equal(documentName(null), '');
  // Emoji count as one letter each and are never cut in two.
  assert.equal(documentName('🦑'.repeat(60)), `${'🦑'.repeat(47)}…`);
});

test('a token is named with its symbol, and only a record that is ready has a name', () => {
  assert.equal(tokenTitle({ name: 'Wrapped Ether', symbol: 'WETH' }), 'Wrapped Ether (WETH)');
  assert.equal(tokenTitle({ name: 'USDC', symbol: 'USDC' }), 'USDC');
  assert.equal(recordName({ kind: 'token', phase: 'ready', data: { name: 'Wrapped Ether', symbol: 'WETH' } }), 'Wrapped Ether (WETH)');
  assert.equal(recordName({ kind: 'token', phase: 'pending', data: { name: 'Wrapped Ether' } }), '');
  assert.equal(recordName({ kind: 'block', phase: 'ready', data: {} }), '');
});
