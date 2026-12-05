export const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const AGGREGATE3_VALUE_SELECTOR = "174dea71";
const BECH32_CHARS = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const AMOUNT_PATTERN = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;

export type AddressInfo = {
  valid: boolean;
  converted: boolean;
  evmAddress: string;
  message: string;
};

function bech32Polymod(values: number[]) {
  const generators = [
    0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3,
  ];
  let checksum = 1;
  for (const value of values) {
    const top = checksum >>> 25;
    checksum = ((checksum & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i += 1) {
      if ((top >>> i) & 1) checksum ^= generators[i];
    }
  }
  return checksum >>> 0;
}

function expandHrp(hrp: string) {
  const expanded: number[] = [];
  for (const char of hrp) expanded.push(char.charCodeAt(0) >>> 5);
  expanded.push(0);
  for (const char of hrp) expanded.push(char.charCodeAt(0) & 31);
  return expanded;
}

function convertBits(data: number[], fromBits: number, toBits: number) {
  let accumulator = 0;
  let bits = 0;
  const result: number[] = [];
  const maxValue = (1 << toBits) - 1;

  for (const value of data) {
    if (value < 0 || value >>> fromBits !== 0) {
      throw new Error("Invalid address encoding");
    }
    accumulator = (accumulator << fromBits) | value;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      result.push((accumulator >>> bits) & maxValue);
    }
  }

  if (bits >= fromBits || ((accumulator << (toBits - bits)) & maxValue) !== 0) {
    throw new Error("Invalid address padding");
  }

  return result;
}

export function decodeInjectiveAddress(address: string) {
  const normalized = address.trim().toLowerCase();
  if (address !== address.toLowerCase() && address !== address.toUpperCase()) {
    throw new Error("Mixed-case Bech32 address");
  }
  const separator = normalized.lastIndexOf("1");
  if (separator < 1 || separator + 7 > normalized.length) {
    throw new Error("Incomplete Injective address");
  }
  const hrp = normalized.slice(0, separator);
  if (hrp !== "inj") throw new Error("Only inj1… Cosmos addresses are supported");

  const words = [...normalized.slice(separator + 1)].map((char) => {
    const value = BECH32_CHARS.indexOf(char);
    if (value < 0) throw new Error("Invalid character in Injective address");
    return value;
  });

  if (bech32Polymod([...expandHrp(hrp), ...words]) !== 1) {
    throw new Error("Injective checksum failed");
  }

  const bytes = convertBits(words.slice(0, -6), 5, 8);
  if (bytes.length !== 20) throw new Error("Invalid Injective address length");
  return `0x${bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

export function inspectAddress(value: string): AddressInfo {
  const address = value.trim();
  if (!address) {
    return {
      valid: false,
      converted: false,
      evmAddress: "",
      message: "Address type is detected automatically",
    };
  }
  if (/^0x[0-9a-fA-F]{40}$/.test(address)) {
    return {
      valid: true,
      converted: false,
      evmAddress: address,
      message: "EVM address",
    };
  }
  if (/^[a-zA-Z0-9]+1/.test(address)) {
    try {
      const evmAddress = decodeInjectiveAddress(address);
      return {
        valid: true,
        converted: true,
        evmAddress,
        message: `Converted to ${evmAddress}`,
      };
    } catch (error) {
      return {
        valid: false,
        converted: false,
        evmAddress: "",
        message: error instanceof Error ? error.message : "Invalid address",
      };
    }
  }
  return {
    valid: false,
    converted: false,
    evmAddress: "",
    message: "Enter a 0x… or inj1… address",
  };
}

export function parseUnits(value: string, decimals = 18) {
  const clean = value.trim();
  if (!AMOUNT_PATTERN.test(clean)) {
    throw new Error("Invalid amount");
  }
  const [whole, fraction = ""] = clean.split(".");
  if (fraction.length > decimals) {
    throw new Error("Amounts support up to 18 decimal places");
  }
  return BigInt(whole) * 10n ** BigInt(decimals) +
    BigInt(fraction.padEnd(decimals, "0") || "0");
}

export function formatUnits(value: bigint, precision = 5) {
  const base = 10n ** 18n;
  const whole = value / base;
  const fraction = (value % base)
    .toString()
    .padStart(18, "0")
    .slice(0, precision)
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function shortenAddress(address: string, start = 7, end = 5) {
  return address ? `${address.slice(0, start)}…${address.slice(-end)}` : "—";
}

function encodeWord(value: bigint | string) {
  const hex =
    typeof value === "bigint" ? value.toString(16) : value.replace(/^0x/, "");
  return hex.padStart(64, "0");
}

export function encodeAggregate3Value(calls: { address: string; value: bigint }[]) {
  const offsets = calls.map((_, index) =>
    encodeWord(BigInt(calls.length * 32 + index * 160)),
  );
  const tuples = calls.map(
    (call) =>
      encodeWord(call.address) +
      encodeWord(0n) +
      encodeWord(call.value) +
      encodeWord(128n) +
      encodeWord(0n),
  );

  return `0x${AGGREGATE3_VALUE_SELECTOR}${encodeWord(32n)}${encodeWord(
    BigInt(calls.length),
  )}${offsets.join("")}${tuples.join("")}`;
}

export type BatchPrefill = {
  addressText: string;
  sameAmount: string;
};

/**
 * Reads `?recipients=<list>&amount=<per-recipient INJ>` so a host (INJ Pass
 * AgentOS) can open the app with a batch already filled in. Recipients may be
 * separated by newlines, commas, semicolons or spaces; an amount that is not a
 * plain positive decimal is dropped rather than half-applied.
 */
export function readBatchPrefill(search: string): BatchPrefill | null {
  const params = new URLSearchParams(search);
  const addresses = (params.get("recipients") ?? "")
    .split(/[\s,;]+/)
    .map((address) => address.trim())
    .filter(Boolean);
  const amount = (params.get("amount") ?? "").trim();
  const sameAmount = AMOUNT_PATTERN.test(amount) && Number(amount) > 0 ? amount : "";
  if (!addresses.length && !sameAmount) return null;
  return { addressText: addresses.join("\n"), sameAmount };
}
