"use client";

import {
  type ClipboardEvent,
  useEffect,
  useMemo,
  useState,
} from "react";

type Recipient = {
  id: number;
  address: string;
  amount: string;
};

type EthereumProvider = {
  request: (args: {
    method: string;
    params?: unknown[];
  }) => Promise<unknown>;
  on?: (event: string, handler: (...args: unknown[]) => void) => void;
  removeListener?: (
    event: string,
    handler: (...args: unknown[]) => void,
  ) => void;
};

type NetworkKey = "mainnet" | "testnet";
type FlowStep = 1 | 2;
type AmountMode = "same" | "custom";

const NETWORKS = {
  mainnet: {
    label: "Mainnet",
    chainId: "0x6f0",
    chainIdDecimal: 1776,
    rpcUrl: "https://sentry.evm-rpc.injective.network/",
    explorer: "https://blockscout.injective.network",
  },
  testnet: {
    label: "Testnet",
    chainId: "0x59f",
    chainIdDecimal: 1439,
    rpcUrl: "https://k8s.testnet.json-rpc.injective.network/",
    explorer: "https://testnet.blockscout.injective.network",
  },
} as const;

const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const AGGREGATE3_VALUE_SELECTOR = "174dea71";
const BECH32_CHARS = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const INITIAL_ROWS: Recipient[] = [{ id: 1, address: "", amount: "" }];

function getProvider(): EthereumProvider | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { ethereum?: EthereumProvider }).ethereum;
}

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

function decodeInjectiveAddress(address: string) {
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

function inspectAddress(value: string) {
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

function parseUnits(value: string, decimals = 18) {
  const clean = value.trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(clean)) {
    throw new Error("Invalid amount");
  }
  const [whole, fraction = ""] = clean.split(".");
  if (fraction.length > decimals) {
    throw new Error("Amounts support up to 18 decimal places");
  }
  return BigInt(whole) * 10n ** BigInt(decimals) +
    BigInt(fraction.padEnd(decimals, "0") || "0");
}

function formatUnits(value: bigint, precision = 5) {
  const base = 10n ** 18n;
  const whole = value / base;
  const fraction = (value % base)
    .toString()
    .padStart(18, "0")
    .slice(0, precision)
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function shortenAddress(address: string, start = 7, end = 5) {
  return address ? `${address.slice(0, start)}…${address.slice(-end)}` : "—";
}

function encodeWord(value: bigint | string) {
  const hex =
    typeof value === "bigint" ? value.toString(16) : value.replace(/^0x/, "");
  return hex.padStart(64, "0");
}

function encodeAggregate3Value(calls: { address: string; value: bigint }[]) {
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

function errorMessage(error: unknown) {
  if (typeof error === "object" && error && "message" in error) {
    const message = String((error as { message: unknown }).message);
    if (/user rejected|user denied/i.test(message)) {
      return "The wallet request was cancelled";
    }
    if (/insufficient funds/i.test(message)) return "Insufficient wallet balance";
    return message.length > 140 ? `${message.slice(0, 140)}…` : message;
  }
  return "The operation could not be completed. Please try again.";
}

export default function Home() {
  const [recipients, setRecipients] = useState<Recipient[]>(INITIAL_ROWS);
  const [nextId, setNextId] = useState(2);
  const [step, setStep] = useState<FlowStep>(1);
  const [amountMode, setAmountMode] = useState<AmountMode>("same");
  const [sameAmount, setSameAmount] = useState("");
  const [network, setNetwork] = useState<NetworkKey>("mainnet");
  const [account, setAccount] = useState("");
  const [walletChainId, setWalletChainId] = useState("");
  const [balance, setBalance] = useState<bigint | null>(null);
  const [estimatedFee, setEstimatedFee] = useState<bigint | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState<
    "idle" | "connecting" | "estimating" | "signing" | "submitted" | "error"
  >("idle");
  const [notice, setNotice] = useState("");
  const [txHash, setTxHash] = useState("");

  const analyzed = useMemo(
    () =>
      recipients.map((recipient) => ({
        ...recipient,
        addressInfo: inspectAddress(recipient.address),
        amountWei: (() => {
          try {
            const value = parseUnits(
              amountMode === "same" ? sameAmount : recipient.amount,
            );
            return value > 0n ? value : null;
          } catch {
            return null;
          }
        })(),
      })),
    [amountMode, recipients, sameAmount],
  );

  const enteredRecipients = analyzed.filter((recipient) =>
    recipient.address.trim(),
  );
  const validAddressCount = enteredRecipients.filter(
    (recipient) => recipient.addressInfo.valid,
  ).length;
  const allAddressesValid =
    enteredRecipients.length > 0 &&
    enteredRecipients.every((recipient) => recipient.addressInfo.valid);
  const readyRecipients = enteredRecipients.filter(
    (recipient) => recipient.addressInfo.valid && recipient.amountWei,
  );
  const convertedCount = enteredRecipients.filter(
    (recipient) => recipient.addressInfo.converted,
  ).length;
  const totalValue = readyRecipients.reduce(
    (total, recipient) => total + (recipient.amountWei ?? 0n),
    0n,
  );
  const allEnteredRowsValid =
    allAddressesValid && readyRecipients.length === enteredRecipients.length;
  const selectedNetwork = NETWORKS[network];
  const isCorrectNetwork =
    walletChainId.toLowerCase() === selectedNetwork.chainId.toLowerCase();
  const canSend =
    Boolean(account) &&
    step === 2 &&
    isCorrectNetwork &&
    allEnteredRowsValid &&
    confirmed &&
    status !== "signing" &&
    status !== "connecting";

  useEffect(() => {
    const provider = getProvider();
    if (!provider) return;

    const handleAccounts = (...args: unknown[]) => {
      const accounts = (args[0] as string[]) ?? [];
      setAccount(accounts[0] ?? "");
      if (!accounts[0]) {
        setBalance(null);
        setConfirmed(false);
      }
    };
    const handleChain = (...args: unknown[]) => {
      setWalletChainId(String(args[0] ?? ""));
    };

    provider.on?.("accountsChanged", handleAccounts);
    provider.on?.("chainChanged", handleChain);
    Promise.all([
      provider.request({ method: "eth_accounts" }),
      provider.request({ method: "eth_chainId" }),
    ])
      .then(([accounts, chainId]) => {
        setAccount((accounts as string[])[0] ?? "");
        setWalletChainId(String(chainId));
      })
      .catch(() => undefined);

    return () => {
      provider.removeListener?.("accountsChanged", handleAccounts);
      provider.removeListener?.("chainChanged", handleChain);
    };
  }, []);

  useEffect(() => {
    const provider = getProvider();
    if (!provider || !account) return;
    provider
      .request({ method: "eth_getBalance", params: [account, "latest"] })
      .then((result) => setBalance(BigInt(String(result))))
      .catch(() => setBalance(null));
  }, [account, walletChainId, txHash]);

  useEffect(() => {
    setEstimatedFee(null);
    setConfirmed(false);
  }, [amountMode, network, recipients, sameAmount]);

  function updateRecipient(
    id: number,
    field: "address" | "amount",
    value: string,
  ) {
    setRecipients((current) =>
      current.map((recipient) =>
        recipient.id === id ? { ...recipient, [field]: value } : recipient,
      ),
    );
  }

  function addRecipient() {
    setRecipients((current) => [
      ...current,
      { id: nextId, address: "", amount: "" },
    ]);
    setNextId((current) => current + 1);
  }

  function removeRecipient(id: number) {
    setRecipients((current) => {
      if (current.length === 1) return [{ id, address: "", amount: "" }];
      return current.filter((recipient) => recipient.id !== id);
    });
  }

  function pasteAddressLines(
    event: ClipboardEvent<HTMLInputElement>,
    targetId: number,
  ) {
    const pasted = event.clipboardData.getData("text");
    const lines = pasted
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    if (lines.length <= 1) return;
    event.preventDefault();

    const imported = lines.map((line, index) => {
      const [address = ""] = line.split(/[\s,;\t]+/);
      return {
        id: index === 0 ? targetId : nextId + index - 1,
        address,
        amount: "",
      };
    });

    setRecipients((current) => {
      const targetIndex = current.findIndex(
        (recipient) => recipient.id === targetId,
      );
      if (targetIndex < 0) return current;
      return [
        ...current.slice(0, targetIndex),
        ...imported,
        ...current.slice(targetIndex + 1),
      ];
    });
    setNextId((current) => current + lines.length - 1);
    setStatus("idle");
    setNotice(
      `${lines.length} address lines added. Address types were detected automatically.`,
    );
  }

  function continueToAmounts() {
    if (!allAddressesValid) {
      setStatus("error");
      setNotice("Fix invalid recipient addresses before continuing.");
      return;
    }
    setRecipients((current) =>
      current.filter((recipient) => recipient.address.trim()),
    );
    setStep(2);
    setStatus("idle");
    setNotice("");
  }

  function selectAmountMode(mode: AmountMode) {
    setAmountMode(mode);
    if (mode === "custom" && sameAmount) {
      setRecipients((current) =>
        current.map((recipient) => ({
          ...recipient,
          amount: recipient.amount || sameAmount,
        })),
      );
    }
  }

  async function ensureNetwork(target: NetworkKey) {
    const provider = getProvider();
    if (!provider) {
      throw new Error("No EVM wallet detected. Install MetaMask to continue.");
    }
    const targetNetwork = NETWORKS[target];
    try {
      await provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: targetNetwork.chainId }],
      });
    } catch (error) {
      if (
        typeof error === "object" &&
        error &&
        "code" in error &&
        Number((error as { code: unknown }).code) === 4902
      ) {
        await provider.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: targetNetwork.chainId,
              chainName:
                target === "mainnet"
                  ? "Injective EVM"
                  : "Injective EVM Testnet",
              nativeCurrency: {
                name: "Injective",
                symbol: "INJ",
                decimals: 18,
              },
              rpcUrls: [targetNetwork.rpcUrl],
              blockExplorerUrls: [targetNetwork.explorer],
            },
          ],
        });
      } else {
        throw error;
      }
    }
    setWalletChainId(targetNetwork.chainId);
  }

  async function connectWallet() {
    const provider = getProvider();
    if (!provider) {
      setStatus("error");
      setNotice(
        "No EVM wallet detected. Install MetaMask or use a wallet browser.",
      );
      return;
    }
    setStatus("connecting");
    setNotice("");
    try {
      const accounts = (await provider.request({
        method: "eth_requestAccounts",
      })) as string[];
      await ensureNetwork(network);
      setAccount(accounts[0] ?? "");
      setStatus("idle");
    } catch (error) {
      setStatus("error");
      setNotice(errorMessage(error));
    }
  }

  async function changeNetwork(next: NetworkKey) {
    setNetwork(next);
    setEstimatedFee(null);
    setTxHash("");
    if (!account) return;
    try {
      await ensureNetwork(next);
      setNotice("");
      setStatus("idle");
    } catch (error) {
      setStatus("error");
      setNotice(errorMessage(error));
    }
  }

  function buildTransaction() {
    if (!allEnteredRowsValid || readyRecipients.length === 0) {
      throw new Error("Fix every recipient address and amount before continuing");
    }
    const calls = readyRecipients.map((recipient) => ({
      address: recipient.addressInfo.evmAddress,
      value: recipient.amountWei ?? 0n,
    }));
    return {
      from: account,
      to: MULTICALL3,
      value: `0x${totalValue.toString(16)}`,
      data: encodeAggregate3Value(calls),
    };
  }

  async function estimateTransaction() {
    const provider = getProvider();
    if (!provider || !account) {
      await connectWallet();
      return;
    }
    setStatus("estimating");
    setNotice("");
    try {
      await ensureNetwork(network);
      const transaction = buildTransaction();
      const [gas, gasPrice] = await Promise.all([
        provider.request({
          method: "eth_estimateGas",
          params: [transaction],
        }),
        provider.request({ method: "eth_gasPrice" }),
      ]);
      const fee = BigInt(String(gas)) * BigInt(String(gasPrice));
      setEstimatedFee(fee);
      setStatus("idle");
      setNotice("Simulation passed. The transaction is ready for wallet review.");
    } catch (error) {
      setStatus("error");
      setNotice(errorMessage(error));
    }
  }

  async function sendBatch() {
    const provider = getProvider();
    if (!provider) {
      await connectWallet();
      return;
    }
    setStatus("signing");
    setNotice("");
    setTxHash("");
    try {
      await ensureNetwork(network);
      const transaction = buildTransaction();
      const hash = await provider.request({
        method: "eth_sendTransaction",
        params: [transaction],
      });
      setTxHash(String(hash));
      setStatus("submitted");
      setNotice(
        "Batch submitted. Every transfer will execute atomically in one transaction.",
      );
      setConfirmed(false);
    } catch (error) {
      setStatus("error");
      setNotice(errorMessage(error));
    }
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="#top" aria-label="INJ Batch home">
          <span className="brand-mark" aria-hidden="true">
            I/
          </span>
          <span>INJ BATCH</span>
        </a>

        <div className="header-actions">
          <div className="network-switch" aria-label="Select Injective network">
            {(Object.keys(NETWORKS) as NetworkKey[]).map((key) => (
              <button
                key={key}
                className={network === key ? "active" : ""}
                onClick={() => changeNetwork(key)}
                type="button"
              >
                <span className="network-dot" />
                {NETWORKS[key].label}
              </button>
            ))}
          </div>
          <button className="wallet-button" onClick={connectWallet} type="button">
            <span className="wallet-status" data-connected={Boolean(account)} />
            {account ? shortenAddress(account) : "Connect wallet"}
          </button>
        </div>
      </header>

      <section className="hero" id="top">
        <div>
          <p className="eyebrow">INJECTIVE EVM / ATOMIC MULTISEND</p>
          <h1>
            One transaction.
            <br />
            Every recipient.
          </h1>
        </div>
        <div className="hero-note">
          <span className="note-index">01</span>
          <p>
            Paste <b>0x</b> and <b>inj1</b> addresses together.
            <br />
            Every line is detected and labeled instantly.
          </p>
        </div>
      </section>

      <section className="workspace" aria-label="Batch transfer workspace">
        <div className="editor-panel">
          <div className="flow-steps" aria-label="Transfer setup progress">
            <button
              className={step === 1 ? "active" : "complete"}
              onClick={() => setStep(1)}
              type="button"
            >
              <span>01</span>
              <strong>Recipients</strong>
            </button>
            <span className="flow-line" aria-hidden="true" />
            <button
              className={step === 2 ? "active" : ""}
              disabled={!allAddressesValid}
              onClick={() => setStep(2)}
              type="button"
            >
              <span>02</span>
              <strong>Amounts</strong>
            </button>
          </div>

          {step === 1 ? (
            <>
              <div className="section-heading step-heading">
                <div>
                  <p className="section-kicker">STEP 01 / RECIPIENTS</p>
                  <h2>Add recipient addresses</h2>
                </div>
                <div className="heading-actions">
                  <span className="paste-badge">ONE ADDRESS PER LINE</span>
                  <span className="count-badge">
                    {validAddressCount} VALID
                  </span>
                </div>
              </div>

              <div className="paste-guide">
                <span className="paste-guide-mark">⌘V</span>
                <p>
                  Paste a newline-separated list into the field below. Every
                  address becomes its own row and is labeled automatically.
                </p>
              </div>

              <div className="recipient-table address-table">
                <div className="table-labels address-labels" aria-hidden="true">
                  <span># / ADDRESS / AUTO-DETECT</span>
                  <span />
                </div>
                {analyzed.map((recipient, index) => {
                  const hasAddress = Boolean(recipient.address.trim());
                  return (
                    <div
                      className="recipient-row address-only-row"
                      key={recipient.id}
                    >
                      <span className="row-number">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      <div className="address-field">
                        <label htmlFor={`address-${recipient.id}`}>
                          Recipient address {index + 1}
                        </label>
                        <div
                          className={`address-input-shell ${
                            hasAddress
                              ? recipient.addressInfo.valid
                                ? "valid"
                                : "invalid"
                              : ""
                          }`}
                        >
                          <input
                            id={`address-${recipient.id}`}
                            value={recipient.address}
                            onChange={(event) =>
                              updateRecipient(
                                recipient.id,
                                "address",
                                event.target.value,
                              )
                            }
                            onPaste={(event) =>
                              pasteAddressLines(event, recipient.id)
                            }
                            placeholder="Paste 0x… or inj1…"
                            autoComplete="off"
                            spellCheck={false}
                          />
                          <span
                            className="address-tag"
                            title={recipient.addressInfo.message}
                          >
                            {!hasAddress
                              ? "AUTO"
                              : recipient.addressInfo.converted
                                ? "COSMOS"
                                : recipient.addressInfo.valid
                                  ? "EVM"
                                  : "INVALID"}
                          </span>
                        </div>
                      </div>
                      <button
                        className="remove-button"
                        aria-label={`Remove recipient ${index + 1}`}
                        onClick={() => removeRecipient(recipient.id)}
                        type="button"
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>

              <button
                className="add-button"
                onClick={addRecipient}
                type="button"
              >
                <span>＋</span>
                Add recipient
              </button>

              <div className="conversion-note">
                <span className="conversion-symbol">↔</span>
                <div>
                  <strong>Address conversion stays in your browser</strong>
                  <p>
                    Injective `inj1…` and `0x…` addresses are two
                    representations of the same 20-byte account. Hover the
                    COSMOS tag to inspect the converted address.
                  </p>
                </div>
              </div>

              <div className="step-footer">
                <span>
                  {enteredRecipients.length
                    ? `${validAddressCount} of ${enteredRecipients.length} addresses ready`
                    : "Paste at least one recipient address"}
                </span>
                <button
                  type="button"
                  onClick={continueToAmounts}
                  disabled={!allAddressesValid}
                >
                  Continue to amounts
                  <b>→</b>
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="section-heading step-heading">
                <div>
                  <p className="section-kicker">STEP 02 / AMOUNTS</p>
                  <h2>Set transfer amounts</h2>
                </div>
                <button
                  className="back-button"
                  onClick={() => setStep(1)}
                  type="button"
                >
                  ← Edit recipients
                </button>
              </div>

              <div className="amount-mode-grid" role="radiogroup">
                <button
                  className={amountMode === "same" ? "active" : ""}
                  onClick={() => selectAmountMode("same")}
                  role="radio"
                  aria-checked={amountMode === "same"}
                  type="button"
                >
                  <span className="mode-radio" aria-hidden="true" />
                  <strong>Same amount</strong>
                  <small>Every recipient receives one fixed amount.</small>
                </button>
                <button
                  className={amountMode === "custom" ? "active" : ""}
                  onClick={() => selectAmountMode("custom")}
                  role="radio"
                  aria-checked={amountMode === "custom"}
                  type="button"
                >
                  <span className="mode-radio" aria-hidden="true" />
                  <strong>Custom amounts</strong>
                  <small>Set an individual amount for every recipient.</small>
                </button>
              </div>

              {amountMode === "same" ? (
                <div className="same-amount-card">
                  <div>
                    <p>AMOUNT PER RECIPIENT</p>
                    <span>
                      Applied to all {enteredRecipients.length} recipients
                    </span>
                  </div>
                  <label htmlFor="same-amount">Amount per recipient</label>
                  <div className="large-amount-input">
                    <input
                      id="same-amount"
                      inputMode="decimal"
                      value={sameAmount}
                      onChange={(event) =>
                        setSameAmount(
                          event.target.value.replace(/[^\d.]/g, ""),
                        )
                      }
                      placeholder="0.00"
                      autoFocus
                    />
                    <span>INJ</span>
                  </div>
                  <div className="amount-equation">
                    <span>{enteredRecipients.length} recipients</span>
                    <b>×</b>
                    <span>{sameAmount || "0"} INJ each</span>
                    <b>=</b>
                    <strong>{formatUnits(totalValue, 6)} INJ total</strong>
                  </div>
                </div>
              ) : (
                <div className="custom-amounts">
                  <div className="custom-table-labels" aria-hidden="true">
                    <span>RECIPIENT</span>
                    <span>AMOUNT</span>
                  </div>
                  {enteredRecipients.map((recipient, index) => (
                    <div className="custom-amount-row" key={recipient.id}>
                      <span className="row-number">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      <div className="custom-recipient">
                        <code title={recipient.address}>
                          {shortenAddress(recipient.address, 12, 8)}
                        </code>
                        <span>
                          {recipient.addressInfo.converted ? "COSMOS" : "EVM"}
                        </span>
                      </div>
                      <div className="amount-input">
                        <label htmlFor={`amount-${recipient.id}`}>
                          Amount for recipient {index + 1}
                        </label>
                        <input
                          id={`amount-${recipient.id}`}
                          inputMode="decimal"
                          value={recipient.amount}
                          onChange={(event) =>
                            updateRecipient(
                              recipient.id,
                              "amount",
                              event.target.value.replace(/[^\d.]/g, ""),
                            )
                          }
                          placeholder="0.00"
                        />
                        <span>INJ</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="amount-step-note">
                <span>02</span>
                <p>
                  Amounts remain editable until your wallet opens. Review the
                  total and run a simulation before signing.
                </p>
              </div>
            </>
          )}
        </div>

        <aside className="summary-panel">
          <div className="summary-top">
            <p className="section-kicker">TRANSFER PROOF</p>
            <h2>Transfer summary</h2>
            <p className="summary-description">
              {step === 1
                ? "Validate the complete recipient list before assigning amounts."
                : "The official Injective Multicall3 contract executes every transfer atomically: all succeed, or all revert."}
            </p>
          </div>

          <div className="summary-list">
            <div>
              <span>Valid recipients</span>
              <strong>{validAddressCount}</strong>
            </div>
            <div>
              <span>Converted addresses</span>
              <strong>{convertedCount}</strong>
            </div>
            <div>
              <span>Network</span>
              <strong>
                Injective {selectedNetwork.label}
                <small>#{selectedNetwork.chainIdDecimal}</small>
              </strong>
            </div>
            <div>
              <span>Amount method</span>
              <strong>
                {step === 1
                  ? "Not set"
                  : amountMode === "same"
                    ? "Same amount"
                    : "Custom amounts"}
              </strong>
            </div>
          </div>

          <div className="total-card">
            <span>Total transfer value</span>
            {step === 1 ? (
              <strong className="set-later">Set in step 02</strong>
            ) : (
              <>
                <strong>{formatUnits(totalValue, 6)}</strong>
                <em>INJ</em>
              </>
            )}
          </div>

          <div className="balance-row">
            <span>Wallet balance</span>
            <b>{balance === null ? "—" : `${formatUnits(balance, 5)} INJ`}</b>
          </div>
          <div className="balance-row">
            <span>Estimated network fee</span>
            <b>
              {estimatedFee === null
                ? "Not simulated"
                : `≈ ${formatUnits(estimatedFee, 7)} INJ`}
            </b>
          </div>

          <button
            className="simulate-button"
            type="button"
            onClick={estimateTransaction}
            disabled={
              step !== 2 || !allEnteredRowsValid || status === "estimating"
            }
          >
            {status === "estimating"
              ? "Simulating onchain…"
              : "Simulate transaction / Estimate gas"}
          </button>

          {step === 2 && (
            <>
              <label className="confirm-row">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                />
                <span className="check-ui" aria-hidden="true" />
                <span>
                  I reviewed every address and amount and understand that
                  onchain transfers cannot be reversed.
                </span>
              </label>

              <button
                className="send-button"
                disabled={!canSend}
                onClick={sendBatch}
                type="button"
              >
                <span>
                  {status === "signing"
                    ? "Waiting for wallet signature…"
                    : "Send one batch transaction"}
                </span>
                <span className="send-arrow">↗</span>
              </button>
            </>
          )}

          {step === 1 && (
            <p className="action-hint">
              Complete step 01 to unlock amount settings
            </p>
          )}
          {step === 2 && !account && (
            <p className="action-hint">Connect a wallet to simulate and send</p>
          )}
          {account && !isCorrectNetwork && (
            <button
              className="network-warning"
              onClick={() => ensureNetwork(network)}
              type="button"
            >
              Wrong wallet network / Switch now
            </button>
          )}

          {notice && (
            <div className={`notice ${status === "error" ? "error" : ""}`}>
              <span>{status === "error" ? "!" : "✓"}</span>
              <p>{notice}</p>
            </div>
          )}

          {txHash && (
            <a
              className="tx-link"
              href={`${selectedNetwork.explorer}/tx/${txHash}`}
              target="_blank"
              rel="noreferrer"
            >
              View transaction {shortenAddress(txHash, 10, 8)}
              <span>↗</span>
            </a>
          )}

          <div className="contract-footnote">
            <span>CONTRACT</span>
            <a
              href={`${selectedNetwork.explorer}/address/${MULTICALL3}`}
              target="_blank"
              rel="noreferrer"
            >
              {shortenAddress(MULTICALL3, 8, 6)}
            </a>
          </div>
        </aside>
      </section>

      <footer>
        <span>NON-CUSTODIAL / NO PRIVATE KEY STORAGE</span>
        <p>
          INJ BATCH never takes custody. Address parsing and transaction
          construction happen locally; your wallet provides the final signature.
        </p>
        <span>BUILT FOR INJECTIVE EVM</span>
      </footer>
    </main>
  );
}
