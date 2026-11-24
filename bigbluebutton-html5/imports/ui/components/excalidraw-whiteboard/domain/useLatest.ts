import { useRef } from 'react';

/** A ref with the latest `value`, set during render, for callbacks that outlive the render that made them. */
export default function useLatest<T>(value: T): { readonly current: T } {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}
