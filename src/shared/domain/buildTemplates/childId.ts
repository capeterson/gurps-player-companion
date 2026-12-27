/**
 * The `createId` both sides give the evaluator. Preview, the offline command and
 * the locked server recomputation must name the same child rows, so IDs derive
 * from the application and the answer rather than from a random source. Sync and
 * pure (Web Crypto digests are async); collisions are refused by the evaluator
 * and by the primary key.
 */
export function buildChildId(applicationId: string) {
  return (nodeId: string, answerId?: string): string => {
    const text = JSON.stringify([applicationId.toLowerCase(), nodeId, answerId ?? null]);
    let a = 1779033703;
    let b = 3144134277;
    let c = 1013904242;
    let d = 2773480762;
    for (let i = 0; i < text.length; ++i) {
      const unit = text.charCodeAt(i);
      a = b ^ Math.imul(a ^ unit, 597399067);
      b = c ^ Math.imul(b ^ unit, 2869860233);
      c = d ^ Math.imul(c ^ unit, 951274213);
      d = a ^ Math.imul(d ^ unit, 2716044179);
    }
    a = Math.imul(c ^ (a >>> 18), 597399067);
    b = Math.imul(d ^ (b >>> 22), 2869860233);
    c = Math.imul(a ^ (c >>> 17), 951274213);
    d = Math.imul(b ^ (d >>> 19), 2716044179);
    const hex = [a ^ b ^ c ^ d, b ^ a, c ^ a, d ^ a]
      .map((n) => (n >>> 0).toString(16).padStart(8, '0'))
      .join('');
    // UUIDv8: application-defined bits, RFC 9562 variant.
    const variant = ((Number.parseInt(hex[16] as string, 16) & 3) | 8).toString(16);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20)}`;
  };
}
