import { describe, expect, it } from "vitest";

import {
  MULTICALL3,
  decodeInjectiveAddress,
  encodeAggregate3Value,
  formatUnits,
  inspectAddress,
  parseUnits,
  readBatchPrefill,
} from "./batch";

const COSMOS_EXAMPLE = "inj14au322k9munkmx5wrchz9q30juf5wjgz2cfqku";

describe("address inspection", () => {
  it("accepts EVM addresses without conversion", () => {
    expect(inspectAddress("0x71C7656EC7ab88b098defB751B7401B5f6d8976F")).toMatchObject({
      valid: true,
      converted: false,
    });
  });

  it("converts inj1 addresses to a 20-byte EVM address", () => {
    const info = inspectAddress(COSMOS_EXAMPLE);
    expect(info.valid).toBe(true);
    expect(info.converted).toBe(true);
    expect(info.evmAddress).toMatch(/^0x[0-9a-f]{40}$/);
  });

  it("rejects a corrupted inj1 checksum", () => {
    const corrupted = `${COSMOS_EXAMPLE.slice(0, -1)}${COSMOS_EXAMPLE.endsWith("q") ? "p" : "q"}`;
    expect(() => decodeInjectiveAddress(corrupted)).toThrow("checksum");
    expect(inspectAddress(corrupted).valid).toBe(false);
  });
});

describe("amount units", () => {
  it("round-trips 18-decimal INJ amounts", () => {
    expect(parseUnits("1.5")).toBe(1_500_000_000_000_000_000n);
    expect(formatUnits(1_500_000_000_000_000_000n)).toBe("1.5");
  });

  it("rejects malformed amounts and excess decimals", () => {
    expect(() => parseUnits("01")).toThrow("Invalid amount");
    expect(() => parseUnits("0.0000000000000000001")).toThrow("18 decimal");
  });
});

describe("aggregate3Value encoding", () => {
  it("encodes one value-only call per recipient", () => {
    const data = encodeAggregate3Value([
      { address: "0x71C7656EC7ab88b098defB751B7401B5f6d8976F", value: 1n },
      { address: "0x8ba1f109551bD432803012645Ac136ddd64DBA72", value: 2n },
    ]);
    expect(data.startsWith("0x174dea71")).toBe(true);
    // selector + array offset + length + 2 tuple offsets + 2 × 5-word tuples
    expect(data.length).toBe(2 + 8 + 64 * (1 + 1 + 2 + 10));
    expect(data.toLowerCase()).toContain("71c7656ec7ab88b098defb751b7401b5f6d8976f");
    expect(MULTICALL3).toBe("0xcA11bde05977b3631167028862bE2a173976CA11");
  });
});

describe("URL prefill", () => {
  it("reads recipients and a per-recipient amount", () => {
    const search = `?injpass_miniapp=1&recipients=${encodeURIComponent(
      `0x71C7656EC7ab88b098defB751B7401B5f6d8976F,${COSMOS_EXAMPLE}`,
    )}&amount=0.25`;
    expect(readBatchPrefill(search)).toEqual({
      addressText: `0x71C7656EC7ab88b098defB751B7401B5f6d8976F\n${COSMOS_EXAMPLE}`,
      sameAmount: "0.25",
    });
  });

  it("drops an invalid amount and ignores unrelated query strings", () => {
    expect(readBatchPrefill("?recipients=0xabc&amount=-1")).toEqual({
      addressText: "0xabc",
      sameAmount: "",
    });
    expect(readBatchPrefill("?injpass_miniapp=1")).toBeNull();
  });
});
