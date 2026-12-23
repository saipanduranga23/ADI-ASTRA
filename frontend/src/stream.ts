export type ServerEvent = {
  type: "token" | "done" | "error";
  content?: string;
  message?: string;
};

export async function* readServerEvents(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): AsyncGenerator<ServerEvent> {
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() || "";
    for (const block of blocks) {
      const line = block
        .split("\n")
        .find((entry) => entry.startsWith("data: "));
      if (line) yield JSON.parse(line.slice(6)) as ServerEvent;
    }
    if (done) {
      const line = buffer
        .split("\n")
        .find((entry) => entry.startsWith("data: "));
      if (line) yield JSON.parse(line.slice(6)) as ServerEvent;
      return;
    }
  }
}
