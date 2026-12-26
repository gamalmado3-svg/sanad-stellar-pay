// Pure, dependency-free helpers: Arabic text normalization, MENA IBAN validation,
// and XLM <-> stroops conversion. Kept side-effect free so they are easy to test.

export const STROOPS_PER_XLM = 10_000_000n;

const ARABIC_INDIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

// MENA IBAN registry subset (country code -> ISO length + names).
export const IBAN_COUNTRIES = {
  AE: { length: 23, nameEn: 'United Arab Emirates', nameAr: 'الإمارات العربية المتحدة' },
  BH: { length: 22, nameEn: 'Bahrain', nameAr: 'البحرين' },
  DJ: { length: 27, nameEn: 'Djibouti', nameAr: 'جيبوتي' },
  DZ: { length: 26, nameEn: 'Algeria', nameAr: 'الجزائر' },
  EG: { length: 29, nameEn: 'Egypt', nameAr: 'مصر' },
  IQ: { length: 23, nameEn: 'Iraq', nameAr: 'العراق' },
  JO: { length: 30, nameEn: 'Jordan', nameAr: 'الأردن' },
  KW: { length: 30, nameEn: 'Kuwait', nameAr: 'الكويت' },
  LB: { length: 28, nameEn: 'Lebanon', nameAr: 'لبنان' },
  LY: { length: 25, nameEn: 'Libya', nameAr: 'ليبيا' },
  MA: { length: 28, nameEn: 'Morocco', nameAr: 'المغرب' },
  MR: { length: 27, nameEn: 'Mauritania', nameAr: 'موريتانيا' },
  OM: { length: 23, nameEn: 'Oman', nameAr: 'عُمان' },
  PS: { length: 29, nameEn: 'Palestine', nameAr: 'فلسطين' },
  QA: { length: 29, nameEn: 'Qatar', nameAr: 'قطر' },
  SA: { length: 24, nameEn: 'Saudi Arabia', nameAr: 'السعودية' },
  SD: { length: 18, nameEn: 'Sudan', nameAr: 'السودان' },
  SO: { length: 23, nameEn: 'Somalia', nameAr: 'الصومال' },
  SY: { length: 22, nameEn: 'Syria', nameAr: 'سوريا' },
  TN: { length: 24, nameEn: 'Tunisia', nameAr: 'تونس' },
  YE: { length: 30, nameEn: 'Yemen', nameAr: 'اليمن' },
};

function isArabicMark(cp) {
  return (
    (cp >= 0x0610 && cp <= 0x061a) || // signs / marks
    (cp >= 0x064b && cp <= 0x065f) || // harakat / tanween
    cp === 0x0670 || // superscript alef
    (cp >= 0x06d6 && cp <= 0x06ed) || // Quranic annotation marks
    cp === 0x0640 // tatweel (kashida)
  );
}

/**
 * Normalize Arabic text for search / matching:
 * strip diacritics + tatweel, unify alef/ya forms, convert Arabic-Indic and
 * Persian digits to ASCII, and build a whitespace-free search key.
 */
export function normalizeArabic(input) {
  if (typeof input !== 'string') throw new TypeError('text must be a string');
  let removedMarks = 0;
  let digitsConverted = 0;
  let normalized = '';

  for (const ch of input) {
    const cp = ch.codePointAt(0);
    if (isArabicMark(cp)) {
      removedMarks += 1;
      continue;
    }
    const ai = ARABIC_INDIC_DIGITS.indexOf(ch);
    if (ai !== -1) {
      normalized += String(ai);
      digitsConverted += 1;
      continue;
    }
    const pi = PERSIAN_DIGITS.indexOf(ch);
    if (pi !== -1) {
      normalized += String(pi);
      digitsConverted += 1;
      continue;
    }
    if (ch === 'أ' || ch === 'إ' || ch === 'آ' || ch === 'ٱ') {
      normalized += 'ا';
      continue;
    }
    if (ch === 'ى') {
      normalized += 'ي';
      continue;
    }
    normalized += ch;
  }

  // Search key: extra folding for matching + strip punctuation + collapse spaces.
  const searchKey = normalized
    .toLowerCase()
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ء/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

  return {
    normalized,
    searchKey,
    stats: {
      inputChars: [...input].length,
      outputChars: [...normalized].length,
      removedMarks,
      digitsConverted,
    },
  };
}

/** ISO 13616 IBAN check using mod-97 (no external registry call). */
export function validateIban(raw) {
  if (typeof raw !== 'string') throw new TypeError('iban must be a string');
  const compact = raw.replace(/[\s-]/g, '').toUpperCase();
  const countryCode = compact.slice(0, 2);
  const info = Object.prototype.hasOwnProperty.call(IBAN_COUNTRIES, countryCode)
    ? IBAN_COUNTRIES[countryCode]
    : null;
  const formatOk = /^[A-Z]{2}[0-9]{2}[A-Z0-9]{10,30}$/.test(compact);
  const lengthOk = info ? compact.length === info.length : null;

  let mod97 = false;
  if (formatOk) {
    const rearranged = compact.slice(4) + compact.slice(0, 4);
    let rem = 0;
    for (const ch of rearranged) {
      const value = ch >= '0' && ch <= '9' ? Number(ch) : ch.charCodeAt(0) - 55;
      rem = (rem * (value >= 10 ? 100 : 10) + value) % 97;
    }
    mod97 = rem === 1;
  }

  const valid = Boolean(formatOk && mod97 && info && lengthOk === true);
  const grouped = compact.replace(/(.{4})/g, '$1 ').trim();

  return {
    valid,
    iban: compact,
    formatted: grouped,
    countryCode,
    country: info ? { nameEn: info.nameEn, nameAr: info.nameAr, supported: true } : { supported: false },
    checks: {
      formatOk,
      lengthOk,
      expectedLength: info ? info.length : null,
      actualLength: compact.length,
      mod97,
    },
    bankCode: compact.length >= 8 ? compact.slice(4, 6) : null,
  };
}

/** Convert a decimal XLM string (Horizon format, up to 7 decimals) to stroops. */
export function xlmToStroops(amount) {
  const s = String(amount).trim();
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) throw new Error(`invalid XLM amount: ${amount}`);
  const whole = BigInt(m[1]);
  const frac = (m[2] || '').padEnd(7, '0').slice(0, 7);
  return whole * STROOPS_PER_XLM + BigInt(frac || '0');
}

/** Convert stroops (bigint | number | string) to a 7-decimal XLM string. */
export function stroopsToXlm(stroops) {
  const v = BigInt(stroops);
  const whole = v / STROOPS_PER_XLM;
  const frac = (v % STROOPS_PER_XLM).toString().padStart(7, '0');
  return `${whole}.${frac}`;
}
