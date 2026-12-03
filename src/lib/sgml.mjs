// Parser for EDGAR "complete submission text files" (<accession>.txt).
//
// One request returns the SGML header (acceptance time, filer and issuer
// details, SIC code) plus every document in the filing, so both the 13F and
// the Form 4 pipelines read filings this way.

import { edgarAcceptanceToIso, compactToIso } from './dates.mjs';

const SECTION_NAMES = new Set(['ISSUER', 'REPORTING-OWNER', 'FILER', 'SUBJECT COMPANY', 'FILED BY', 'FILED FOR']);

export function parseSubmissionText(txt) {
  const text = String(txt ?? '');
  return { header: parseHeader(text), documents: parseDocuments(text) };
}

function parseHeader(text) {
  const start = text.indexOf('<SEC-HEADER>');
  const end = text.indexOf('</SEC-HEADER>');
  const raw = start >= 0 && end > start ? text.slice(start, end) : text.slice(0, 20_000);
  const header = { acceptedAt: null, accession: null, formType: null, period: null, filedDate: null, issuer: null, owners: [], filers: [] };

  const accepted = /<ACCEPTANCE-DATETIME>\s*(\d{14})/.exec(raw);
  if (accepted) header.acceptedAt = edgarAcceptanceToIso(accepted[1]);

  let section = null; // current top-level block, e.g. { kind: 'ISSUER', fields: {} }
  const flush = () => {
    if (!section) return;
    const f = section.fields;
    const sicLine = f['STANDARD INDUSTRIAL CLASSIFICATION'];
    const sic = sicLine ? /\[(\d{3,4})\]/.exec(sicLine)?.[1] ?? null : null;
    const entity = {
      name: f['COMPANY CONFORMED NAME'] ?? null,
      cik: f['CENTRAL INDEX KEY'] ? String(Number(f['CENTRAL INDEX KEY'])) : null,
      sic: sic ? Number(sic) : null,
      sicDescription: sicLine ? sicLine.replace(/\s*\[\d{3,4}\]\s*$/, '').trim() || null : null,
    };
    if (section.kind === 'ISSUER' || section.kind === 'SUBJECT COMPANY') header.issuer = entity;
    else if (section.kind === 'REPORTING-OWNER') header.owners.push(entity);
    else header.filers.push(entity);
    section = null;
  };

  for (const line of raw.split(/\r?\n/)) {
    const m = /^(\s*)([A-Z][A-Z0-9 \-/&.']*?):\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, indent, key, value] = m;
    const v = value.trim();
    if (!indent && !v && SECTION_NAMES.has(key)) { flush(); section = { kind: key, fields: {} }; continue; }
    if (section && indent) {
      // Keep the first occurrence: a block repeats keys such as STATE under its addresses.
      if (v && !(key in section.fields)) section.fields[key] = v;
      continue;
    }
    if (!indent && v) {
      if (key === 'ACCESSION NUMBER') header.accession = v;
      else if (key === 'CONFORMED SUBMISSION TYPE') header.formType = v;
      else if (key === 'CONFORMED PERIOD OF REPORT') header.period = compactToIso(v);
      else if (key === 'FILED AS OF DATE') header.filedDate = compactToIso(v);
    }
  }
  flush();
  return header;
}

function tagValue(block, tag) {
  const i = block.indexOf(`<${tag}>`);
  if (i < 0) return null;
  const from = i + tag.length + 2;
  const nl = block.indexOf('\n', from);
  return block.slice(from, nl < 0 ? undefined : nl).trim() || null;
}

function parseDocuments(text) {
  const docs = [];
  let pos = 0;
  for (;;) {
    const start = text.indexOf('<DOCUMENT>', pos);
    if (start < 0) break;
    let end = text.indexOf('</DOCUMENT>', start);
    if (end < 0) end = text.length;
    const block = text.slice(start, end);
    const head = block.slice(0, 2000);
    const doc = {
      type: tagValue(head, 'TYPE'),
      sequence: Number(tagValue(head, 'SEQUENCE')) || null,
      filename: tagValue(head, 'FILENAME'),
      description: tagValue(head, 'DESCRIPTION'),
      xml: null,
    };
    const x0 = block.indexOf('<XML>');
    if (x0 >= 0) {
      const x1 = block.lastIndexOf('</XML>');
      doc.xml = block.slice(x0 + 5, x1 > x0 ? x1 : undefined).trim();
    }
    docs.push(doc);
    pos = end + 11;
  }
  return docs;
}
