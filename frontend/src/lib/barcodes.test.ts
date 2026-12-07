import {
  encodeCode128B,
  encodeQrMatrix,
  isValidCode128BValue,
  QR_MAX_BYTES,
  qrMatrixToPath,
  renderCode128Svg,
  renderQrSvg,
} from './barcodes';

describe('Code-128B encoder', () => {
  it('computes exact module width and bar geometry with quiet zones', () => {
    const sku = 'HV-204-BRG';
    const spec = encodeCode128B(sku);

    // 10 left QZ + 11 Start B + 11*N chars + 11 checksum + 13 Stop + 10 right QZ
    expect(spec.totalModules).toBe(11 * sku.length + 55);
    expect(spec.quietZone).toBe(10);
    expect(spec.bars.length).toBeGreaterThan(0);

    for (const bar of spec.bars) {
      expect(bar.x).toBeGreaterThanOrEqual(spec.quietZone);
      expect(bar.x + bar.w).toBeLessThanOrEqual(spec.totalModules - spec.quietZone);
      expect(bar.w).toBeGreaterThan(0);
    }

    const svg = renderCode128Svg(sku, 56);
    expect(svg).toContain('<svg');
    expect(svg).toContain(`viewBox="0 0 ${spec.totalModules} 56"`);
    expect(svg).toContain('<rect');
  });

  it('produces distinct patterns for different codes and rejects empty or non-ascii values', () => {
    const a = renderCode128Svg('SKU-001');
    const b = renderCode128Svg('SKU-002');
    expect(a).not.toBe(b);

    expect(isValidCode128BValue('SKU-001')).toBe(true);
    expect(isValidCode128BValue('   ')).toBe(false);
    expect(isValidCode128BValue('SKU-€1')).toBe(false);

    expect(() => encodeCode128B('   ')).toThrow(/empty/i);
    expect(() => encodeCode128B('SKU-€1')).toThrow(/ASCII/i);
  });
});

describe('QR encoder', () => {
  function assertFinderPattern(modules: boolean[][], top: number, left: number) {
    for (let r = 0; r < 7; r += 1) {
      for (let c = 0; c < 7; c += 1) {
        const expected =
          r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
        expect(modules[top + r][left + c]).toBe(expected);
      }
    }
  }

  it('encodes short SKU payload into Version 1 (21x21) with valid finder patterns and dark module', () => {
    const matrix = encodeQrMatrix('HV-204-BRG');
    expect(matrix.version).toBe(1);
    expect(matrix.size).toBe(21);
    expect(matrix.quietZone).toBe(4);

    assertFinderPattern(matrix.modules, 0, 0);
    assertFinderPattern(matrix.modules, 0, matrix.size - 7);
    assertFinderPattern(matrix.modules, matrix.size - 7, 0);
    expect(matrix.modules[4 * matrix.version + 9][8]).toBe(true);

    const path = qrMatrixToPath(matrix);
    expect(path.length).toBeGreaterThan(50);

    const svg = renderQrSvg('HV-204-BRG', 120);
    expect(svg).toContain('viewBox="0 0 29 29"');
    expect(svg).toContain('<path d="');
  });

  it('scales up cleanly to Version 4+ for longer label payloads', () => {
    const payload = 'SKU:HV-204-BRG|BC:5901234123457|BIN:A-04-02|NAME:Stainless Roller Bearing 6204';
    const matrix = encodeQrMatrix(payload);
    expect(matrix.version).toBeGreaterThanOrEqual(4);
    expect(matrix.size).toBe(17 + 4 * matrix.version);

    assertFinderPattern(matrix.modules, 0, 0);
    assertFinderPattern(matrix.modules, 0, matrix.size - 7);
    assertFinderPattern(matrix.modules, matrix.size - 7, 0);
    expect(matrix.modules[4 * matrix.version + 9][8]).toBe(true);
  });

  it('encodes max-length SKU + barcode + bin payloads into Version 10 with version info bits', () => {
    const maxSku = 'S'.repeat(64);
    const maxBc = 'B'.repeat(64);
    const maxBin = 'Z'.repeat(64);
    const payload = `SKU:${maxSku}|BC:${maxBc}|BIN:${maxBin}`; // 205 bytes
    const matrix = encodeQrMatrix(payload);

    expect(matrix.version).toBe(10);
    expect(matrix.size).toBe(57);
    assertFinderPattern(matrix.modules, 0, 0);
    assertFinderPattern(matrix.modules, 0, matrix.size - 7);
    assertFinderPattern(matrix.modules, matrix.size - 7, 0);

    // verify 18-bit bch(18,6) version info bits (0x0A4D3) in both top-right and bottom-left blocks
    const expectedV10Bits = 0x0a4d3;
    for (let i = 0; i < 18; i += 1) {
      const bit = ((expectedV10Bits >>> i) & 1) === 1;
      const r = Math.floor(i / 3);
      const c = i % 3;
      expect(matrix.modules[r][matrix.size - 11 + c]).toBe(bit);
      expect(matrix.modules[matrix.size - 11 + c][r]).toBe(bit);
    }
  });

  it('throws instead of silently truncating payloads larger than Version 12 capacity', () => {
    const oversized = 'A'.repeat(QR_MAX_BYTES + 10);
    expect(() => encodeQrMatrix(oversized)).toThrow(/exceeds maximum capacity/i);
  });
});
