import { XMLParser } from 'fast-xml-parser';

// Tags that may repeat. Listing them makes the parser always return arrays,
// so a filing with one holding parses the same way as one with thousands.
const ARRAY_TAGS = new Set([
  'infoTable', 'otherManager', 'otherManager2',
  'reportingOwner', 'nonDerivativeTransaction', 'nonDerivativeHolding',
  'derivativeTransaction', 'derivativeHolding', 'footnote', 'ownerSignature',
  'Member',
]);

const parser = new XMLParser({
  ignoreAttributes: true,
  removeNSPrefix: true, // filers use ns1:, n1:, or no prefix for the same schema
  parseTagValue: false, // keep CUSIPs and CIKs as strings (leading zeros matter)
  trimValues: true,
  isArray: (name) => ARRAY_TAGS.has(name),
});

export function parseXml(xml) {
  return parser.parse(String(xml ?? ''));
}

/** Read a number from "1,234.5", " 1234 " or a { value: "..." } wrapper. Null when absent or not numeric. */
export function num(v) {
  if (v == null) return null;
  if (typeof v === 'object') v = v.value ?? v['#text'];
  if (v == null) return null;
  const s = String(v).replace(/[$,\s]/g, '');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function str(v) {
  if (v == null) return null;
  if (typeof v === 'object') v = v.value ?? v['#text'];
  if (v == null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}

/** Ownership XML uses "1"/"0" in older schemas and "true"/"false" in newer ones. */
export function bool(v) {
  const s = str(v);
  if (s == null) return false;
  return s === '1' || s.toLowerCase() === 'true' || s.toLowerCase() === 'y';
}

export const asArray = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
