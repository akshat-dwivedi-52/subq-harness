import { describe, expect, test } from "bun:test";
import {
  fetchRemoteBytes,
  isPrivateAddress,
  RemoteFetchError,
} from "./remote-fetch";
import { htmlTitle, htmlToText, webTools } from "./web";

// A fake internet: each URL answers with a status, headers and a body; redirects are real redirects.
type Reply = {
  status?: number;
  type?: string;
  body?: string;
  location?: string;
  headers?: Record<string, string>;
};
function fakeFetch(routes: Record<string, Reply>) {
  const seen: string[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seen.push(url);
    const r = routes[url] ?? routes[url.replace(/\?.*$/, "")];
    if (!r)
      return new Response("not found", {
        status: 404,
        statusText: "Not Found",
      });
    const headers = new Headers(r.headers);
    if (r.type) headers.set("content-type", r.type);
    if (r.location) headers.set("location", r.location);
    void init;
    return new Response(r.body ?? "", { status: r.status ?? 200, headers });
  }) as typeof fetch;
  return { fn, seen };
}
// A name lookup that says every name is a public address (or whatever the test wants).
const publicLookup = async () => ["93.184.216.34"];

const ctx = { signal: new AbortController().signal } as never;

describe("isPrivateAddress", () => {
  test.each([
    "127.0.0.1",
    "10.1.2.3",
    "192.168.0.10",
    "172.16.0.1",
    "172.31.255.255",
    "169.254.169.254",
    "0.0.0.0",
    "100.64.0.1",
    "::1",
    "::",
    "fe80::1",
    "fc00::1",
    "fd12:3456::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "64:ff9b::7f00:1",
    "2002:7f00:1::1",
    "[::1]",
    "not-an-ip::zz",
  ])("%s is private", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  test.each([
    "8.8.8.8",
    "93.184.216.34",
    "172.32.0.1",
    "100.63.255.255",
    "2606:4700:4700::1111",
    "::ffff:8.8.8.8",
    "example.com",
  ])("%s is public", (address) => {
    expect(isPrivateAddress(address)).toBe(false);
  });
});

describe("fetchRemoteBytes keeps out of the private network", () => {
  test.each([
    "http://localhost/admin",
    "http://127.0.0.1:3000/",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.5/",
    "http://[::1]/",
    "http://service.internal/",
    "http://printer.local/",
    "file:///etc/passwd",
    "ftp://example.com/x",
  ])("refuses %s", async (url) => {
    await expect(
      fetchRemoteBytes(url, { fetch: fakeFetch({}).fn, lookup: publicLookup }),
    ).rejects.toThrow(RemoteFetchError);
  });

  test("refuses a public-looking name that RESOLVES to a private address, and one that cannot be looked up", async () => {
    await expect(
      fetchRemoteBytes("http://sneaky.example/", {
        fetch: fakeFetch({}).fn,
        lookup: async () => ["10.0.0.9"],
      }),
    ).rejects.toThrow(/resolves to a private/);
    await expect(
      fetchRemoteBytes("http://sneaky.example/", {
        fetch: fakeFetch({}).fn,
        lookup: async () => ["93.184.216.34", "127.0.0.1"],
      }),
    ).rejects.toThrow(/resolves to a private/);
    await expect(
      fetchRemoteBytes("http://nowhere.example/", {
        fetch: fakeFetch({}).fn,
        lookup: async () => {
          throw new Error("ENOTFOUND");
        },
      }),
    ).rejects.toThrow(/could not be looked up/);
  });

  test("checks every redirect hop: a public page cannot send it to the private network", async () => {
    const net = fakeFetch({
      "http://public.example/start": {
        status: 302,
        location: "http://127.0.0.1:8080/secret",
      },
      "http://127.0.0.1:8080/secret": { body: "SECRET" },
    });
    await expect(
      fetchRemoteBytes("http://public.example/start", {
        fetch: net.fn,
        lookup: publicLookup,
      }),
    ).rejects.toThrow(/private or internal host/);
    expect(net.seen).toEqual(["http://public.example/start"]); // the private address was never requested
  });

  test("follows a normal redirect and reports where it ended up; a redirect loop stops", async () => {
    const ok = fakeFetch({
      "http://a.example/old": { status: 301, location: "/new" },
      "http://a.example/new": { type: "text/plain", body: "hello" },
    });
    const res = await fetchRemoteBytes("http://a.example/old", {
      fetch: ok.fn,
      lookup: publicLookup,
    });
    expect(res.url).toBe("http://a.example/new");
    expect(new TextDecoder().decode(res.bytes)).toBe("hello");
    const loop = fakeFetch({
      "http://a.example/x": { status: 302, location: "http://a.example/x" },
    });
    await expect(
      fetchRemoteBytes("http://a.example/x", {
        fetch: loop.fn,
        lookup: publicLookup,
      }),
    ).rejects.toThrow(/Too many redirects/);
  });

  test("stops reading at the size cap, by header and by what actually arrives", async () => {
    const declared = fakeFetch({
      "http://a.example/big": {
        body: "x",
        headers: { "content-length": "99999999" },
      },
    });
    await expect(
      fetchRemoteBytes("http://a.example/big", {
        fetch: declared.fn,
        lookup: publicLookup,
        maxBytes: 1000,
      }),
    ).rejects.toThrow(/larger than/);
    const streamed = fakeFetch({
      "http://a.example/stream": { body: "y".repeat(5000) },
    });
    await expect(
      fetchRemoteBytes("http://a.example/stream", {
        fetch: streamed.fn,
        lookup: publicLookup,
        maxBytes: 1000,
      }),
    ).rejects.toThrow(/larger than/);
  });
});

describe("web_fetch", () => {
  const tools = (routes: Record<string, Reply>) =>
    webTools({ fetch: fakeFetch(routes).fn, lookup: publicLookup });
  const run = (t: ReturnType<typeof webTools>, args: Record<string, unknown>) =>
    t.web_fetch?.execute(args as never, ctx) as Promise<
      Record<string, unknown>
    >;

  test("a page becomes its title and its text: no scripts, styles or tags, entities decoded", async () => {
    const html =
      "<!doctype html><html><head><title>Rust &amp; Go &#8211; a comparison</title><style>p{color:red}</style></head><body><script>alert(1)</script><h1>Rust vs Go</h1><p>Rust is fast.</p><p>Go&nbsp;is simple &#x27;ish&#x27;.</p></body></html>";
    const out = await run(
      tools({
        "https://a.example/p": { type: "text/html; charset=utf-8", body: html },
      }),
      { url: "https://a.example/p" },
    );
    expect(out.title).toBe("Rust & Go – a comparison");
    expect(out.text).toBe("Rust vs Go\nRust is fast.\nGo is simple 'ish'.");
    expect(out.text).not.toMatch(/alert|color:red|<p>/);
    expect(out.truncated).toBe(false);
  });

  test("long text is cut to maxChars and says so", async () => {
    const out = await run(
      tools({
        "https://a.example/long": {
          type: "text/plain",
          body: "word ".repeat(5000),
        },
      }),
      { url: "https://a.example/long", maxChars: 1000 },
    );
    expect((out.text as string).length).toBe(1000);
    expect(out).toMatchObject({ truncated: true, totalChars: 24999 });
  });

  test("a PDF or an image is refused with a reason the model can act on; an error status is reported", async () => {
    const t = tools({
      "https://a.example/a.pdf": { type: "application/pdf", body: "%PDF" },
      "https://a.example/gone": { status: 404 },
    });
    await expect(run(t, { url: "https://a.example/a.pdf" })).rejects.toThrow(
      /application\/pdf file, not a page of text/,
    );
    await expect(run(t, { url: "https://a.example/gone" })).rejects.toThrow(
      /404/,
    );
  });

  test("a private address is refused through the tool too", async () => {
    await expect(
      run(tools({}), { url: "http://169.254.169.254/latest/meta-data/" }),
    ).rejects.toThrow(/private or internal/);
  });

  test("htmlToText and htmlTitle on their own", () => {
    // a paragraph end and then a <br> is a blank line, as on the page; the comment is gone
    expect(htmlToText("<p>a</p><p>b</p><!-- hidden --><br>c")).toBe(
      "a\nb\n\nc",
    );
    expect(htmlTitle("<title>  Hello \n World </title>")).toBe("Hello World");
    expect(htmlTitle("<p>no title</p>")).toBeUndefined();
  });
});

describe("web_search (TinyFish)", () => {
  const SEARCH = "https://api.search.tinyfish.ai/?query=";
  function searchTools(reply: Reply, key = "k-123") {
    const calls: { url: string; headers: Headers }[] = [];
    const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), headers: new Headers(init?.headers) });
      return new Response(reply.body ?? "", {
        status: reply.status ?? 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    return {
      tools: webTools({ tinyfishKey: key, fetch: fn, retryDelaysMs: [1, 1] }),
      calls,
    };
  }
  const search = (
    t: ReturnType<typeof webTools>,
    args: Record<string, unknown>,
  ) =>
    t.web_search?.execute(args as never, ctx) as Promise<{
      query: string;
      results: Record<string, string>[];
    }>;

  test("there is no web_search without a key", () => {
    expect(Object.keys(webTools({}))).toEqual(["web_fetch"]);
    expect(Object.keys(webTools({ tinyfishKey: "k" })).sort()).toEqual([
      "web_fetch",
      "web_search",
    ]);
  });

  test("it asks TinyFish with the query and the key header, and returns title, url, snippet and site", async () => {
    const { tools, calls } = searchTools({
      body: JSON.stringify({
        results: [
          {
            title: "Rust",
            url: "https://rust-lang.org",
            snippet: "A language",
            site_name: "rust-lang.org",
          },
          { title: null, url: "https://x.test", snippet: null },
        ],
      }),
    });
    const out = await search(tools, { query: "rust language" });
    expect(
      calls[0]?.url.startsWith(
        "https://api.search.tinyfish.ai/?query=rust+language",
      ),
    ).toBe(true);
    expect(calls[0]?.headers.get("x-api-key")).toBe("k-123");
    expect(out.results).toEqual([
      {
        title: "Rust",
        url: "https://rust-lang.org",
        snippet: "A language",
        site: "rust-lang.org",
      },
      { url: "https://x.test" },
    ]);
    expect(SEARCH).toBeTruthy();
  });

  test("limit caps the results; a reply with no results is an empty list", async () => {
    const many = {
      results: Array.from({ length: 10 }, (_, i) => ({
        title: `T${i}`,
        url: `https://e.test/${i}`,
      })),
    };
    expect(
      (
        await search(searchTools({ body: JSON.stringify(many) }).tools, {
          query: "q",
          limit: 3,
        })
      ).results,
    ).toHaveLength(3);
    expect(
      (
        await search(searchTools({ body: JSON.stringify(many) }).tools, {
          query: "q",
        })
      ).results,
    ).toHaveLength(8);
    expect(
      (await search(searchTools({ body: "{}" }).tools, { query: "q" })).results,
    ).toEqual([]);
  });

  test("failures say what happened, in words the model can act on, and never print the key", async () => {
    await expect(
      search(searchTools({ status: 429, body: "slow down" }).tools, {
        query: "q",
      }),
    ).rejects.toThrow(/rate limited/);
    await expect(
      search(searchTools({ status: 401, body: "no" }).tools, { query: "q" }),
    ).rejects.toThrow(/key was refused/);
    await expect(
      search(searchTools({ status: 500, body: "boom" }).tools, { query: "q" }),
    ).rejects.toThrow(/500.*boom/);
    await expect(
      search(searchTools({ body: "<html>" }).tools, { query: "q" }),
    ).rejects.toThrow(/not JSON/);
    await expect(
      search(searchTools({ body: JSON.stringify({ results: "nope" }) }).tools, {
        query: "q",
      }),
    ).rejects.toThrow(/shape/);
    for (const reply of [
      { status: 401, body: "k-123" },
      { status: 500, body: "x" },
    ]) {
      const err = await search(searchTools(reply, "k-123").tools, {
        query: "q",
      }).catch((e: Error) => e.message);
      expect(String(err)).not.toContain("api.search");
    }
  });
});

describe("web_search under load (the first real research got 'rate limited' on a third of its searches)", () => {
  const ok = JSON.stringify({
    results: [{ title: "T", url: "https://x.test" }],
  });
  const sc = { signal: new AbortController().signal } as never;

  test("only a few searches are in flight at once, however many are asked for", async () => {
    let active = 0;
    let peak = 0;
    const fn = (async () => {
      active++;
      peak = Math.max(peak, active);
      await Bun.sleep(20);
      active--;
      return new Response(ok, { status: 200 });
    }) as unknown as typeof fetch;
    const tools = webTools({
      tinyfishKey: "k",
      fetch: fn,
      searchConcurrency: 2,
      searchGapMs: 0,
    });
    const runs = Array.from({ length: 8 }, (_, i) =>
      tools.web_search?.execute({ query: `q${i}` } as never, sc),
    );
    await Promise.all(runs);
    expect(peak).toBe(2);
  });

  test("a 429 is retried after a wait and the model gets the results, not an error", async () => {
    let calls = 0;
    const fn = (async () => {
      calls++;
      return calls < 3
        ? new Response("slow down", { status: 429 })
        : new Response(ok, { status: 200 });
    }) as unknown as typeof fetch;
    const tools = webTools({
      tinyfishKey: "k",
      fetch: fn,
      retryDelaysMs: [1, 1, 1],
      searchGapMs: 0,
    });
    const out = (await tools.web_search?.execute(
      { query: "q" } as never,
      sc,
    )) as { results: unknown[] };
    expect(calls).toBe(3);
    expect(out.results).toHaveLength(1);
  });

  test("a 503 is retried too, and Retry-After is used when TinyFish sends one", async () => {
    const times: number[] = [];
    const fn = (async () => {
      times.push(Date.now());
      return times.length === 1
        ? new Response("busy", { status: 503, headers: { "retry-after": "0" } })
        : new Response(ok, { status: 200 });
    }) as unknown as typeof fetch;
    const tools = webTools({
      tinyfishKey: "k",
      fetch: fn,
      retryDelaysMs: [5000],
      searchGapMs: 0,
    }); // the default wait would be 5 s; Retry-After: 0 wins
    await tools.web_search?.execute({ query: "q" } as never, sc);
    expect(times).toHaveLength(2);
    expect(times[1] - times[0]).toBeLessThan(1000);
  });

  test("when it stays refused, it gives up after the retries with the reason", async () => {
    let calls = 0;
    const fn = (async () => {
      calls++;
      return new Response("no", { status: 429 });
    }) as unknown as typeof fetch;
    const tools = webTools({
      tinyfishKey: "k",
      fetch: fn,
      retryDelaysMs: [1, 1],
      searchGapMs: 0,
    });
    await expect(
      tools.web_search?.execute({ query: "q" } as never, sc),
    ).rejects.toThrow(/rate limited/);
    expect(calls).toBe(3); // the first try and two retries
  });

  test("a wrong key is not retried (it will not get better)", async () => {
    let calls = 0;
    const fn = (async () => {
      calls++;
      return new Response("no", { status: 401 });
    }) as unknown as typeof fetch;
    const tools = webTools({
      tinyfishKey: "k",
      fetch: fn,
      retryDelaysMs: [1, 1],
      searchGapMs: 0,
    });
    await expect(
      tools.web_search?.execute({ query: "q" } as never, sc),
    ).rejects.toThrow(/key was refused/);
    expect(calls).toBe(1);
  });

  test("missing Retry-After uses exponential backoff instead of immediate 0ms retries", async () => {
    const times: number[] = [];
    const fn = (async () => {
      times.push(Date.now());
      return times.length === 1
        ? new Response("busy", { status: 429 })
        : new Response(ok, { status: 200 });
    }) as unknown as typeof fetch;
    const tools = webTools({
      tinyfishKey: "k",
      fetch: fn,
      retryDelaysMs: [60],
      searchGapMs: 0,
    });
    await tools.web_search?.execute({ query: "q" } as never, sc);
    expect(times).toHaveLength(2);
    expect((times[1] ?? 0) - (times[0] ?? 0)).toBeGreaterThanOrEqual(45);
  });

  test("an aborted search waiting in the gate queue stops immediately without running", async () => {
    let releaseFirst!: () => void;
    let started = 0;
    const fn = (async () => {
      started++;
      if (started === 1) {
        await new Promise<void>((r) => {
          releaseFirst = r;
        });
      }
      return new Response(ok, { status: 200 });
    }) as unknown as typeof fetch;
    const tools = webTools({
      tinyfishKey: "k",
      fetch: fn,
      searchConcurrency: 1,
      searchGapMs: 0,
    });
    const first = tools.web_search?.execute({ query: "first" } as never, sc);
    const ac = new AbortController();
    const second = tools.web_search?.execute(
      { query: "queued" } as never,
      { ...(sc as object), signal: ac.signal } as never,
    );
    await Bun.sleep(10);
    ac.abort(new Error("cancelled while queued"));
    await expect(second).rejects.toThrow(/cancelled while queued/);
    releaseFirst();
    await first;
    expect(started).toBe(1);
  });
});
