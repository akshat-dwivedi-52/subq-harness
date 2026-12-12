import { fail } from "@/server/guard";
import { getConversation, isConversationId } from "@/server/registry";

const encoder = new TextEncoder();

/**
 * The live channel of one conversation, as Server-Sent Events (`?conversationId=`): a snapshot first, then every event of every run, until the browser leaves.
 * Reading `request.url` makes this handler dynamic, so Next never prerenders or caches it.
 */
export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("conversationId");
  if (!isConversationId(id))
    return fail(400, "Missing or invalid conversationId.");

  const conversation = getConversation(
    id,
    new URL(request.url).searchParams.get("projectId"),
  );
  let stop = (): void => {};

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (text: string): void => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          stop(); // the connection is already closed
        }
      };
      const unsubscribe = conversation.subscribe((event) =>
        write(`data: ${JSON.stringify(event)}\n\n`),
      );
      // A comment line every 15 s keeps proxies and the browser from closing a quiet connection.
      const heartbeat = setInterval(() => write(": ping\n\n"), 15_000);
      stop = () => {
        clearInterval(heartbeat);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      request.signal.addEventListener("abort", stop, { once: true });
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
