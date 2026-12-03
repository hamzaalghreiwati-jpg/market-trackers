import managersFile from '../../config/managers.json' with { type: 'json' };
import settingsFile from '../../config/settings.json' with { type: 'json' };

export const settings = settingsFile;

/** Managers to track, with CIKs normalised to plain digit strings. Throws on a malformed entry. */
export function activeManagers(file = managersFile) {
  const seen = new Set();
  const out = [];
  for (const m of file.managers ?? []) {
    if (m.enabled === false) continue;
    const n = Number(m.cik);
    if (!Number.isInteger(n) || n <= 0) throw new Error(`config/managers.json: "${m.label ?? '?'}" has an invalid CIK (${m.cik}). A CIK is a whole number such as 1067983.`);
    const cik = String(n);
    if (seen.has(cik)) throw new Error(`config/managers.json: CIK ${cik} is listed twice.`);
    seen.add(cik);
    out.push({ cik, label: String(m.label ?? `CIK ${cik}`), note: m.note ?? null });
  }
  return out;
}

export function allConfiguredManagers(file = managersFile) {
  return (file.managers ?? []).map((m) => ({ cik: String(Number(m.cik)), label: m.label, enabled: m.enabled !== false, note: m.note ?? null }));
}
