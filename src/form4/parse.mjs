// Form 4 (statement of changes in beneficial ownership) parsing.
//
// Only open-market purchases (transaction code P) and sales (code S) of
// non-derivative securities are kept. Grants, option exercises, tax
// withholding and gifts say little about an insider's view of the price and
// would swamp the feed.

import { parseSubmissionText } from '../lib/sgml.mjs';
import { parseXml, num, str, bool, asArray } from '../lib/xml.mjs';
import { cleanForm4Symbol, prettyName, prettyPerson } from '../lib/tickers.mjs';
import { sicToSector } from '../lib/sectors.mjs';

const ROLE_ORDER = ['CEO', 'CFO', 'Chair', 'Officer', 'Director', '10% owner', 'Other'];

export function roleOf(owner) {
  const title = (owner.officerTitle ?? '').trim();
  const t = title.toLowerCase();
  let group = 'Other';
  if (owner.isOfficer) {
    if (/chief executive|\bceo\b/.test(t)) group = 'CEO';
    else if (/chief financial|\bcfo\b/.test(t)) group = 'CFO';
    else if (/chair/.test(t)) group = 'Chair';
    else group = 'Officer';
  } else if (owner.isDirector) group = 'Director';
  else if (owner.isTenPercentOwner) group = '10% owner';

  const parts = [];
  if (owner.isOfficer) parts.push(title || 'Officer');
  if (owner.isDirector) parts.push('Director');
  if (owner.isTenPercentOwner) parts.push('10% owner');
  if (!parts.length) parts.push(owner.otherText?.trim() || 'Other');
  return { group, text: parts.join(', ') };
}

export function parseForm4Xml(xml) {
  const doc = parseXml(xml).ownershipDocument;
  if (!doc) return null;
  const issuer = doc.issuer ?? {};
  const owners = asArray(doc.reportingOwner).map((o) => {
    const rel = o.reportingOwnerRelationship ?? {};
    return {
      cik: str(o.reportingOwnerId?.rptOwnerCik) ? String(Number(str(o.reportingOwnerId.rptOwnerCik))) : null,
      name: str(o.reportingOwnerId?.rptOwnerName) ?? '',
      isDirector: bool(rel.isDirector),
      isOfficer: bool(rel.isOfficer),
      isTenPercentOwner: bool(rel.isTenPercentOwner),
      isOther: bool(rel.isOther),
      officerTitle: str(rel.officerTitle),
      otherText: str(rel.otherText),
    };
  });
  const plan = doc.aff10b5One == null ? null : bool(doc.aff10b5One);
  const transactions = asArray(doc.nonDerivativeTable?.nonDerivativeTransaction).map((t) => ({
    title: str(t.securityTitle),
    date: str(t.transactionDate),
    code: str(t.transactionCoding?.transactionCode),
    shares: num(t.transactionAmounts?.transactionShares),
    price: num(t.transactionAmounts?.transactionPricePerShare),
    acquired: str(t.transactionAmounts?.transactionAcquiredDisposedCode),
    sharesAfter: num(t.postTransactionAmounts?.sharesOwnedFollowingTransaction),
    ownership: str(t.ownershipNature?.directOrIndirectOwnership) ?? 'D',
  }));
  return {
    documentType: str(doc.documentType),
    periodOfReport: str(doc.periodOfReport),
    issuer: {
      cik: str(issuer.issuerCik) ? String(Number(str(issuer.issuerCik))) : null,
      name: str(issuer.issuerName) ?? '',
      symbolRaw: str(issuer.issuerTradingSymbol),
      ticker: cleanForm4Symbol(str(issuer.issuerTradingSymbol)),
    },
    owners,
    plan,
    transactions,
  };
}

/**
 * Collapse a filing into one row per (buy|sell, date, direct|indirect). A sale
 * is usually reported as many partial fills at slightly different prices; the
 * row carries total shares and the share-weighted average price.
 */
export function summarizeForm4(parsed, meta = {}) {
  if (!parsed || !parsed.issuer.cik || !parsed.owners.length) return [];
  const roles = parsed.owners.map(roleOf);
  const lead = roles.map((r, i) => ({ r, i })).sort((a, b) => ROLE_ORDER.indexOf(a.r.group) - ROLE_ORDER.indexOf(b.r.group))[0];
  const owner = parsed.owners[0];

  const groups = new Map();
  for (const t of parsed.transactions) {
    if (t.code !== 'P' && t.code !== 'S') continue;
    if (!(t.shares > 0) || !/^\d{4}-\d{2}-\d{2}/.test(t.date ?? '')) continue;
    if ((t.code === 'P' && t.acquired === 'D') || (t.code === 'S' && t.acquired === 'A')) continue; // contradictory row
    const key = `${t.code}|${t.date.slice(0, 10)}|${t.ownership}`;
    let g = groups.get(key);
    if (!g) { g = { code: t.code, date: t.date.slice(0, 10), ownership: t.ownership === 'I' ? 'I' : 'D', shares: 0, pricedShares: 0, cost: 0, sharesAfter: null }; groups.set(key, g); }
    g.shares += t.shares;
    if (t.price > 0) { g.pricedShares += t.shares; g.cost += t.shares * t.price; }
    if (t.sharesAfter != null) g.sharesAfter = t.sharesAfter;
  }

  return [...groups.values()].map((g) => {
    const price = g.pricedShares > 0 ? g.cost / g.pricedShares : null;
    return {
      accession: meta.accession ?? null,
      filedDate: meta.filedDate ?? null,
      acceptedAt: meta.acceptedAt ?? null,
      txDate: g.date,
      issuerCik: parsed.issuer.cik,
      ticker: parsed.issuer.ticker,
      issuer: prettyName(parsed.issuer.name),
      owner: prettyPerson(owner.name),
      ownerCik: owner.cik,
      owners: parsed.owners.length,
      roleGroup: lead.r.group,
      role: lead.r.text,
      code: g.code,
      shares: Math.round(g.shares * 1000) / 1000,
      price: price == null ? null : Math.round(price * 10_000) / 10_000,
      value: price == null ? null : Math.round(g.shares * price),
      sharesAfter: g.sharesAfter,
      ownership: g.ownership,
      plan: parsed.plan == null ? null : parsed.plan ? 1 : 0,
      amend: meta.form === '4/A' ? 1 : 0,
      sector: meta.sic ? sicToSector(meta.sic) : null,
    };
  });
}

/** Parse a complete Form 4 submission text file. Returns null when the filing has no ownership XML. */
export function parseForm4Submission(txt, { accession, form } = {}) {
  const { header, documents } = parseSubmissionText(txt);
  const xmlDoc = documents.find((d) => d.xml && /<ownershipDocument[\s>]/.test(d.xml.slice(0, 2000)));
  if (!xmlDoc) return null;
  const parsed = parseForm4Xml(xmlDoc.xml);
  if (!parsed) return null;
  const sic = header.issuer?.sic ?? null;
  const rows = summarizeForm4(parsed, {
    accession: accession ?? header.accession,
    filedDate: header.filedDate,
    acceptedAt: header.acceptedAt,
    form: form ?? header.formType,
    sic,
  });
  return {
    rows,
    issuer: { cik: parsed.issuer.cik, ticker: parsed.issuer.ticker, name: prettyName(parsed.issuer.name), sic, sicDescription: header.issuer?.sicDescription ?? null },
  };
}
