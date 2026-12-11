// Official index of House financial disclosure filings, published by the Clerk
// of the House as one ZIP per year (https://disclosures-clerk.house.gov).
//
// The index says who filed a periodic transaction report (PTR) and when, and
// links to the PDF. It does not contain the transactions themselves; those are
// inside each PDF (see house-ptr.mjs). No API key and no account are needed.
//
// Use of these reports is restricted by 5 U.S.C. 13107: among other things they
// may not be used for a commercial purpose other than by news media, or to
// solicit money.

import { unzipSync, strFromU8 } from 'fflate';
import { parseXml, str, asArray } from '../../lib/xml.mjs';
import { anyToIso } from '../../lib/dates.mjs';

export const houseIndexUrl = (year) => `https://disclosures-clerk.house.gov/public_disc/financial-pdfs/${year}FD.zip`;
export const housePtrUrl = (year, docId) => `https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/${year}/${docId}.pdf`;

/** Parse the XML index inside the yearly ZIP. Returns PTR filings only. */
export function parseHouseIndexXml(xml) {
  const doc = parseXml(xml);
  const members = asArray(doc.FinancialDisclosure?.Member);
  const out = [];
  for (const m of members) {
    if ((str(m.FilingType) ?? '').toUpperCase() !== 'P') continue;
    const docId = str(m.DocID);
    const year = str(m.Year);
    const filedDate = anyToIso(str(m.FilingDate));
    if (!docId || !year || !filedDate) continue;
    const stateDst = (str(m.StateDst) ?? '').toUpperCase();
    const name = [str(m.Prefix), str(m.First), str(m.Last), str(m.Suffix)].filter(Boolean).join(' ').replace(/\s+/g, ' ');
    out.push({
      chamber: 'House',
      member: name || 'Unknown',
      state: /^[A-Z]{2}/.test(stateDst) ? stateDst.slice(0, 2) : null,
      district: /^[A-Z]{2}\d+/.test(stateDst) ? stateDst.slice(2) : null,
      filedDate,
      docId,
      url: housePtrUrl(year, docId),
    });
  }
  return out;
}

/** `client` is a source client (src/lib/source-client.mjs): polite spacing, and it stops on a refusal. */
export async function fetchHouseFilings({ year, client }) {
  const bytes = await client.getBytes(houseIndexUrl(year), { timeout: 40_000, accept: 'application/zip, */*' });
  if (!bytes) return { filings: [], note: `House Clerk index for ${year} not found.` };
  let files;
  try { files = unzipSync(bytes); } catch { throw new Error('House Clerk index was not a ZIP file.'); }
  const name = Object.keys(files).find((n) => n.toLowerCase().endsWith('.xml'));
  if (!name) throw new Error('House Clerk ZIP did not contain an XML index.');
  const filings = parseHouseIndexXml(strFromU8(files[name]));
  return { filings, note: filings.length ? null : 'House Clerk index parsed but contained no periodic transaction reports; its format may have changed.' };
}
