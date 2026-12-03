// EDGAR daily index parsing. The daily index lists every filing accepted on a
// business day; it is how the tracker finds all Form 4 filings market-wide
// without crawling.

import { anyToIso } from '../lib/dates.mjs';

/** master.YYYYMMDD.idx: "CIK|Company Name|Form Type|Date Filed|File Name" */
export function parseMasterIndex(text) {
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const parts = line.split('|');
    if (parts.length < 5 || !/^\d+$/.test(parts[0])) continue;
    // Read the last three fields from the right: a company name may itself contain '|'.
    const path = parts[parts.length - 1].trim();
    if (!path.startsWith('edgar/')) continue;
    out.push({
      cik: String(Number(parts[0])),
      company: parts.slice(1, -3).join('|').trim(),
      form: parts[parts.length - 3].trim(),
      filedDate: anyToIso(parts[parts.length - 2]),
      path,
    });
  }
  return out;
}

/** form.YYYYMMDD.idx: fixed-width "Form Type  Company Name  CIK  Date Filed  File Name" */
export function parseFormIndex(text) {
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    // The form type ends at the first run of two or more spaces (lazy, so "4" is not glued to the company name).
    const m = /^(\S(?:.*?\S)??)\s{2,}(.*?)\s+(\d{1,10})\s+(\d{8}|\d{4}-\d{2}-\d{2})\s+(edgar\/\S+)\s*$/.exec(line);
    if (!m) continue;
    out.push({ cik: String(Number(m[3])), company: m[2].trim(), form: m[1].trim(), filedDate: anyToIso(m[4]), path: m[5] });
  }
  return out;
}

export function accessionFromPath(path) {
  const m = /(\d{10}-\d{2}-\d{6})(?:\.txt)?$/.exec(path);
  return m ? m[1] : null;
}

/**
 * Unique Form 4 filings in an index. Each filing is listed once under the
 * issuer and once under every reporting owner, and daily files can contain
 * exact duplicate lines, so de-duplicate on the accession number.
 */
export function form4Queue(entries, forms = ['4', '4/A']) {
  const want = new Set(forms);
  const seen = new Map();
  for (const e of entries) {
    if (!want.has(e.form)) continue;
    const accession = accessionFromPath(e.path);
    if (!accession || seen.has(accession)) continue;
    seen.set(accession, { accession, path: e.path, form: e.form });
  }
  return [...seen.values()].sort((a, b) => a.accession.localeCompare(b.accession));
}
