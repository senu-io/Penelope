// iso/iec 15417 code-128b patterns (indices 0..106; 104 = start b, 106 = stop)
const CODE128_PATTERNS: readonly string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

const CODE128_START_B = 104;
const CODE128_STOP = 106;
const CODE128_QUIET_ZONE = 10;

export interface Code128Bar {
  x: number;
  w: number;
}

export interface Code128Spec {
  value: string;
  totalModules: number;
  quietZone: number;
  bars: Code128Bar[];
}

export function isValidCode128BValue(rawValue: string): boolean {
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) {
    return false;
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed.charCodeAt(i);
    if (ch < 32 || ch > 126) {
      return false;
    }
  }
  return true;
}

export function encodeCode128B(rawValue: string): Code128Spec {
  const normalized = rawValue.trim();
  if (normalized.length === 0) {
    throw new Error('Barcode value cannot be empty.');
  }

  const codes: number[] = [CODE128_START_B];
  let checksum = CODE128_START_B;

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized.charCodeAt(i);
    if (ch < 32 || ch > 126) {
      throw new Error('Code-128B supports printable ASCII characters only.');
    }
    const sym = ch - 32;
    codes.push(sym);
    checksum += sym * (i + 1);
  }

  codes.push(checksum % 103);
  codes.push(CODE128_STOP);

  const bars: Code128Bar[] = [];
  let cursor = CODE128_QUIET_ZONE;

  for (const sym of codes) {
    const pattern = CODE128_PATTERNS[sym];
    for (let j = 0; j < pattern.length; j += 1) {
      const width = Number(pattern[j]);
      if (j % 2 === 0) {
        bars.push({ x: cursor, w: width });
      }
      cursor += width;
    }
  }

  const totalModules = cursor + CODE128_QUIET_ZONE;
  return {
    value: normalized,
    totalModules,
    quietZone: CODE128_QUIET_ZONE,
    bars,
  };
}

export function renderCode128Svg(rawValue: string, height = 56): string {
  const spec = encodeCode128B(rawValue);
  const rects = spec.bars
    .map((bar) => `<rect x="${bar.x}" y="0" width="${bar.w}" height="${height}" fill="#000000"/>`)
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${spec.totalModules} ${height}" shape-rendering="crispEdges"><rect width="${spec.totalModules}" height="${height}" fill="#ffffff"/>${rects}</svg>`;
}

// iso/iec 18004 qr code encoder (versions 1..12, byte mode, ecc level m)
interface QrVersionInfo {
  version: number;
  size: number;
  maxBytes: number;
  g1Blocks: number;
  g1Data: number;
  g2Blocks: number;
  g2Data: number;
  ecPerBlock: number;
  alignmentCenters: readonly number[];
}

const QR_VERSIONS_M: readonly QrVersionInfo[] = [
  { version: 1, size: 21, maxBytes: 14, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0, ecPerBlock: 10, alignmentCenters: [] },
  { version: 2, size: 25, maxBytes: 26, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0, ecPerBlock: 16, alignmentCenters: [6, 18] },
  { version: 3, size: 29, maxBytes: 42, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0, ecPerBlock: 26, alignmentCenters: [6, 22] },
  { version: 4, size: 33, maxBytes: 62, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0, ecPerBlock: 18, alignmentCenters: [6, 26] },
  { version: 5, size: 37, maxBytes: 84, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0, ecPerBlock: 24, alignmentCenters: [6, 30] },
  { version: 6, size: 41, maxBytes: 106, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0, ecPerBlock: 16, alignmentCenters: [6, 34] },
  { version: 7, size: 45, maxBytes: 122, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0, ecPerBlock: 18, alignmentCenters: [6, 22, 38] },
  { version: 8, size: 49, maxBytes: 152, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39, ecPerBlock: 22, alignmentCenters: [6, 24, 42] },
  { version: 9, size: 53, maxBytes: 180, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37, ecPerBlock: 22, alignmentCenters: [6, 26, 46] },
  { version: 10, size: 57, maxBytes: 213, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44, ecPerBlock: 26, alignmentCenters: [6, 28, 50] },
  { version: 11, size: 61, maxBytes: 251, g1Blocks: 1, g1Data: 50, g2Blocks: 4, g2Data: 51, ecPerBlock: 30, alignmentCenters: [6, 30, 54] },
  { version: 12, size: 65, maxBytes: 287, g1Blocks: 6, g1Data: 36, g2Blocks: 2, g2Data: 37, ecPerBlock: 22, alignmentCenters: [6, 32, 58] },
];

export const QR_MAX_BYTES = QR_VERSIONS_M[QR_VERSIONS_M.length - 1].maxBytes;

const QR_QUIET_ZONE = 4;

// gf(256) exp/log tables with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) {
      x ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) {
    return 0;
  }
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function toUtf8Bytes(input: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(input);
  }
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    bytes.push(input.charCodeAt(i) & 0xff);
  }
  return new Uint8Array(bytes);
}

function buildCodewords(bytes: Uint8Array, ver: QrVersionInfo): Uint8Array {
  const totalBlocks = ver.g1Blocks + ver.g2Blocks;
  const totalData = ver.g1Blocks * ver.g1Data + ver.g2Blocks * ver.g2Data;
  const bits: number[] = [];

  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  // byte mode indicator (0100) + 8-bit length (v1..9) or 16-bit length (v10..12)
  pushBits(0b0100, 4);
  pushBits(bytes.length, ver.version >= 10 ? 16 : 8);
  for (let i = 0; i < bytes.length; i += 1) {
    pushBits(bytes[i], 8);
  }

  // terminator up to 4 zero bits
  const maxBits = totalData * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < termLen; i += 1) {
    bits.push(0);
  }
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const data = new Uint8Array(totalData);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j += 1) {
      b = (b << 1) | bits[i + j];
    }
    data[byteIdx++] = b;
  }

  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (byteIdx < totalData) {
    data[byteIdx++] = padBytes[padIdx % 2];
    padIdx += 1;
  }

  // split into group 1 + group 2 blocks, compute ec, and interleave
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let cursor = 0;
  for (let b = 0; b < ver.g1Blocks; b += 1) {
    const slice = data.subarray(cursor, cursor + ver.g1Data);
    cursor += ver.g1Data;
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeEc(slice, ver.ecPerBlock));
  }
  for (let b = 0; b < ver.g2Blocks; b += 1) {
    const slice = data.subarray(cursor, cursor + ver.g2Data);
    cursor += ver.g2Data;
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeEc(slice, ver.ecPerBlock));
  }

  const result = new Uint8Array(totalData + totalBlocks * ver.ecPerBlock);
  const maxBlockData = Math.max(ver.g1Data, ver.g2Blocks > 0 ? ver.g2Data : 0);
  let out = 0;
  for (let i = 0; i < maxBlockData; i += 1) {
    for (let b = 0; b < totalBlocks; b += 1) {
      if (i < dataBlocks[b].length) {
        result[out++] = dataBlocks[b][i];
      }
    }
  }
  for (let i = 0; i < ver.ecPerBlock; i += 1) {
    for (let b = 0; b < totalBlocks; b += 1) {
      result[out++] = ecBlocks[b][i];
    }
  }

  return result;
}

function versionInfoBits(version: number): number {
  // bch(18,6) with generator 0x1f25 for qr versions 7..40
  let rem = version << 12;
  for (let i = 5; i >= 0; i -= 1) {
    if ((rem >>> (i + 12)) & 1) {
      rem ^= 0x1f25 << i;
    }
  }
  return (version << 12) | rem;
}

function formatInfoBits(mask: number): number {
  // ecc level m = 00
  const data = mask & 0x7;
  let rem = data << 10;
  for (let i = 4; i >= 0; i -= 1) {
    if ((rem >>> (i + 10)) & 1) {
      rem ^= 0x537 << i;
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function maskPredicate(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function scorePenalty(modules: boolean[][]): number {
  const n = modules.length;
  let penalty = 0;

  // horizontal and vertical runs of >= 5
  for (let r = 0; r < n; r += 1) {
    let runLen = 1;
    for (let c = 1; c < n; c += 1) {
      if (modules[r][c] === modules[r][c - 1]) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runLen = 1;
      }
    }
  }
  for (let c = 0; c < n; c += 1) {
    let runLen = 1;
    for (let r = 1; r < n; r += 1) {
      if (modules[r][c] === modules[r - 1][c]) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runLen = 1;
      }
    }
  }

  // 2x2 same-color blocks
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  return penalty;
}

export interface QrMatrix {
  version: number;
  size: number;
  quietZone: number;
  modules: boolean[][];
}

export function encodeQrMatrix(rawValue: string): QrMatrix {
  const text = rawValue.trim().length > 0 ? rawValue.trim() : 'N/A';
  const bytes = toUtf8Bytes(text);
  if (bytes.length > QR_MAX_BYTES) {
    throw new Error(
      `QR payload exceeds maximum capacity of ${QR_MAX_BYTES} bytes (got ${bytes.length} bytes).`,
    );
  }

  const ver = QR_VERSIONS_M.find((entry) => bytes.length <= entry.maxBytes);
  if (!ver) {
    throw new Error(`No QR version available for ${bytes.length} bytes.`);
  }
  const n = ver.size;
  const codewords = buildCodewords(bytes, ver);

  const isFunction: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  const baseModules: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false));

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    isFunction[r][c] = true;
    baseModules[r][c] = dark;
  };

  // finder patterns + 1-module white separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= n || c < 0 || c >= n) continue;
        const inBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        const inPattern = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        setFunc(r, c, inPattern && (inBorder || inCenter));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // alignment patterns for versions 2..6
  for (const rCenter of ver.alignmentCenters) {
    for (const cCenter of ver.alignmentCenters) {
      if (isFunction[rCenter][cCenter]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(rCenter + dr, cCenter + dc, dist !== 1);
        }
      }
    }
  }

  // timing patterns
  for (let i = 8; i < n - 8; i += 1) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // reserve format info strips + fixed dark module
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = n - 8; i < n; i += 1) {
    setFunc(8, i, false);
    setFunc(i, 8, false);
  }
  setFunc(4 * ver.version + 9, 8, true);

  // 18-bit version info blocks for versions 7..12
  if (ver.version >= 7) {
    const vBits = versionInfoBits(ver.version);
    for (let i = 0; i < 18; i += 1) {
      const bit = ((vBits >>> i) & 1) === 1;
      const r = Math.floor(i / 3);
      const c = i % 3;
      setFunc(r, n - 11 + c, bit);
      setFunc(n - 11 + c, r, bit);
    }
  }

  // zig-zag data placement
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let col = n - 1; col >= 1; col -= 2) {
    if (col === 6) col = 5;
    for (let step = 0; step < n; step += 1) {
      const row = upward ? n - 1 - step : step;
      for (let dx = 0; dx < 2; dx += 1) {
        const c = col - dx;
        if (isFunction[row][c]) continue;
        let bit = false;
        if (bitIndex < totalBits) {
          const cw = codewords[bitIndex >>> 3];
          bit = ((cw >>> (7 - (bitIndex & 7))) & 1) === 1;
          bitIndex += 1;
        }
        baseModules[row][c] = bit;
      }
    }
    upward = !upward;
  }

  const writeFormat = (grid: boolean[][], mask: number) => {
    const bits = formatInfoBits(mask);
    // top-left vertical & bottom-left vertical
    for (let i = 0; i <= 5; i += 1) grid[i][8] = ((bits >>> i) & 1) === 1;
    grid[7][8] = ((bits >>> 6) & 1) === 1;
    grid[8][8] = ((bits >>> 7) & 1) === 1;
    grid[8][7] = ((bits >>> 8) & 1) === 1;
    for (let i = 9; i < 15; i += 1) grid[8][14 - i] = ((bits >>> i) & 1) === 1;

    // top-right horizontal & bottom-left vertical
    for (let i = 0; i < 8; i += 1) grid[8][n - 1 - i] = ((bits >>> i) & 1) === 1;
    for (let i = 8; i < 15; i += 1) grid[n - 15 + i][8] = ((bits >>> i) & 1) === 1;
    grid[4 * ver.version + 9][8] = true;
  };

  let bestModules = baseModules;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = baseModules.map((row, r) =>
      row.map((val, c) => (isFunction[r][c] ? val : maskPredicate(mask, r, c) ? !val : val)),
    );
    writeFormat(candidate, mask);
    const score = scorePenalty(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestModules = candidate;
    }
  }

  return {
    version: ver.version,
    size: n,
    quietZone: QR_QUIET_ZONE,
    modules: bestModules,
  };
}

export function qrMatrixToPath(matrix: QrMatrix): string {
  const parts: string[] = [];
  const q = matrix.quietZone;
  for (let r = 0; r < matrix.size; r += 1) {
    for (let c = 0; c < matrix.size; c += 1) {
      if (matrix.modules[r][c]) {
        parts.push(`M${c + q} ${r + q}h1v1h-1z`);
      }
    }
  }
  return parts.join('');
}

export function renderQrSvg(rawValue: string, pixelSize = 128): string {
  const matrix = encodeQrMatrix(rawValue);
  const full = matrix.size + matrix.quietZone * 2;
  const d = qrMatrixToPath(matrix);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${pixelSize}" height="${pixelSize}" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges"><rect width="${full}" height="${full}" fill="#ffffff"/><path d="${d}" fill="#000000"/></svg>`;
}
