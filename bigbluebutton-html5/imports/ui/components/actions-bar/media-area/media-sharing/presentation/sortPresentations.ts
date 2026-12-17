interface NamedPresentation {
  name: string;
  presentationId: string;
}

export function sortPresentationsByName<T extends NamedPresentation>(presentations: T[]): T[] {
  return [...presentations].sort((a, b) => (
    a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' })
    || a.presentationId.localeCompare(b.presentationId)
  ));
}
