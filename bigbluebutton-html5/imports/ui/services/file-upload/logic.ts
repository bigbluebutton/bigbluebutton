export type UploadFileType = {
  mime: string;
  extensions: string[];
  group: 'image' | 'file';
  label?: string;
  labelFromName?: boolean;
};

export const lastExtension = (name: string): string => name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || '';

export const matchingExtension = (name: string, type: UploadFileType): string => {
  const lowerName = name.toLowerCase();
  const extensions = type.labelFromName
    ? [...type.extensions].sort((a, b) => b.length - a.length)
    : type.extensions.filter((extension) => !extension.includes('.'));
  return extensions.find((extension) => lowerName.endsWith(`.${extension}`)) || '';
};

export const pathnameOf = (address: string, origin: string): string => new URL(address, origin).pathname;

export const isDeclaredImageTypeAllowed = (declaredType: string, types: UploadFileType[]): boolean => (
  !declaredType || types.some(({ group, mime }) => group === 'image' && mime === declaredType)
);

export const uploadFailureReason = (status: number, code?: string): string => {
  const reasons: Record<string, string> = {
    unsupported_file_type: 'unsupported-type',
    unreadable_dimensions: 'unsupported-type',
    file_too_large: 'too-large',
    image_dimensions_exceed_maximum: 'image-too-large',
    meeting_file_limit_exceeded: 'quota-exceeded',
    meeting_quota_exceeded: 'quota-exceeded',
    user_quota_exceeded: 'user-quota-exceeded',
    unauthorized: 'unauthorized',
  };
  return (code && reasons[code]) || ({ 401: 'unauthorized', 403: 'unauthorized', 413: 'too-large' }[status]) || 'upload-failed';
};

export const truncateToOneDecimal = (value: number): string => {
  const truncated = Math.trunc(value * 10) / 10;
  return Number.isInteger(truncated) ? `${truncated}` : truncated.toFixed(1);
};
