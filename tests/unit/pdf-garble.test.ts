import { describe, expect, it } from 'vitest';
import { assessTextLayerUsability } from '../../src/extraction/pdfDigital';
import type { TextFragment } from '../../src/types/statement';

function frag(text: string): TextFragment {
  return {
    text,
    page: 1,
    x: 10,
    y: 10,
    w: text.length * 5,
    h: 10,
    bbox: { x0: 0.02, y0: 0.02, x1: 0.1, y1: 0.04 },
  };
}

describe('PDF digital-vs-OCR garble detector', () => {
  it('accepts a clean digital bank statement text layer', () => {
    const items = [
      frag('HDFC BANK Statement Period: 01/04/2026 to 30/04/2026'),
      frag('01/04/2026 UPI/VENDOR/400000123456 1,250.00 23,750.00'),
    ];
    expect(assessTextLayerUsability(items).usable).toBe(true);
  });

  it('flags empty text layer (image-only scan) for OCR', () => {
    const res = assessTextLayerUsability([]);
    expect(res.usable).toBe(false);
    expect(res.reasons).toContain('empty_text_layer');
  });

  it('flags replacement/PUA characters (broken ToUnicode CMap) for OCR', () => {
    const res = assessTextLayerUsability([frag('\uFFFD\uFFFD\uE001\uE002\uFFFD\uE003 abc 1234567890')]);
    expect(res.usable).toBe(false);
    expect(res.reasons).toContain('unicode_replacement_or_pua');
  });

  it('flags extreme single-character fragmentation', () => {
    const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((c) => frag(c));
    const res = assessTextLayerUsability(chars);
    expect(res.usable).toBe(false);
    expect(res.reasons).toContain('excessive_char_fragmentation');
  });
});
