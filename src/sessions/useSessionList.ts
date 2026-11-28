import { useCallback, useEffect, useRef, useState } from "react";
import { listSessions } from "../ipc";
import type { SessionRow } from "../ipc";

const REFRESH_MS = 500;

/**
 * The recordings folder's sessions. It lives inside the Sessions screen, so it reads the folder only while that screen
 * is shown: the first read is immediate, later ones follow a change of `watch` (the open recording, the queue) after a
 * short pause, and nothing runs after the screen unmounts.
 */
export function useSessionList(watch: unknown[], onError: (message: string) => void) {
  const [rows, setRows] = useState<SessionRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const first = useRef(true);
  const onErrorRef = useRef(onError);
  const lastError = useRef<string | null>(null);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  useEffect(() => {
    let cancelled = false;
    const wait = first.current ? 0 : REFRESH_MS;
    first.current = false;
    const timer = setTimeout(() => {
      listSessions()
        .then((r) => {
          if (cancelled) return;
          setRows(r);
          setError(null);
          lastError.current = null;
        })
        .catch((e: unknown) => {
          if (cancelled) return;
          const message = e instanceof Error ? e.message : String(e);
          setError(message);
          // One toast per distinct failure, not one per refresh.
          if (lastError.current !== message) onErrorRef.current(message);
          lastError.current = message;
        });
    }, wait);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller lists what to watch
  }, [tick, ...watch]);

  const retry = useCallback(() => setTick((n) => n + 1), []);
  return { rows, error, retry };
}
