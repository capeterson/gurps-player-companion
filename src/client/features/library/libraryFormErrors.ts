/** Keep validation actionable without exposing a serialized Zod error to players. */
export function libraryFormError(error: unknown): string {
  if (error && typeof error === 'object' && 'issues' in error && Array.isArray(error.issues))
    return (error.issues as { path: (string | number)[]; message: string }[])
      .slice(0, 4)
      .map(({ path, message }) => {
        const where = path
          .map((part) => String(part).replace(/([a-z])([A-Z])/g, '$1 $2'))
          .join(' → ');
        return where ? `${where}: ${message}` : message;
      })
      .join('; ');
  return error instanceof Error ? error.message : 'Check the entry and try saving again.';
}
