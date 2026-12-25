/**
 * Normalizes text extracted or selected from academic PDFs by removing hard line breaks,
 * rejoining end-of-line hyphenated words, and avoiding spurious spaces between CJK chars.
 */
export function normalizePdfText(raw: string): string {
  if (!raw) return '';
  let text = raw
    // Remove soft hyphens & zero-width spaces often embedded in PDFs
    .replace(/[\u00AD\u200B\u200C\u200D\uFEFF]/g, '')
    // Rejoin English/Latin words split by hyphen across line breaks: "imple-\nmentation" -> "implementation"
    .replace(/([A-Za-z])-\s*[\r\n]+\s*([A-Za-z])/g, '$1$2')
    // Join CJK characters across line breaks without inserting a space
    .replace(
      /([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])\s*[\r\n]+\s*([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])/g,
      '$1$2',
    )
    // Replace remaining line breaks with a single space
    .replace(/\s*[\r\n]+\s*/g, ' ')
    // Collapse repeated whitespace
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  // Remove space between CJK punctuation/chars that PDF spans occasionally insert around line joins
  text = text.replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2');
  return text;
}
