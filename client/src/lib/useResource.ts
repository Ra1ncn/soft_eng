import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "./apiFetch.ts";

type Parser<T> = { parse: (data: unknown) => T };
export function useResource<T>(path: string, schema: Parser<T>) {
  const [data, setData] = useState<T | null>(null),
    [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError("");
    apiFetch(path, { signal: controller.signal })
      .then((raw) => {
        if (!controller.signal.aborted) setData(schema.parse(raw));
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(
            e instanceof Error ? e.message : "Could not load this page.",
          );
      });
    return () => controller.abort();
  }, [path, schema, version]);
  return { data, error, reload };
}
