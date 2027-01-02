import { describe, it, expect } from 'vitest';
import { jpegToPdf, repRange, trainingZone } from './oneRepMaxPdf';

describe('1RM PDF', () => {
  it('builds a PDF whose index points at each object', async () => {
    const blob = jpegToPdf(new Uint8Array([255, 216, 200, 255, 217]), 10, 10);
    const bytes = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(new Uint8Array(reader.result));
      reader.readAsArrayBuffer(blob);
    });
    const text = Array.from(bytes, (b) => String.fromCharCode(b)).join('');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    const xref = Number(text.match(/startxref\n(\d+)/)[1]);
    expect(text.slice(xref, xref + 4)).toBe('xref');
    [...text.slice(xref).matchAll(/(\d{10}) 00000 n/g)].forEach((m, i) => {
      expect(text.slice(Number(m[1])).startsWith(`${i + 1} 0 obj`)).toBe(true);
    });
  });

  it('keeps the rep ranges and zones', () => {
    expect([100, 90, 75, 60].map(repRange)).toEqual(['1', '3–5', '10–12', '18–22']);
    expect(trainingZone(90).name).toBe('Strength');
    expect(trainingZone(60).name).toBe('Endurance');
  });
});
