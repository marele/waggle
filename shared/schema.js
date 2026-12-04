// The dataset shape. Analytics Engine rows can't be changed after they're written and age out after
// about 90 days, so the blob order below IS the schema. Never reorder; only append, and bump SCHEMA.
export const SCHEMA = "3"; // 2: + day. 3: + currency, cohort, age and receipt time.
export const DATASET = "waggle";

// blob index (1-based in SQL: blob1 … blob16)
export const COL = {
  site: 1,     // configured hostname, no www.
  path: 2,     // path only, IDs and tokens collapsed to *
  ref: 3,      // referrer hostname ("" = direct or same site)
  country: 4,  // two-letter code from the edge
  device: 5,   // desktop | mobile | tablet
  browser: 6,  // Chrome | Safari | Firefox | Edge | Opera | Samsung | Other
  visit: 7,    // "1" = arrived from somewhere else (or direct), "0" = moved within the site
  person: 8,   // daily people hash ("" if the salt store hiccuped)
  nav: 9,      // navigate | reload | back_forward | prerender | spa
  utm: 10,     // utm_source
  test: 11,    // "1" = test visit sent from the signed-in console, never counted
  event: 12,   // "" = page view; named events otherwise
  schema: 13,  // SCHEMA at write time
  day: 14,     // the owner's calendar day the view was collected on (YYYY-MM-DD; schema 2+). People are
               // counted per this day, so a later timezone change never re-buckets them into double counts
  currency: 15, // amount in double2; empty when no amount was supplied
  cohort: 16,   // start day for a dated event; no browsing or people fields on that row
};

export function row(f) {
  const blobs = new Array(16).fill("");
  for (const [k, i] of Object.entries(COL)) if (f[k] != null) blobs[i - 1] = String(f[k]).slice(0, 256);
  blobs[COL.schema - 1] = SCHEMA;
  return { blobs, doubles: [1, Number(f.value) || 0, Number(f.age) || 0, Number(f.received) || 0], indexes: [String(f.site || "").slice(0, 96)] };
}

export const blob = (name) => `blob${COL[name]}`;
