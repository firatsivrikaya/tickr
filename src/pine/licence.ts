const CC = /\b(?:CC|Creative\s+Commons)[\s-]+(BY(?:[\s-]+(?:NC|SA|ND|Non\s*Commercial|Share\s*Alike|No\s*Derivatives))*)(?:[\s-]+(\d\.\d))?/i;

const ccPart = (p: string) => {
  const u = p.toUpperCase().replace(/\s+/g, '');
  return u.startsWith('NON') ? 'NC' : u.startsWith('SHARE') ? 'SA' : u.startsWith('NO') ? 'ND' : u;
};

export function detectLicence(comments: string[]): string | null {
  const text = comments.join('\n');
  if (/Mozilla\s+Public\s+License|\bMPL[\s-]*2\.0\b/i.test(text)) {
    return 'MPL-2.0';
  }
  if (/\bApache(?:\s+License)?(?:,?\s+Version)?[\s-]*2\.0\b/i.test(text)) {
    return 'Apache-2.0';
  }
  if (/\bApache\s+License\b/i.test(text)) {
    return 'Apache-2.0';
  }
  if (/\bMIT\s+License\b|\bLicensed\s+under\s+(?:the\s+)?MIT\b|\bSPDX-License-Identifier:\s*MIT\b/i.test(text)) {
    return 'MIT';
  }
  const gpl = text.match(/\b(?:GNU\s+)?(Lesser\s+|Affero\s+)?General\s+Public\s+License(?:,?\s+(?:version|v)\s*(\d))?|\b(L|A)?GPL[\s-]*v?(\d)?/i);
  if (gpl && !/Mozilla/i.test(gpl[0])) {
    const prefix = (gpl[1] ?? gpl[3] ?? '').trim().toUpperCase();
    const flavour = prefix.startsWith('L') ? 'LGPL' : prefix.startsWith('A') ? 'AGPL' : 'GPL';
    const version = gpl[2] ?? gpl[4];
    return version ? `${flavour}-${version}.0` : flavour;
  }
  const cc = text.match(CC);
  if (cc) {
    const parts = cc[1].split(/[\s-]+/).filter(Boolean).map(ccPart);
    const id = ['CC', ...parts.filter((p, k) => parts.indexOf(p) === k)].join('-');
    return cc[2] ? `${id}-${cc[2]}` : id;
  }
  return null;
}
