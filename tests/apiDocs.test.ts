import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { OPERATIONS } from "../src/api/operations";

describe("API documentation", () => {
  const manual = readFileSync(new URL("../MANUAL.md", import.meta.url), "utf8");
  it("MANUAL documents every operation's tool and route", () => {
    for (const o of OPERATIONS) {
      expect(manual, o.name).toContain("`" + o.name + "`");
      expect(manual, o.route).toContain(`${o.method} ${o.route}`);
    }
  });
});
