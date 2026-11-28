import { useCallback, useEffect, useState } from "react";
import { api } from "./api";

interface State<T> {
  data: T | undefined;
  error: string | undefined;
  loading: boolean;
}

/** GET a resource and keep it in state. The effect itself never returns a Promise. */
export function useApi<T>(path: string | null) {
  const [state, setState] = useState<State<T>>({ data: undefined, error: undefined, loading: Boolean(path) });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    setState((s) => ({ ...s, loading: true, error: undefined }));
    api<T>(path).then(
      (data) => {
        if (!cancelled) setState({ data, error: undefined, loading: false });
      },
      (err: Error) => {
        if (!cancelled) setState({ data: undefined, error: err.message, loading: false });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [path, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}

/** Wrap an async action with busy/error state for forms and buttons. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}
