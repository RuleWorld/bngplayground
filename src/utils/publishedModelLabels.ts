/**
 * Utilities for normalizing Published Model display names ("Author Year"),
 * repairing UTF-8 mojibake from upstream manifests, and keeping submodel
 * descriptions informative.
 */

export interface PublishedLabelInput {
  id: string;
  name: string;
  path?: string;
  description?: string;
}

/**
 * Repair common double/triple-encoded UTF-8 mojibake sequences (e.g. "FcÃƒÅ½Ã‚ÂµRI" -> "FcεRI").
 */
export function repairMojibake(text: string): string {
  if (!text) return text;
  let result = text;
  // Common multi-encoded Greek letters & punctuation seen in RuleHub manifests
  const replacements: [RegExp, string][] = [
    [/ÃƒÅ½Ã‚Âµ/g, 'ε'],
    [/ÃƒÅ½Ã‚Â±/g, 'α'],
    [/ÃƒÅ½Ã‚Â²/g, 'β'],
    [/ÃƒÅ½Ã‚Â³/g, 'γ'],
    [/ÃƒÅ½Ã‚Â´/g, 'δ'],
    [/ÃŽÂµ/g, 'ε'],
    [/ÃŽÂ±/g, 'α'],
    [/ÃŽÂ²/g, 'β'],
    [/ÃŽÂ³/g, 'γ'],
    [/ÃŽÂ´/g, 'δ'],
    [/Îµ/g, 'ε'],
    [/Î±/g, 'α'],
    [/Î²/g, 'β'],
    [/Î³/g, 'γ'],
    [/Î´/g, 'δ'],
    [/â€“/g, '–'],
    [/â€”/g, '—'],
    [/â€™/g, '’'],
    [/â€œ/g, '“'],
    [/â€\u009d/g, '”'],
  ];
  for (const [pattern, replacement] of replacements) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

/**
 * Authoritative "Author Year" citations for Published/ models whose folder name
 * in RuleHub does not encode AuthorYear directly (verified from BNGL headers).
 */
const EXPLICIT_PUBLISHED_AUTHOR_YEAR: Record<string, string> = {
  // Classic RuleWorld / BioNetGen / NFsim published models
  Blinov_egfr: 'Blinov 2006',
  Blinov_ran: 'Blinov 2006',
  Rule_based_Ran_transport: 'Blinov 2006',
  Rule_based_Ran_transport_draft: 'Blinov 2006',
  Rule_based_egfr_compart: 'Blinov 2006',
  tlbr: 'Colvin 2009',
  notch: 'Grabner 2006',
  fceri_fyn: 'Faeder 2003',
  wnt: 'Lee 2003',
  'mapk-dimers': 'Kocieniewski 2012',
  'mapk-monomers': 'Kocieniewski 2012',
  Model_ZAP: 'Nag 2009',
  BaruaBCR_2012: 'Barua 2012',
  BaruaFceRI_2012: 'Barua 2012',
  ChylekFceRI_2014: 'Chylek 2014',
  ChylekTCR_2014: 'Chylek 2014',
  vilar_2002b: 'Vilar 2002',
  vilar_2002c: 'Vilar 2002',
  // Published/VaxAndVariants (Mallela et al., 2023)
  Dallas: 'Mallela 2023',
  Houston: 'Mallela 2023',
  NYC: 'Mallela 2023',
  Phoenix: 'Mallela 2023',
  // Published/PyBioNetGen curated models
  egfr: 'Blinov 2006',
  egfr_ground: 'Blinov 2006',
  egfr_ode: 'Blinov 2006',
  egfr_nf: 'Kozer 2014',
  example2_starting_point: 'Kozer 2014',
  tcr: 'Chylek 2014',
  degranulation_model: 'Harmon 2017',
  model: 'Harmon 2017',
  model_tofit: 'Harmon 2017',
  fceri_gamma2: 'Faeder 2003',
  fceri_gamma2_ground_truth: 'Faeder 2003',
  IGF1R_Model_receptor_activation_bnf: 'Mitra 2019',
  RAFi: 'Mitra 2019',
  RAFi_ground: 'Mitra 2019',
  parabola: 'Mitra 2019',
  parabola_ground: 'Mitra 2019',
  polynomial: 'Mitra 2019',
  polynomial_ground: 'Mitra 2019',
  receptor: 'Mitra 2019',
  receptor_nf: 'Mitra 2019',
  pt303: 'Perelson 1996',
  pt403: 'Perelson 1996',
  pt409: 'Perelson 1996',
};

const STRICT_AUTHOR_YEAR_RE = /^([A-Z][A-Za-z]+(?:-[A-Z][A-Za-z]+)?)\s+((?:19|20)\d{2})$/;
const LEADING_AUTHOR_YEAR_RE = /^([A-Z][A-Za-z]+(?:-[A-Z][A-Za-z]+)?)\s+((?:19|20)\d{2})[a-z]?(?:\b|[:\-(\s])/;
const FOLDER_AUTHOR_YEAR_RE = /^([A-Z][a-z]+(?:-[A-Z][a-z]+)?)(?:[A-Z][A-Za-z]*)?((?:19|20)\d{2})/;

/**
 * Returns true if the entry's RuleHub path belongs to Published/ (not Tutorials/).
 */
export function isPublishedModelPath(path?: string): boolean {
  if (!path) return true;
  return /^Published\//i.test(path);
}

/**
 * Format a published model's display label strictly as "Author Year".
 */
export function formatPublishedModelLabel(entry: PublishedLabelInput): string {
  const explicit = EXPLICIT_PUBLISHED_AUTHOR_YEAR[entry.id];
  if (explicit) return explicit;

  const cleanedName = repairMojibake(entry.name || '').trim();

  // Already strictly "Author Year"
  const strict = cleanedName.match(STRICT_AUTHOR_YEAR_RE);
  if (strict) return `${strict[1]} ${strict[2]}`;

  // Starts with "Author Year..." (e.g. "Ordyan 2020: CaMKII holo", "Mallela 2021 - COVID-19...", "Vilar 2002b")
  const leading = cleanedName.match(LEADING_AUTHOR_YEAR_RE);
  if (leading) return `${leading[1]} ${leading[2]}`;

  // Extract from RuleHub path: Published/<Author><Year>...
  if (entry.path) {
    const segments = entry.path.split('/');
    const publishedIdx = segments.findIndex((s) => s.toLowerCase() === 'published');
    const folder = publishedIdx >= 0 ? segments[publishedIdx + 1] : segments[0];
    if (folder) {
      const folderMatch = folder.match(FOLDER_AUTHOR_YEAR_RE);
      if (folderMatch) {
        return `${folderMatch[1]} ${folderMatch[2]}`;
      }
      // Handle lowercase folder like "vilar2002b"
      const lowerFolderMatch = folder.match(/^([a-z]+)((?:19|20)\d{2})/i);
      if (lowerFolderMatch) {
        const author = lowerFolderMatch[1].charAt(0).toUpperCase() + lowerFolderMatch[1].slice(1).toLowerCase();
        return `${author} ${lowerFolderMatch[2]}`;
      }
    }
  }

  // Fallback: extract Author_Year or AuthorYear from id (e.g. "An_2009", "Hlavacek2018Egg_egg")
  const idMatch = entry.id.match(/^([A-Z][a-z]+(?:-[A-Z][a-z]+)?)(?:[A-Z][A-Za-z]*)?_?((?:19|20)\d{2})/);
  if (idMatch) return `${idMatch[1]} ${idMatch[2]}`;

  return cleanedName;
}

const USELESS_DESC_RE = /^(?:filename\s*:|bngl model\s*:|bionetgen model\s*:|end of permute change log|added molecule type definition|author:\s*william|reporting period|- this model is intended)/i;

/**
 * Produce a clean, human-readable description for a published model, preserving
 * submodel context when the raw manifest description is a filename or comment fragment.
 */
export function formatPublishedModelDescription(entry: PublishedLabelInput, authorYearLabel?: string): string {
  const rawDesc = repairMojibake(entry.description || '').trim();
  const rawName = repairMojibake(entry.name || '').trim();

  // If the original name carried a useful subtitle (e.g. "Chylek 2014 (FceRI)", "Ordyan 2020: CaMKII holo",
  // "Mallela 2021 - COVID-19 City Models") and the description is generic/useless, surface it.
  if (rawDesc && !USELESS_DESC_RE.test(rawDesc)) {
    return rawDesc;
  }

  // Derive a clean submodel descriptor from id / path
  if (entry.path) {
    const parts = entry.path.split('/');
    const fileStem = (parts[parts.length - 1] || '').replace(/\.bngl$/i, '');
    const parentDir = parts.length >= 2 ? parts[parts.length - 2] : '';
    const context = parentDir && parentDir !== authorYearLabel?.replace(/\s+/g, '')
      ? `${parentDir} (${fileStem})`
      : fileStem;
    if (context) {
      const pretty = context
        .replace(/^\d+[-_]/, '')
        .replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (pretty && pretty.toLowerCase() !== (authorYearLabel || '').toLowerCase()) {
        return pretty.charAt(0).toUpperCase() + pretty.slice(1);
      }
    }
  }

  if (rawName && rawName !== authorYearLabel) {
    return rawName.replace(/\.bngl$/i, '').replace(/[_-]+/g, ' ');
  }

  return rawDesc || 'Published BioNetGen model';
}
