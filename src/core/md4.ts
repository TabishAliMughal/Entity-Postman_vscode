// Pure-JS MD4 (RFC 1320): OpenSSL 3 and BoringSSL (Electron) do not ship it, NTLM needs it.
const rol = (x: number, n: number) => (x << n) | (x >>> (32 - n));
export function md4(data: Buffer): Buffer {
  const len = data.length; const padLen = (((len + 8) >> 6) + 1) << 6; const b = Buffer.alloc(padLen); data.copy(b); b[len] = 0x80;
  b.writeUInt32LE((len * 8) >>> 0, padLen - 8); b.writeUInt32LE(Math.floor((len * 8) / 0x100000000), padLen - 4);
  let a = 0x67452301, bb = 0xefcdab89 | 0, c = 0x98badcfe | 0, d = 0x10325476;
  for (let i = 0; i < padLen; i += 64) {
    const x = Array.from({ length: 16 }, (_, k) => b.readInt32LE(i + k * 4)); const [A, B, C, D] = [a, bb, c, d];
    const F = (x1: number, y: number, z: number) => (x1 & y) | (~x1 & z); const G = (x1: number, y: number, z: number) => (x1 & y) | (x1 & z) | (y & z); const H = (x1: number, y: number, z: number) => x1 ^ y ^ z;
    for (const k of [0, 4, 8, 12]) { a = rol((a + F(bb, c, d) + x[k]) | 0, 3); d = rol((d + F(a, bb, c) + x[k + 1]) | 0, 7); c = rol((c + F(d, a, bb) + x[k + 2]) | 0, 11); bb = rol((bb + F(c, d, a) + x[k + 3]) | 0, 19); }
    for (const k of [0, 1, 2, 3]) { a = rol((a + G(bb, c, d) + x[k] + 0x5a827999) | 0, 3); d = rol((d + G(a, bb, c) + x[k + 4] + 0x5a827999) | 0, 5); c = rol((c + G(d, a, bb) + x[k + 8] + 0x5a827999) | 0, 9); bb = rol((bb + G(c, d, a) + x[k + 12] + 0x5a827999) | 0, 13); }
    for (const k of [0, 2, 1, 3]) { a = rol((a + H(bb, c, d) + x[k] + 0x6ed9eba1) | 0, 3); d = rol((d + H(a, bb, c) + x[k + 8] + 0x6ed9eba1) | 0, 9); c = rol((c + H(d, a, bb) + x[k + 4] + 0x6ed9eba1) | 0, 11); bb = rol((bb + H(c, d, a) + x[k + 12] + 0x6ed9eba1) | 0, 15); }
    a = (a + A) | 0; bb = (bb + B) | 0; c = (c + C) | 0; d = (d + D) | 0;
  }
  const out = Buffer.alloc(16); out.writeInt32LE(a, 0); out.writeInt32LE(bb, 4); out.writeInt32LE(c, 8); out.writeInt32LE(d, 12); return out;
}
