// Plain-language definitions. Used for the hover/focus tooltips on jargon and
// for the glossary on the "About the data" page.

export const GLOSSARY = {
  '13f': {
    term: 'Form 13F',
    text: 'A quarterly report to the SEC by investment managers with at least $100 million in certain US-listed securities. It lists what they held on the last day of the quarter and is due within 45 days after it.',
  },
  '13f-nt': {
    term: '13F notice (13F-NT)',
    text: "A short filing saying that this manager's holdings are reported inside another manager's 13F, usually a parent company.",
  },
  form4: {
    term: 'Form 4',
    text: "A report by a company insider (an officer, director or holder of more than 10%) of a change in their own holdings of the company's shares. It is due within two business days of the trade.",
  },
  ptr: {
    term: 'Periodic transaction report',
    text: 'The disclosure members of Congress file under the STOCK Act for trades above $1,000 by themselves, a spouse or a dependent child. It is due within 30 days of learning of the trade and no later than 45 days after it. Amounts are given as ranges.',
  },
  consensus: {
    term: 'Consensus holding',
    text: 'A stock held by two or more of the investors tracked here in the same quarter. It describes overlap between their filings and nothing more.',
  },
  cluster: {
    term: 'Cluster buying',
    text: 'Several different insiders of one company buying its shares on the open market within a short window. Here: three or more insiders within 14 days.',
  },
  openmarket: {
    term: 'Open-market trade',
    text: 'A purchase (code P) or sale (code S) at market prices. Grants, option exercises, shares withheld for tax and gifts are left out of this site.',
  },
  plan: {
    term: 'Rule 10b5-1 plan',
    text: "A trading plan set up in advance. A sale under such a plan was scheduled earlier and does not reflect a decision made on the day of the trade.",
  },
  reported: {
    term: 'Reported value',
    text: 'The market value at quarter-end of the positions listed in the 13F. It leaves out cash, short positions, most non-US holdings and anything granted confidential treatment, so it is not the size of the fund.',
  },
  estflow: {
    term: 'Estimated amount',
    text: 'Change in share count between the two quarter-ends multiplied by the quarter-end price implied by the filing. The trades themselves happened at unknown dates and prices during the quarter.',
  },
  weight: {
    term: 'Share of portfolio',
    text: "The position's value divided by the total value of everything in the same 13F.",
  },
  concentration: {
    term: 'Concentration',
    text: 'How much of the reported value sits in the largest positions.',
  },
  cusip: {
    term: 'CUSIP',
    text: 'The nine-character code that identifies a security in a 13F. Filings carry CUSIPs, not tickers, so tickers are looked up separately.',
  },
  options: {
    term: 'Put and call options',
    text: 'A 13F lists options by the number and value of the underlying shares, not by what the options cost. Short positions are not reported at all.',
  },
  sector: {
    term: 'Sector',
    text: "The industry group a company belongs to. The free sources this site reads do not give it, so live pages leave it out; the sample data includes it only to show where it would appear.",
  },
  pctshares: {
    term: 'Share of shares outstanding',
    text: "Shares held by the tracked investors divided by the number of shares the company has outstanding. The free sources this site reads do not give that number, so live pages leave it out; the sample data includes it only to show where it would appear.",
  },
  split: {
    term: 'Stock split',
    text: 'A split changes the number of shares without any trading. When the filings show one, earlier share counts are restated so the change reflects trading only.',
  },
  lag: {
    term: 'Reporting lag',
    text: 'The time between an event (a quarter-end or a trade) and the day it became public in a filing.',
  },
  confidential: {
    term: 'Confidential treatment',
    text: 'The SEC can let a manager leave positions out of the public 13F for a time. Those positions appear later in an amendment.',
  },
  amendment: {
    term: 'Amendment',
    text: 'A later filing that corrects or adds to an earlier one. A 13F amendment either restates the whole table or adds holdings to it.',
  },
};

export const term = (key) => GLOSSARY[key];
