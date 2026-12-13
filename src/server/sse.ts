const encoder = new TextEncoder();

/**
 * Builds a Server-Sent Events `Response` with a 15s `: ping` heartbeat and clean teardown on client disconnect or request abort.
 * `connect(send)` receives a helper to push JSON payloads and returns a cleanup callback.
 */
export function sseResponse(
  signal: AbortSignal,
  connect: (send: (event: unknown) => void) => () => void,
): Response {
  let stop = (): void => {};

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const write = (text: string): void => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          stop();
        }
      };
      const send = (event: unknown): void =>
        write(`data: ${JSON.stringify(event)}\n\n`);
      const cleanup = connect(send);
      // A comment line every 15 s keeps proxies and the browser from closing a quiet connection.
      const heartbeat = setInterval(() => write(": ping\n\n"), 15_000);
      stop = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        cleanup();
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
    },
    cancel() {
      stop();
    },
  });

  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      // `no-transform` also keeps Next's gzip from buffering the stream.
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
