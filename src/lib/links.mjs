// Addresses of the pages a person can open to check a figure. The refresh jobs
// read their data from the sources in src/*/providers; they never request the
// official filing pages listed under `official`, which are here only so a reader
// can compare what this site shows with the original (the footer asks for that).

export const pad10 = (cik) => String(Number(cik)).padStart(10, '0');
export const accessionNoDashes = (acc) => String(acc).replace(/-/g, '');

/** '000119312526463399' -> '0001193125-26-463399'. Anything else is returned unchanged. */
export function accessionDashes(acc) {
  const d = accessionNoDashes(acc);
  return /^\d{18}$/.test(d) ? `${d.slice(0, 10)}-${d.slice(10, 12)}-${d.slice(12)}` : String(acc);
}

export const links = {
  thirteenF: {
    manager: (cik) => `https://13f.info/manager/${pad10(cik)}`,
    filing: (acc) => `https://13f.info/13f/${accessionNoDashes(acc)}`,
  },
  insiders: {
    feed: 'https://www.dataroma.com/m/ins/ins.php',
  },
  official: {
    filingIndex: (cik, acc) => `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accessionNoDashes(acc)}/${accessionDashes(acc)}-index.html`,
    browse13F: (cik) => `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${pad10(cik)}&type=13F&dateb=&owner=include&count=40`,
  },
};
