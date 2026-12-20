import { relative } from "node:path";

/** node:test reporter for II.11.5: one JSON line per top-level test with its
 * file and outcome, which the acceptance check matches against cited evidence. */
export default async function* acceptanceReporter(source: AsyncIterable<{ type: string; data: { name: string; nesting: number; file?: string; skip?: unknown; todo?: unknown } }>) {
  for await (const event of source) {
    if ((event.type !== "test:pass" && event.type !== "test:fail") || event.data.nesting !== 0 || !event.data.file) continue;
    const passed = event.type === "test:pass" && !event.data.skip && !event.data.todo;
    yield JSON.stringify({ file: relative(process.cwd(), event.data.file).split("\\").join("/"), test: event.data.name, outcome: passed ? "pass" : "fail" }) + "\n";
  }
}
