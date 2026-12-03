// Sector grouping derived from SEC Standard Industrial Classification (SIC) codes.
//
// SIC is the only industry code EDGAR publishes for every company. It is older
// and coarser than commercial schemes, so the groups below are an approximation:
// for example Alphabet and Meta are SIC 7370 (computer services) and land in
// "Technology" here. The site labels the column "Sector (SIC-based)".

export const SECTORS = [
  'Technology', 'Communication', 'Health care', 'Financials', 'Real estate',
  'Consumer discretionary', 'Consumer staples', 'Industrials', 'Energy', 'Materials', 'Utilities', 'Other',
];

// First matching rule wins. [from, to, sector] with inclusive bounds.
const RULES = [
  // Energy
  [1200, 1299, 'Energy'], [1300, 1389, 'Energy'], [2900, 2999, 'Energy'], [4600, 4619, 'Energy'],
  [4922, 4922, 'Energy'], [5171, 5172, 'Energy'], [6792, 6792, 'Energy'],
  // Utilities
  [4900, 4949, 'Utilities'], [4960, 4991, 'Utilities'],
  // Real estate
  [6500, 6599, 'Real estate'], [6798, 6798, 'Real estate'],
  // Health care (before Financials so health insurers land here)
  [2833, 2836, 'Health care'], [3826, 3826, 'Health care'], [3841, 3851, 'Health care'],
  [5047, 5047, 'Health care'], [5122, 5122, 'Health care'], [6324, 6324, 'Health care'],
  [8000, 8099, 'Health care'], [8731, 8734, 'Health care'],
  // Financials
  [6000, 6499, 'Financials'], [6700, 6799, 'Financials'],
  // Technology
  [3570, 3579, 'Technology'], [3661, 3679, 'Technology'], [3690, 3699, 'Technology'],
  [3812, 3812, 'Industrials'], [3820, 3829, 'Technology'], [5045, 5045, 'Technology'],
  [5065, 5065, 'Technology'], [7370, 7379, 'Technology'],
  // Communication
  [4800, 4899, 'Communication'], [2710, 2741, 'Communication'], [7310, 7319, 'Communication'],
  [7810, 7841, 'Communication'],
  // Consumer staples
  [100, 999, 'Consumer staples'], [2000, 2199, 'Consumer staples'], [2840, 2844, 'Consumer staples'],
  [5140, 5149, 'Consumer staples'], [5180, 5182, 'Consumer staples'], [5331, 5331, 'Consumer staples'],
  [5399, 5399, 'Consumer staples'], [5400, 5499, 'Consumer staples'], [5912, 5912, 'Consumer staples'],
  // Consumer discretionary
  [2300, 2399, 'Consumer discretionary'], [2510, 2599, 'Consumer discretionary'], [3021, 3021, 'Consumer discretionary'],
  [3140, 3149, 'Consumer discretionary'],
  [3630, 3639, 'Consumer discretionary'], [3651, 3652, 'Consumer discretionary'], [3711, 3716, 'Consumer discretionary'],
  [3751, 3751, 'Consumer discretionary'], [3940, 3949, 'Consumer discretionary'], [4700, 4799, 'Consumer discretionary'],
  [5200, 5999, 'Consumer discretionary'], [7000, 7099, 'Consumer discretionary'], [7200, 7299, 'Consumer discretionary'],
  [7500, 7549, 'Consumer discretionary'], [7900, 7999, 'Consumer discretionary'], [8200, 8299, 'Consumer discretionary'],
  // Materials
  [1000, 1099, 'Materials'], [1400, 1499, 'Materials'], [2400, 2499, 'Materials'], [2600, 2699, 'Materials'],
  [2800, 2899, 'Materials'], [3200, 3399, 'Materials'],
  // Industrials (broad remainder of manufacturing, transport, construction and business services)
  [1500, 1799, 'Industrials'], [2200, 2299, 'Industrials'], [2500, 2509, 'Industrials'], [2750, 2799, 'Industrials'],
  [3000, 3139, 'Industrials'], [3150, 3199, 'Industrials'], [3400, 3569, 'Industrials'], [3580, 3629, 'Industrials'],
  [3640, 3650, 'Industrials'], [3653, 3660, 'Industrials'], [3680, 3689, 'Industrials'], [3700, 3799, 'Industrials'],
  [3800, 3811, 'Industrials'], [3813, 3819, 'Industrials'], [3830, 3840, 'Industrials'], [3852, 3939, 'Industrials'],
  [3950, 3999, 'Industrials'], [4000, 4599, 'Industrials'], [4620, 4699, 'Industrials'], [4950, 4959, 'Industrials'],
  [5000, 5199, 'Industrials'], [7300, 7399, 'Industrials'], [7600, 7699, 'Industrials'], [8100, 8199, 'Industrials'],
  [8300, 8999, 'Industrials'],
];

export function sicToSector(sic) {
  const n = Number(sic);
  if (!Number.isInteger(n) || n <= 0) return null;
  for (const [from, to, sector] of RULES) if (n >= from && n <= to) return sector;
  return 'Other';
}
