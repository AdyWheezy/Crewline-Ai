import { useEffect, useState } from 'react';
/** The value, once it has stopped changing for a moment. */
export function useDebounced<T>(value: T, ms: number): T {
  const [calm, setCalm] = useState(value);
  useEffect(() => { const t = setTimeout(() => setCalm(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return calm;
}
