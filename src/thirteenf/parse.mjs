// Form 13F parsing: cover page (primary_doc.xml) and information table.

import { parseSubmissionText } from '../lib/sgml.mjs';
import { parseXml, num, str, asArray } from '../lib/xml.mjs';
import { mdyToIso } from '../lib/dates.mjs';
import { normCusip } from '../lib/tickers.mjs';

// Before 3 January 2023 the "value" column was reported in thousands of
// dollars; from that date it is in whole dollars (SEC Release 34-95148).
const DOLLARS_SINCE = '2023-01-03';

export function parse13FCover(xml) {
  const doc = parseXml(xml);
  const sub = doc.edgarSubmission ?? {};
  const header = sub.headerData ?? {};
  const form = sub.formData ?? {};
  const cover = form.coverPage ?? {};
  const summary = form.summaryPage ?? {};
  const amendment = cover.amendmentInfo ?? {};

  const otherManagers = asArray(cover.otherManagersInfo?.otherManager).map((m) => ({
    name: str(m.name),
    cik: str(m.cik) ? String(Number(str(m.cik))) : null,
    fileNumber: str(m.form13FFileNumber),
  })).filter((m) => m.name);

  const isAmendment = /^(true|1|y)$/i.test(str(cover.isAmendment) ?? '');
  return {
    submissionType: str(header.submissionType),
    period: mdyToIso(str(cover.reportCalendarOrQuarter)) ?? mdyToIso(str(header.filerInfo?.periodOfReport)),
    isAmendment,
    amendmentNo: num(cover.amendmentNo),
    amendmentType: isAmendment ? (str(amendment.amendmentType) ?? str(cover.amendmentType) ?? null) : null,
    reportType: str(cover.reportType),
    managerName: str(cover.filingManager?.name),
    fileNumber: str(cover.form13FFileNumber),
    tableEntryTotal: num(summary.tableEntryTotal),
    tableValueTotal: num(summary.tableValueTotal),
    otherIncludedManagers: num(summary.otherIncludedManagersCount),
    confidentialOmitted: /^(true|1|y)$/i.test(str(summary.isConfidentialOmitted) ?? ''),
    otherManagers,
  };
}

export function parse13FInfoTable(xml) {
  const doc = parseXml(xml);
  const rows = asArray(doc.informationTable?.infoTable);
  const out = [];
  for (const r of rows) {
    const cusip = normCusip(str(r.cusip));
    const shares = num(r.shrsOrPrnAmt?.sshPrnamt);
    const value = num(r.value);
    if (!cusip || shares == null || value == null) continue;
    const pc = str(r.putCall);
    out.push({
      issuer: str(r.nameOfIssuer) ?? '',
      cls: str(r.titleOfClass) ?? '',
      cusip,
      value,
      shares,
      type: (str(r.shrsOrPrnAmt?.sshPrnamtType) ?? 'SH').toUpperCase() === 'PRN' ? 'PRN' : 'SH',
      putCall: pc ? (/^p/i.test(pc) ? 'Put' : /^c/i.test(pc) ? 'Call' : null) : null,
    });
  }
  return out;
}

export const positionKey = (p) => `${p.cusip}|${p.putCall ?? ''}|${p.type}`;

/**
 * A manager lists the same security on several lines (one per co-manager
 * combination or voting split). Collapse them into one position per
 * security + put/call + share type.
 */
export function aggregatePositions(rows, { valueMultiplier = 1 } = {}) {
  const map = new Map();
  for (const r of rows) {
    const k = positionKey(r);
    let p = map.get(k);
    if (!p) {
      p = { k, cusip: r.cusip, issuer: r.issuer, cls: r.cls, putCall: r.putCall, type: r.type, value: 0, shares: 0, lines: 0 };
      map.set(k, p);
    }
    p.value += r.value * valueMultiplier;
    p.shares += r.shares;
    p.lines += 1;
  }
  return [...map.values()].sort((a, b) => b.value - a.value);
}

/**
 * Parse a complete 13F submission text file.
 * @returns {{ cover, positions, totals, warnings: string[] }}
 */
export function parse13FSubmission(txt, { filedDate } = {}) {
  const { header, documents } = parseSubmissionText(txt);
  const warnings = [];
  const xmlDocs = documents.filter((d) => d.xml);
  const coverDoc = xmlDocs.find((d) => /<(?:\w+:)?edgarSubmission[\s>]/.test(d.xml.slice(0, 4000)));
  const tableDoc = xmlDocs.find((d) => /<(?:\w+:)?informationTable[\s>]/.test(d.xml.slice(0, 4000)));
  if (!coverDoc) throw new Error('13F submission has no cover page XML (primary_doc.xml)');

  const cover = parse13FCover(coverDoc.xml);
  const filed = filedDate ?? header.filedDate;
  const valueMultiplier = filed && filed < DOLLARS_SINCE ? 1000 : 1;

  let positions = [];
  let lines = 0;
  if (tableDoc) {
    const rows = parse13FInfoTable(tableDoc.xml);
    lines = rows.length;
    positions = aggregatePositions(rows, { valueMultiplier });
  } else if (!/NOTICE/i.test(cover.reportType ?? '')) {
    warnings.push('No information table found in this filing.');
  }

  const value = positions.reduce((s, p) => s + p.value, 0);
  if (cover.tableValueTotal != null && value > 0) {
    const stated = cover.tableValueTotal * valueMultiplier;
    if (Math.abs(stated - value) / value > 0.01) warnings.push(`Sum of positions (${Math.round(value)}) differs from the cover page total (${Math.round(stated)}).`);
  }
  if (cover.tableEntryTotal != null && lines && cover.tableEntryTotal !== lines) warnings.push(`Cover page lists ${cover.tableEntryTotal} entries; the table has ${lines}.`);

  return {
    cover,
    acceptedAt: header.acceptedAt,
    filedDate: filed ?? null,
    positions,
    totals: { value, positions: positions.length, lines },
    warnings,
  };
}
