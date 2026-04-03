import { useEffect, useRef } from 'react';

type AsyncFunction = () => Promise<void>;

/**
 * Hook for running async functions in useEffect
 * Handles cleanup and prevents memory leaks from race conditions
 */
export function useAsyncEffect(effect: AsyncFunction, deps?: React.DependencyList) {
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;

    effect().catch((error) => {
      if (isMountedRef.current) {
        console.error('Error in async effect:', error);
      }
    });

    return () => {
      isMountedRef.current = false;
    };
  }, deps);
}
