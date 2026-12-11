// The schedule routes as typed calls. An answer that is not OK becomes an `ApiError` whose message is the server's own (it lists every problem), shown as it is.
import type {
  RunDetail,
  RunSummary,
  ScheduledAction,
  ScheduledInput,
  ScheduledPatch,
  ScheduleListing,
} from "@/lib/schedule";

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { cache: "no-store", ...init });
  } catch {
    throw new ApiError("Could not reach the server.", 0);
  }
  const body: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message =
      typeof body === "object" && body !== null && "error" in body
        ? String((body as { error: unknown }).error)
        : `The request failed (${res.status}).`;
    throw new ApiError(message, res.status);
  }
  return body as T;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const enc = encodeURIComponent;

export const api = {
  list: () => call<ScheduleListing>("/api/schedule"),
  create: (input: ScheduledInput) =>
    call<{ action: ScheduledAction }>("/api/schedule", json("POST", input)),
  update: (id: string, patch: ScheduledPatch) =>
    call<{ action: ScheduledAction }>(
      `/api/schedule/${enc(id)}`,
      json("PATCH", patch),
    ),
  run: (id: string) =>
    call<{ action: ScheduledAction }>(`/api/schedule/${enc(id)}/run`, {
      method: "POST",
    }),
  skip: (id: string) =>
    call<{ action: ScheduledAction }>(`/api/schedule/${enc(id)}/skip`, {
      method: "POST",
    }),
  remove: (id: string, options: { force?: boolean; purge?: boolean }) =>
    call<{ ok: true }>(
      `/api/schedule/${enc(id)}?force=${options.force ? 1 : 0}&purge=${options.purge ? 1 : 0}`,
      { method: "DELETE" },
    ),
  runs: (id: string) =>
    call<{ runs: RunSummary[] }>(`/api/schedule/${enc(id)}/runs`),
  show: (id: string, file: string) =>
    call<{ run: RunDetail }>(`/api/schedule/${enc(id)}/runs/${enc(file)}`),
};
