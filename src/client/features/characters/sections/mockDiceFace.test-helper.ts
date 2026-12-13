import { onTestFinished, vi } from 'vitest';

export function mockDiceFace(face: number) {
  const original = crypto.getRandomValues.bind(crypto);
  const spy = vi.spyOn(crypto, 'getRandomValues').mockImplementation((bytes) => {
    if (bytes instanceof Uint8Array && bytes.length <= 4) return bytes.fill(face - 1);
    return original(bytes);
  });
  onTestFinished(() => spy.mockRestore());
}
