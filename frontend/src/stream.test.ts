import { describe, expect, it } from "vitest";
import { readServerEvents } from "./stream";

describe("readServerEvents", () => {
  it("parses server events split across arbitrary network chunks", async () => {
    const chunks = [
      'data: {"type":"tok',
      'en","content":"hello"}\n\ndata: {"type":"done"}\n\n',
    ];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks)
          controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    });
    const events = [];
    for await (const event of readServerEvents(stream.getReader()))
      events.push(event);
    expect(events).toEqual([
      { type: "token", content: "hello" },
      { type: "done" },
    ]);
  });

  it("flushes a final event without a trailing blank line", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"done"}'));
        controller.close();
      },
    });
    const events = [];
    for await (const event of readServerEvents(stream.getReader()))
      events.push(event);
    expect(events).toEqual([{ type: "done" }]);
  });
});
