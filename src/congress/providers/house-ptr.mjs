// Reads the transactions out of a House periodic transaction report (PTR) PDF.
//
// The Clerk of the House publishes every member's PTR as a PDF. Electronic filings
// are real text PDFs with one layout, which is what this reads:
//
//   ID Owner Asset Transaction Type Date Notification Date Amount Cap. Gains > $200?   (repeated on every page)
//   <asset name, may wrap over several lines> (TICKER) [ST] S 11/06/2026 11/16/2026 $15,001 - $50,000
//   Filing Status: New                      } small label lines under each transaction.
//   Subholding Of: Some IRA                 } The labels are set in small capitals,
//   Description: Fixed Coupon               } and the text layer returns the small
//   Location: US                            } letters as NUL characters.
//   * For the complete list of asset type abbreviations ...
//   Initial Public Offering / Investment Vehicle Details: "Some IRA (Owner: SP)"
//   Certification ... "Digitally Signed: Hon. Name , 12/01/2026"   "Filing ID #20035340"
//
// Scanned (paper) filings have no text layer and are not read; the caller lists them
// as filings with a link to the original.
//
// The read is strict on purpose. Each transaction has to match the whole row pattern, and a
// filing is only reported as fully read when the number of transactions found equals the
// number of "[TYPE]" markers and of "Filing Status" labels on the pages. Otherwise the rows
// that were read are still returned, flagged as partial, and the caller says so on the page.

const NUL = '\u0000';

/** Electronic filings have an 8-digit document id starting with 2; scanned paper filings do not. */
export const isElectronicDocId = (docId) => /^2\d{7}$/.test(String(docId ?? ''));

/** Bump when the reader changes in a way that should re-read filings that were read before. */
export const PTR_PARSER_VERSION = 1;

const ASSET_TYPES = {
  '4K': '401(k) or similar plan', '5C': '529 college savings plan', '5F': '529 portfolio', '5P': '529 prepaid tuition plan',
  AB: 'Asset-backed security', BA: 'Bank account', BK: 'Brokerage account', CO: 'Collectible', CS: 'Corporate bond or note',
  CT: 'Cryptocurrency', DB: 'Defined benefit pension', DO: 'Debt obligation', DS: 'Delaware statutory trust',
  EF: 'Exchange-traded fund', EQ: 'Excepted investment fund', ET: 'Exchange-traded note', FA: 'Farm',
  FE: 'Foreign exchange position', FN: 'Fixed annuity', FU: 'Future', GS: 'Government security',
  HE: 'Hedge or private equity fund', IC: 'Investment club', IH: 'Individual holding', IP: 'Intellectual property or royalty',
  IR: 'IRA', MA: 'Managed account', MF: 'Mutual fund', MO: 'Mortgage', OI: 'Ownership interest',
  OL: 'Other investment security', OP: 'Option', OT: 'Other', PE: 'Private equity fund', PM: 'Precious metal',
  PS: 'Stock (not publicly traded)', RE: 'Real estate investment trust', RP: 'Real property', RS: 'Restricted stock units',
  SA: 'Stock appreciation right', ST: 'Stock', TR: 'Trust', VA: 'Variable annuity', VI: 'Variable insurance', WU: 'Whole or universal insurance',
};

const TX_TEXT = { P: 'Purchase', S: 'Sale', 'S (partial)': 'Sale (Partial)', 'S (full)': 'Sale (Full)', E: 'Exchange' };

// Lines that are page furniture rather than content.
const FURNITURE = [/^Clerk of the House of Representatives\b/i, /^Page \d+(?: of \d+)?$/i];
const HEADER_LINES = new Set(['Type', 'Date Notification', 'Date', 'Amount Cap.', 'Gains >', '$200?']);
const TABLE_START = 'ID Owner Asset Transaction';
const TABLE_END = /^\* For the complete list of asset type abbreviations/i;
const FILING_ID = /^Filing ID #(\d+)$/i;
const SIGNED = /^Digitally Signed:.*?,\s*(\d{1,2}\/\d{1,2}\/\d{4})\s*$/i;

// One transaction: "<asset> [TYPE] <S|P|E> <date> <notified> <amount>". The stream it runs over has
// every line joined with a space, so a name or an amount that wraps over lines still matches.
const ENTRY = new RegExp(
  '(.+?)\\s*\\[([A-Za-z]{2})\\]\\s+(S \\(partial\\)|S \\(full\\)|P|S|E)\\s+(\\d{1,2}/\\d{1,2}/\\d{4})\\s+(\\d{1,2}/\\d{1,2}/\\d{4})\\s+'
  + '(Over \\$[\\d,]+|\\$[\\d,]+(?:\\s*-\\s*\\$[\\d,]+)?)',
  'gs',
);
const MARK = '\u0001';
const SENTINEL = new RegExp(`${MARK}(\\d+)${MARK}`, 'g');
const LEAD = new RegExp(`^(?:\\s*${MARK}\\d+${MARK})+`);
const TAIL_OF_ROW = /\d{1,2}\/\d{1,2}\/\d{4}\s+\d{1,2}\/\d{1,2}\/\d{4}\s+(?:Over \$[\d,]+|\$[\d,]+(?:\s*-\s*\$[\d,]+)?)/g;

/** Label lines are "F~ S~: New" with NUL for each small-capital letter. Returns { key, value } or null. */
function labelOf(line) {
  const m = /^([A-Z]\u0000*(?: [A-Z]\u0000*)*)\s*:\s?(.*)$/.exec(line);
  if (!m || !m[1].includes(NUL)) return null;
  const shape = m[1].split(' ').map((t) => `${t[0]}${t.length - 1}`).join(' ');
  const key = {
    'F5 S5': 'status', // Filing Status
    'S9 O1': 'subholding', // Subholding Of
    D10: 'description', // Description
    L7: 'location', // Location
    C7: 'comments', // Comments
  }[shape];
  return { key: key ?? `other:${shape}`, value: m[2].trim() };
}

/** A section heading in small capitals: capitals, spaces and NULs only, no colon. */
const isHeading = (line) => line.includes(NUL) && /^[A-Z\u0000 ]+$/.test(line);

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const ownerCode = (code) => ({ SP: 'SP', DC: 'DC', JT: 'JT' }[String(code ?? '').toUpperCase()] ?? null);

/**
 * @param pages  text of each PDF page, as returned by extractPdfPages()
 * @returns {{ status: 'ok'|'partial'|'empty', transactions: object[], expected: number, filingId: string|null, signedDate: string|null, warnings: string[] }}
 */
export function parsePtrPages(pages) {
  const warnings = [];
  const labels = []; // label lines, referenced from the stream by index
  const vehicles = new Map(); // investment vehicle (lower case) -> owner code
  const stream = [];
  let mode = 'before'; // before -> table -> after
  let inHeader = false;
  let filingId = null;
  let signedDate = null;

  for (const page of pages) {
    for (const raw of String(page ?? '').split(/\r?\n/)) {
      const line = raw.replace(/[ \t ]+/g, ' ').trim();
      if (!line) continue;
      const id = FILING_ID.exec(line);
      if (id) { filingId ??= id[1]; continue; }
      if (FURNITURE.some((re) => re.test(line))) continue;

      if (line === TABLE_START) { mode = 'table'; inHeader = true; continue; }
      if (inHeader) {
        if (HEADER_LINES.has(line)) continue;
        inHeader = false;
      }
      if (mode === 'table' && TABLE_END.test(line)) { mode = 'after'; continue; }

      if (mode === 'table') {
        if (isHeading(line)) continue;
        const label = labelOf(line);
        if (label) { labels.push(label); stream.push(`${MARK}${labels.length - 1}${MARK}`); continue; }
        stream.push(line);
      } else if (mode === 'after') {
        const signed = SIGNED.exec(line);
        if (signed) { signedDate = signed[1]; continue; }
        const v = /^(.+?)\s*\(Owner:\s*([A-Za-z]+)\)\s*$/.exec(line);
        if (v) vehicles.set(clean(v[1]).toLowerCase(), ownerCode(v[2]));
      }
    }
  }

  const text = stream.join(' ');
  const markers = (text.replace(SENTINEL, ' ').match(/\[[A-Za-z]{2}\]/g) ?? []).length;
  const statusLabels = labels.filter((l) => l.key === 'status').length;

  const transactions = [];
  let last = null;
  // Labels that follow a transaction belong to it. Anything after the first piece of ordinary text
  // belongs to a row that could not be read, and is dropped.
  const attach = (chunk) => {
    const lead = LEAD.exec(chunk)?.[0] ?? '';
    for (const m of lead.matchAll(SENTINEL)) {
      const l = labels[Number(m[1])];
      if (!last) { warnings.push('A label appeared before the first transaction and was ignored.'); continue; }
      last.labels[l.key] = last.labels[l.key] ? `${last.labels[l.key]} ${l.value}` : l.value;
    }
    return chunk.slice(lead.length).replace(SENTINEL, ' ');
  };

  let end = 0;
  ENTRY.lastIndex = 0;
  for (let m = ENTRY.exec(text); m; m = ENTRY.exec(text)) {
    end = ENTRY.lastIndex;
    let head = clean(attach(m[1])); // labels of the previous transaction come first, then this asset's name
    if (/\[[A-Za-z]{2}\]/.test(head)) {
      // The text of a row that could not be read sits in front of this one. Keep only what follows it.
      const tails = [...head.matchAll(TAIL_OF_ROW)];
      const cut = tails.length ? tails[tails.length - 1].index + tails[tails.length - 1][0].length : head.lastIndexOf(']') + 1;
      head = clean(head.slice(cut));
    }
    if (head.length > 400) warnings.push('One asset description is unusually long, so a neighbouring transaction may not have been readable.');
    let owner = null;
    const lead = /^(SP|DC|JT)\s+(\S.*)$/.exec(head);
    if (lead) { owner = lead[1]; head = lead[2]; }
    const tick = /\s*\(([A-Z][A-Z0-9.\-]{0,5})\)$/.exec(head);
    const ticker = tick ? tick[1] : null;
    const asset = clean(tick ? head.slice(0, tick.index) : head);
    const code = m[2].toUpperCase();
    last = {
      seq: transactions.length,
      asset: asset || null,
      ticker,
      assetCode: code,
      assetType: ASSET_TYPES[code] ?? code,
      owner,
      typeText: TX_TEXT[m[3]] ?? m[3],
      txDate: m[4],
      notifiedDate: m[5],
      amount: clean(m[6]),
      labels: {},
    };
    transactions.push(last);
  }
  const rest = clean(attach(text.slice(end)));
  if (rest) warnings.push(`Some text after the last transaction could not be read: "${rest.slice(0, 120)}".`);

  for (const t of transactions) {
    const sub = t.labels.subholding ?? null;
    t.subholding = sub;
    if (!t.owner && sub) {
      const top = clean(sub.split(/\s*[>⇒→»]\s*/)[0]).toLowerCase();
      t.owner = vehicles.get(top) ?? null;
    }
    const extra = [t.labels.description, t.labels.comments].filter(Boolean).join('; ');
    t.comment = extra || null;
    t.filingStatus = t.labels.status ?? null;
    delete t.labels;
  }

  if (!transactions.length && !markers) warnings.push('No transactions were found in this report.');
  if (transactions.length !== markers) warnings.push(`Found ${transactions.length} transactions but ${markers} asset type markers.`);
  if (statusLabels && statusLabels !== transactions.length) warnings.push(`Found ${transactions.length} transactions but ${statusLabels} filing status labels.`);

  const status = !transactions.length ? 'empty' : warnings.length ? 'partial' : 'ok';
  return { status, transactions, expected: markers, filingId, signedDate, warnings };
}

/** Text of each page of a PDF. The PDF library loads on first use, so the rest of the job does not pay for it. */
export async function extractPdfPages(bytes) {
  const { getDocumentProxy, extractText } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(bytes)); // pdf.js takes ownership of the buffer it is given
  try {
    const { text } = await extractText(pdf, { mergePages: false });
    return Array.isArray(text) ? text : [String(text ?? '')];
  } finally {
    await pdf.destroy?.();
  }
}

/** Raw rows for normalizeTrade(), one per transaction. */
export function ptrRows(filing, parsed) {
  return parsed.transactions.map((t) => ({
    chamber: 'House',
    member: filing.member,
    state: filing.state,
    district: filing.district,
    symbol: t.ticker,
    asset: t.asset,
    assetType: t.assetType,
    typeText: t.typeText,
    txDate: t.txDate,
    disclosedDate: filing.filedDate,
    amount: t.amount,
    owner: t.owner,
    link: filing.url,
    comment: t.comment,
    seq: t.seq,
  }));
}
