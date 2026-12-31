// =============================================================================
// NAME LOOK-ALIKES — is a "new" GC / fabricator / type really an existing one?
// COPY of ammex-owner-platform/lib/rules/nameMatch.js — the OS's "+ New"
// buttons and Rex use the same check. Keep the two files identical.
// Ignores capitals, spaces, punctuation, word order, company suffixes (Inc,
// LLC, Construction, Contracting…) and a typo or two.
// =============================================================================

const STOP = new Set(["inc", "llc", "co", "cos", "company", "companies", "corp", "bldg", "constr", "corporation", "construction", "constructors", "contracting",
  "contractor", "contractors", "builders", "building", "group", "general", "gc", "the", "and", "of", "ltd", "lp", "llp",
  "services", "industries", "enterprises", "usa", "az", "arizona"]);
const words = (s) => String(s || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
const core = (s) => { const w = words(s).filter((t) => !STOP.has(t)); return w.length ? w : words(s); };
const compact = (s) => [...core(s)].sort().join("");   // same words in any order
const joined = (s) => core(s).join("");                 // "Mc Carthy" = "McCarthy"

function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

// Existing names that look like `name`.
export function lookAlikes(name, existing) {
  const A = core(name), a = compact(name);
  return (existing || []).filter((e) => {
    const B = core(e), b = compact(e);
    if (!a || !b) return false;
    if (a === b) return true;                                                   // same words, any order / suffix / case
    if (A.every((t) => B.includes(t)) || B.every((t) => A.includes(t))) return true;   // one is the other plus extra words
    const near = (t, list) => list.some((u) => u === t || (Math.min(t.length, u.length) >= 5 && editDistance(t, u) <= 1));
    if (A.every((t) => near(t, B)) || B.every((t) => near(t, A))) return true;          // …with a typo ("Kiewitt Infrastructure" ~ "Kiewit")
    if (joined(name) === joined(e)) return true;
    return Math.min(a.length, b.length) >= 6 && editDistance(a, b) <= 2;        // a typo or two
  });
}


// For a "+ New" box: the existing name it IS (any case), or the ones it looks like.
export function checkNewName(name, existing) {
  const n = String(name || "").replace(/\s+/g, " ").trim();
  const exact = (existing || []).find((e) => e.toLowerCase() === n.toLowerCase()) || null;
  return { name: n, exact, like: exact ? [] : lookAlikes(n, existing) };
}
