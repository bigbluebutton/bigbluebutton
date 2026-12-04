export const getValueByPointer = (obj: unknown, pointer?: unknown): unknown => {
  if (typeof obj !== 'object') return undefined;
  if (!obj) return undefined;
  if (typeof pointer !== 'string') return obj;
  if (pointer === '') return obj;
  const fields = pointer.split('.');
  let acc: unknown = obj;
  fields.forEach((field) => {
    acc = (acc as Record<string, unknown> | null | undefined)?.[field];
  });
  return acc;
};

export default {
  getValueByPointer,
};
