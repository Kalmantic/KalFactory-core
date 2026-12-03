import { createReadStream } from "node:fs";
import { none } from "stream-chain/core";
import { jsonParser, type Token } from "stream-json/parser.js";

const FACTORY_GOAL_ENTRY = "openkals-factory-goal.v1";
const MAX_CAPTURED_FIELD = 256;
const MAX_NESTING = 1024;

/** Inspect one JSONL entry without retaining large image or tool strings. */
class PiSessionEntryInspector {
  private readonly parse = jsonParser({ packValues: false });
  private depth = 0;
  private started = false;
  private inKey = false;
  private inValue = false;
  private key = "";
  private value = "";
  private typeValue: string | null = null;
  private hasGoal = false;

  write(input: string): void {
    this.consume(this.parse(input));
  }

  finish(first: boolean): void {
    const flush = this.parse as unknown as (input: typeof none) => ReturnType<typeof this.parse>;
    this.consume(flush(none));
    if (
      !this.started ||
      this.depth !== 0 ||
      !this.typeValue ||
      (first && this.typeValue !== "session")
    )
      throw new Error("Invalid Pi session entry");
    if (this.hasGoal)
      throw new Error(
        "[PI_FACTORY_GOAL_NATIVE_SESSION] Factory-managed Pi sessions require their stored goal metadata.",
      );
  }

  private consume(result: ReturnType<typeof this.parse>): void {
    if (result === none) return;
    for (const token of result.values) this.accept(token);
  }

  private accept(token: Token): void {
    switch (token.name) {
      case "startObject":
      case "startArray":
        this.startContainer(token.name);
        break;
      case "endObject":
      case "endArray":
        this.depth--;
        break;
      case "startKey":
        this.inKey = this.depth === 1;
        this.key = "";
        break;
      case "endKey":
        this.inKey = false;
        if (this.depth === 1 && this.key === "type") this.typeValue = null;
        break;
      case "startString":
        this.inValue = this.depth === 1 && (this.key === "type" || this.key === "customType");
        this.value = "";
        break;
      case "endString":
        this.finishValue();
        break;
      case "stringChunk":
        if (this.inKey) this.key = capture(this.key, token.value);
        if (this.inValue) this.value = capture(this.value, token.value);
        break;
    }
  }

  private startContainer(name: "startObject" | "startArray"): void {
    if (!this.started) {
      if (name !== "startObject") throw new Error("Invalid Pi session entry");
      this.started = true;
    }
    if (++this.depth > MAX_NESTING) throw new Error("Pi session nesting is too deep");
  }

  private finishValue(): void {
    if (this.inValue && this.key === "type") this.typeValue = this.value;
    if (this.inValue && this.key === "customType" && this.value === FACTORY_GOAL_ENTRY)
      this.hasGoal = true;
    this.inValue = false;
  }
}

function capture(previous: string, fragment: string): string {
  // One extra character preserves inequality with every interesting field.
  return (previous + fragment.slice(0, MAX_CAPTURED_FIELD + 1)).slice(0, MAX_CAPTURED_FIELD + 1);
}

/** Reject unverified managed native sessions, with bounded per-entry memory. */
export async function assertUnmanagedPiSessionFile(sessionFile: string): Promise<void> {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let inspector = new PiSessionEntryInspector();
  let hasContent = false;
  let entries = 0;
  const feed = (text: string) => {
    if (/\S/u.test(text)) hasContent = true;
    if (text) inspector.write(text);
  };
  const finish = () => {
    if (hasContent) {
      inspector.finish(entries === 0);
      entries++;
    }
    inspector = new PiSessionEntryInspector();
    hasContent = false;
  };
  const consume = (text: string) => {
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] !== "\n") continue;
      feed(text.slice(start, i));
      finish();
      start = i + 1;
    }
    feed(text.slice(start));
  };
  try {
    for await (const chunk of createReadStream(sessionFile, { highWaterMark: 64 * 1024 }))
      consume(decoder.decode(chunk as Buffer, { stream: true }));
    consume(decoder.decode());
    finish();
    if (!entries) throw new Error("Empty Pi session");
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("[PI_FACTORY_GOAL_NATIVE_SESSION]"))
      throw error;
    throw new Error(
      "Cannot verify Pi session file; check that it is readable and valid before resuming.",
      { cause: error },
    );
  }
}
