/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { captureClientError } from "@/lib/client-errors";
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
        captureClientError({
          code: "ERR_CLI_002",
          message: 'Error in async effect:',
          source: "use-async-effect",
          context: {
            error: error instanceof Error ? error.message : String(error),
          },
        });
      }
    });

    return () => {
      isMountedRef.current = false;
    };
  }, deps);
}
