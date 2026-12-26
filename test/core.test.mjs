import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeArabic,
  validateIban,
  xlmToStroops,
  stroopsToXlm,
  STROOPS_PER_XLM,
} from '../src/core.mjs';

test('normalizeArabic strips diacritics and tatweel and unifies alef/ya', () => {
  const out = normalizeArabic('أَهْــلاً بِكُمْ فِي سَنَد');
  assert.equal(out.normalized, 'اهلا بكم في سند');
  assert.ok(out.stats.removedMarks > 0);
  assert.equal(out.stats.inputChars, [...'أَهْــلاً بِكُمْ فِي سَنَد'].length);
});

test('normalizeArabic converts Arabic-Indic and Persian digits', () => {
  const out = normalizeArabic('سنة ١٤٤٨ و ۱۴۰۴');
  assert.equal(out.normalized, 'سنة 1448 و 1404');
  assert.equal(out.stats.digitsConverted, 8);
});

test('normalizeArabic builds a folded search key', () => {
  const out = normalizeArabic('اللغةُ العربيةُ، جميلةٌ!');
  assert.equal(out.normalized, 'اللغة العربية، جميلة!');
  assert.equal(out.searchKey, 'اللغه العربيه جميله');
});

test('validateIban accepts a known valid Saudi IBAN', () => {
  const out = validateIban('SA03 8000 0000 6080 1016 7519');
  assert.equal(out.valid, true);
  assert.equal(out.countryCode, 'SA');
  assert.equal(out.country.supported, true);
  assert.equal(out.checks.mod97, true);
  assert.equal(out.checks.lengthOk, true);
  assert.equal(out.formatted, 'SA03 8000 0000 6080 1016 7519');
  assert.equal(out.bankCode, '80');
});

test('validateIban rejects a bad checksum', () => {
  const out = validateIban('SA03 8000 0000 6080 1016 7518');
  assert.equal(out.valid, false);
  assert.equal(out.checks.mod97, false);
  assert.equal(out.checks.lengthOk, true);
});

test('validateIban flags wrong length and unsupported countries', () => {
  const short = validateIban('SA038000000060801016751');
  assert.equal(short.valid, false);
  assert.equal(short.checks.lengthOk, false);
  assert.equal(short.checks.expectedLength, 24);

  const unknown = validateIban('DE89370400440532013000');
  assert.equal(unknown.valid, false);
  assert.equal(unknown.country.supported, false);
  assert.equal(unknown.checks.mod97, true);
});

test('XLM <-> stroops conversion is exact', () => {
  assert.equal(STROOPS_PER_XLM, 10_000_000n);
  assert.equal(xlmToStroops('0.1'), 1_000_000n);
  assert.equal(xlmToStroops('10000.5000000'), 100_005_000_000n);
  assert.equal(stroopsToXlm(1_000_000n), '0.1000000');
  assert.equal(stroopsToXlm(100_005_000_000n), '10000.5000000');
  assert.throws(() => xlmToStroops('abc'));
});
