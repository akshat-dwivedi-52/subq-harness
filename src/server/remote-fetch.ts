// The fetch behind the `web_fetch` tool. The model chooses the address, so this must never be a way into the machine's own network: it refuses private and internal hosts
// (by name, by address, and by what a name resolves to), checks EVERY redirect hop (a public page can redirect to 127.0.0.1), and stops reading a body at a size cap.
// The SDK keeps the same guard internal, so this app owns its copy.

const MAX_REDIRECTS = 5;
const DEFAULT_MAX_BYTES = 5_000_000;

/** Why a fetch was refused: a blocked address, a bad scheme, too many redirects, or a body over the cap. */
export class RemoteFetchError extends Error {
  readonly reason: "blocked" | "too_large";
  constructor(reason: "blocked" | "too_large", message: string) {
    super(message);
    this.name = "RemoteFetchError";
    this.reason = reason;
  }
}

/** The answer of one fetch; `bytes` is empty when `ok` is false. `url` is where it ended up after redirects. */
export interface RemoteBytes {
  ok: boolean;
  status: number;
  statusText: string;
  contentType: string | null;
  url: string;
  bytes: Uint8Array;
}

export interface RemoteFetchOptions {
  signal?: AbortSignal;
  /** Largest body to read (default 5 MB). */
  maxBytes?: number;
  /** Replaces the global fetch (tests). */
  fetch?: typeof fetch;
  /** Replaces the DNS lookup (tests): the addresses a host name resolves to. */
  lookup?: (host: string) => Promise<string[]>;
}

// True for the private, loopback, link-local, CGNAT, benchmarking, multicast, reserved and "this network" IPv4 ranges.
function ipv4Private(a: number, b: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

// An IPv6 address (no brackets, lower case; a trailing dotted IPv4 and a `%zone` allowed) as its 8 groups of 16 bits, or undefined when it is not one.
function ipv6Groups(address: string): number[] | undefined {
  let text = address.split("%")[0] ?? "";
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (dotted) {
    const octets = dotted.slice(1, 5).map(Number);
    if (octets.some((o) => o > 255)) return undefined;
    const [a = 0, b = 0, c = 0, d = 0] = octets;
    text = `${text.slice(0, dotted.index)}${(a * 256 + b).toString(16)}:${(c * 256 + d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves[1] ? halves[1].split(":") : [];
  const gap = 8 - head.length - tail.length;
  if (halves.length === 1 ? gap !== 0 : gap < 1) return undefined;
  const filler = Array.from(
    { length: halves.length === 1 ? 0 : gap },
    () => "0",
  );
  const groups = [...head, ...filler, ...tail].map((g) =>
    /^[0-9a-f]{1,4}$/.test(g) ? Number.parseInt(g, 16) : Number.NaN,
  );
  return groups.length === 8 && groups.every((g) => !Number.isNaN(g))
    ? groups
    : undefined;
}

// Whether the IPv4 address whose first two octets are the 16-bit group `high` is private (the part after the prefix of a mapped, translated, NAT64 or 6to4 address).
function ipv4InGroup(high: number | undefined): boolean {
  const hi = high ?? 0;
  return ipv4Private(hi >> 8, hi & 255);
}

/** True for loopback, link-local, private, CGNAT and unique-local addresses, also an IPv4 hidden in an IPv6 one (mapped, translated, NAT64, 6to4, in any written form); an unreadable IPv6 address counts as private. */
export function isPrivateAddress(address: string): boolean {
  const host = address.replace(/^\[|\]$/g, "").toLowerCase();
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (v4) return ipv4Private(Number(v4[1]), Number(v4[2]));
  if (!host.includes(":")) return false;
  const g = ipv6Groups(host);
  if (!g) return true;
  const first = g[0] ?? 0;
  const zeroUpTo = (n: number): boolean => g.slice(0, n).every((x) => x === 0);
  if (zeroUpTo(6)) return ipv4InGroup(g[6]); // "::", "::1" and "::a.b.c.d"
  if (zeroUpTo(5) && g[5] === 0xffff) return ipv4InGroup(g[6]); // "::ffff:a.b.c.d"
  if (zeroUpTo(4) && g[4] === 0xffff && g[5] === 0) return ipv4InGroup(g[6]); // IPv4-translated
  if (first === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0))
    return ipv4InGroup(g[6]); // NAT64
  if (first === 0x2002) return ipv4InGroup(g[1]); // 6to4
  return (
    (first & 0xfe00) === 0xfc00 ||
    (first & 0xffc0) === 0xfe80 ||
    (first & 0xffc0) === 0xfec0
  );
}

// localhost, .local, .internal and private addresses.
const isPrivateHostname = (host: string): boolean =>
  host === "localhost" ||
  host.endsWith(".localhost") ||
  host.endsWith(".local") ||
  host.endsWith(".internal") ||
  isPrivateAddress(host);

// The addresses a name resolves to, through the system resolver.
async function systemLookup(host: string): Promise<string[]> {
  const dns = await import("node:dns");
  const found = await dns.promises.lookup(host, { all: true });
  return found.map((entry) => entry.address);
}

// Throws RemoteFetchError for a non-http(s) URL or a private host (also by what its name resolves to).
async function assertAllowed(
  url: URL,
  lookup: (host: string) => Promise<string[]>,
): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new RemoteFetchError(
      "blocked",
      `Only http(s) URLs are allowed (got ${url.protocol}).`,
    );
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isPrivateHostname(host))
    throw new RemoteFetchError(
      "blocked",
      `Refusing to fetch the private or internal host "${host}".`,
    );
  if (/^[\d.]+$/.test(host) || host.includes(":")) return; // an IP literal, already checked
  // A name whose address cannot be looked up is refused: letting fetch resolve it unchecked would skip the rule.
  let addresses: string[];
  try {
    addresses = await lookup(host);
  } catch {
    addresses = [];
  }
  if (addresses.length === 0)
    throw new RemoteFetchError(
      "blocked",
      `Cannot check the host "${host}": its address could not be looked up.`,
    );
  if (addresses.some(isPrivateAddress))
    throw new RemoteFetchError(
      "blocked",
      `The host "${host}" resolves to a private or internal address.`,
    );
}

// Reads a body up to `maxBytes`, failing as soon as the declared or streamed size passes it.
async function readCapped(
  res: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  const tooLarge = (): RemoteFetchError =>
    new RemoteFetchError(
      "too_large",
      `The page is larger than the ${(maxBytes / 1_000_000).toFixed(0)} MB limit.`,
    );
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  if (!res.body) {
    const whole = new Uint8Array(await res.arrayBuffer());
    if (whole.byteLength > maxBytes) throw tooLarge();
    return whole;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Fetches a public URL: every hop (the first request and up to 5 redirects) is checked against the private-host rules, and the body is read up to a cap. */
export async function fetchRemoteBytes(
  input: string,
  opts: RemoteFetchOptions = {},
): Promise<RemoteBytes> {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const send = opts.fetch ?? fetch;
  const lookup = opts.lookup ?? systemLookup;
  let current = new URL(input);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertAllowed(current, lookup);
    const res = await send(current.href, {
      signal: opts.signal,
      redirect: "manual",
    });
    if ((res as { type?: string }).type === "opaqueredirect")
      throw new RemoteFetchError(
        "blocked",
        "Redirects cannot be checked in this runtime.",
      );
    const location =
      res.status >= 300 && res.status < 400
        ? res.headers.get("location")
        : null;
    if (location) {
      await res.body?.cancel().catch(() => undefined);
      current = new URL(location, current);
      continue;
    }
    return {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText,
      contentType: res.headers.get("content-type"),
      url: current.href,
      bytes: res.ok ? await readCapped(res, maxBytes) : new Uint8Array(0),
    };
  }
  throw new RemoteFetchError(
    "blocked",
    `Too many redirects (more than ${MAX_REDIRECTS}).`,
  );
}
