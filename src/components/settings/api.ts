// What the settings panels share when they talk to the server.

/** What the server said when it refused, or why the request did not get through. */
export async function problemOf(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    if (body.error) return body.error;
  } catch {
    // not JSON: the status says it
  }
  return `The server answered ${res.status}.`;
}

export const UNREACHABLE = "Could not reach the server. Is it still running?";
