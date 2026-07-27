"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  connectInjpass,
  disconnectInjpass,
  getInjpassEip1193,
  isInjpassMiniApp,
  subscribeToInjpassHostSession,
  type Eip1193Provider,
  type InjPassConnection,
} from "@/app/lib/injpass";

type Recipient = {
  id: number;
  address: string;
  amount: string;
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
const ADDRESS_EXAMPLE = [
  "0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
  "inj14au322k9munkmx5wrchz9q30juf5wjgz2cfqku",
  "0x8ba1f109551bD432803012645Ac136ddd64DBA72",
].join("\n");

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
  if (typeof error === "object" && error) {
    const code = "code" in error ? String(error.code) : "";
    if (code === "USER_CANCELLED" || code === "4001") {
      return "The INJ Pass request was cancelled";
    }
    if (code === "POPUP_BLOCKED") {
      return "The INJ Pass authorization popup was blocked";
    }
    if (code === "CONNECTION_TIMEOUT") {
      return "INJ Pass connection timed out. Please try again.";
    }
    if (code === "WALLET_NOT_FOUND") {
      return "No INJ Pass wallet is available for this account";
    }
    const message =
      "message" in error ? String((error as { message: unknown }).message) : "";
    if (/user rejected|user denied/i.test(message)) {
      return "The INJ Pass request was cancelled";
    }
    if (/insufficient funds/i.test(message)) return "Insufficient wallet balance";
    if (message) return message.length > 140 ? `${message.slice(0, 140)}…` : message;
  }
  return "The operation could not be completed. Please try again.";
}

export default function Home() {
  const [recipients, setRecipients] = useState<Recipient[]>(INITIAL_ROWS);
  const [addressText, setAddressText] = useState("");
  const [addressInputFocused, setAddressInputFocused] = useState(false);
  const [step, setStep] = useState<FlowStep>(1);
  const [amountMode, setAmountMode] = useState<AmountMode>("same");
  const [sameAmount, setSameAmount] = useState("");
  const [network, setNetwork] = useState<NetworkKey>("mainnet");
  const [walletProvider, setWalletProvider] =
    useState<Eip1193Provider | null>(null);
  const [account, setAccount] = useState("");
  const [walletName, setWalletName] = useState("");
  const [walletMode, setWalletMode] = useState<"standalone" | "miniapp" | "">(
    "",
  );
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

  const adoptConnection = useCallback((connection: InjPassConnection) => {
    setWalletProvider(connection.provider);
    setAccount(connection.address);
    setWalletName(connection.walletName || "INJ Pass");
    setWalletMode(connection.mode);
    setWalletChainId(`0x${connection.chainId.toString(16)}`);
  }, []);

  useEffect(() => {
    if (!isInjpassMiniApp()) return;
    const provider = getInjpassEip1193();
    return subscribeToInjpassHostSession((session) => {
      if (session.authenticated && session.address && provider) {
        adoptConnection({
          provider,
          address: session.address,
          walletName: session.walletName,
          chainId: session.chainId,
          mode: "miniapp",
        });
        return;
      }
      setAccount("");
      setWalletName("");
      setBalance(null);
      setConfirmed(false);
    });
  }, [adoptConnection]);

  useEffect(() => {
    const provider = walletProvider;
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

    provider.on("accountsChanged", handleAccounts);
    provider.on("chainChanged", handleChain);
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
      provider.removeListener("accountsChanged", handleAccounts);
      provider.removeListener("chainChanged", handleChain);
    };
  }, [walletProvider]);

  useEffect(() => {
    const provider = walletProvider;
    if (!provider || !account) return;
    provider
      .request({ method: "eth_getBalance", params: [account, "latest"] })
      .then((result) => setBalance(BigInt(String(result))))
      .catch(() => setBalance(null));
  }, [account, walletChainId, txHash, walletProvider]);

  function updateRecipient(
    id: number,
    field: "address" | "amount",
    value: string,
  ) {
    setEstimatedFee(null);
    setConfirmed(false);
    setRecipients((current) =>
      current.map((recipient) =>
        recipient.id === id ? { ...recipient, [field]: value } : recipient,
      ),
    );
  }

  function updateAddressList(value: string) {
    setEstimatedFee(null);
    setConfirmed(false);
    setAddressText(value);
    const lines = value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => line.split(/[\s,;\t]+/)[0]);

    setRecipients((current) => {
      if (!lines.length) return INITIAL_ROWS;
      return lines.map((address, index) => {
        const existing =
          current.find((recipient) => recipient.address === address) ??
          current[index];
        return {
          id: index + 1,
          address,
          amount: existing?.amount ?? "",
        };
      });
    });
    setStatus("idle");
    setNotice("");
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
    setEstimatedFee(null);
    setConfirmed(false);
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

  async function ensureNetwork(
    target: NetworkKey,
    provider: Eip1193Provider | null = walletProvider,
  ) {
    if (!provider) {
      throw new Error("Connect INJ Pass to continue.");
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
    const activeChainId = String(
      await provider.request({ method: "eth_chainId" }),
    );
    setWalletChainId(activeChainId);
    if (activeChainId.toLowerCase() !== targetNetwork.chainId.toLowerCase()) {
      throw new Error(
        `INJ Pass is connected to chain ${activeChainId}; expected ${targetNetwork.chainId}.`,
      );
    }
  }

  async function connectWallet(
    target: NetworkKey = network,
  ): Promise<InjPassConnection | null> {
    setStatus("connecting");
    setNotice("");
    try {
      const targetNetwork = NETWORKS[target];
      const connection = await connectInjpass({
        chainId: targetNetwork.chainIdDecimal,
        rpcUrl: targetNetwork.rpcUrl,
      });
      adoptConnection(connection);
      await ensureNetwork(target, connection.provider);
      setStatus("idle");
      setNotice(
        connection.mode === "miniapp"
          ? "Connected to the active INJ Pass host wallet."
          : "INJ Pass connected. Transactions will request passkey approval.",
      );
      return connection;
    } catch (error) {
      setStatus("error");
      setNotice(errorMessage(error));
      return null;
    }
  }

  async function disconnectWallet() {
    setStatus("connecting");
    setNotice("");
    try {
      await disconnectInjpass();
      setWalletProvider(null);
      setAccount("");
      setWalletName("");
      setWalletMode("");
      setWalletChainId("");
      setBalance(null);
      setConfirmed(false);
      setStatus("idle");
      setNotice("INJ Pass disconnected.");
    } catch (error) {
      setStatus("error");
      setNotice(errorMessage(error));
    }
  }

  async function changeNetwork(next: NetworkKey) {
    setNetwork(next);
    setEstimatedFee(null);
    setConfirmed(false);
    setTxHash("");
    if (!account) return;
    try {
      const connection = await connectWallet(next);
      if (!connection) return;
      setNotice("");
      setStatus("idle");
    } catch (error) {
      setStatus("error");
      setNotice(errorMessage(error));
    }
  }

  function buildTransaction(from = account) {
    if (!allEnteredRowsValid || readyRecipients.length === 0) {
      throw new Error("Fix every recipient address and amount before continuing");
    }
    const calls = readyRecipients.map((recipient) => ({
      address: recipient.addressInfo.evmAddress,
      value: recipient.amountWei ?? 0n,
    }));
    return {
      from,
      to: MULTICALL3,
      value: `0x${totalValue.toString(16)}`,
      data: encodeAggregate3Value(calls),
    };
  }

  async function estimateTransaction() {
    let provider = walletProvider;
    let activeAccount = account;
    if (!provider || !activeAccount) {
      const connection = await connectWallet();
      if (!connection) return;
      provider = connection.provider;
      activeAccount = connection.address;
    }
    setStatus("estimating");
    setNotice("");
    try {
      await ensureNetwork(network, provider);
      const transaction = buildTransaction(activeAccount);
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
    let provider = walletProvider;
    let activeAccount = account;
    if (!provider || !activeAccount) {
      const connection = await connectWallet();
      if (!connection) return;
      provider = connection.provider;
      activeAccount = connection.address;
    }
    setStatus("signing");
    setNotice("");
    setTxHash("");
    try {
      await ensureNetwork(network, provider);
      const transaction = buildTransaction(activeAccount);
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
          <button
            className="wallet-button"
            onClick={account ? disconnectWallet : () => connectWallet()}
            type="button"
            title={account ? "Disconnect INJ Pass" : "Connect INJ Pass"}
          >
            <span className="wallet-status" data-connected={Boolean(account)} />
            {account ? `INJ Pass · ${shortenAddress(account)}` : "Connect INJ Pass"}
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
                  Paste or type a newline-separated list below. The three-line
                  example disappears as soon as the field is active.
                </p>
              </div>

              <div className="address-textarea-block">
                <label htmlFor="recipient-addresses">
                  <span>RECIPIENT ADDRESSES</span>
                  <small>ONE ADDRESS PER LINE</small>
                </label>
                <textarea
                  id="recipient-addresses"
                  value={addressText}
                  onChange={(event) => updateAddressList(event.target.value)}
                  onFocus={() => setAddressInputFocused(true)}
                  onBlur={() => setAddressInputFocused(false)}
                  placeholder={addressInputFocused ? "" : ADDRESS_EXAMPLE}
                  rows={8}
                  spellCheck={false}
                  autoComplete="off"
                  aria-describedby="recipient-address-help"
                />
                <div className="textarea-footer" id="recipient-address-help">
                  <span>EVM 0x… + Injective Cosmos inj1…</span>
                  <strong>{enteredRecipients.length} ADDRESSES</strong>
                </div>
              </div>

              {enteredRecipients.length > 0 && (
                <div className="detected-addresses">
                  <div className="detected-heading">
                    <span>DETECTED RECIPIENTS</span>
                    <strong>
                      {validAddressCount}/{enteredRecipients.length} VALID
                    </strong>
                  </div>
                  {enteredRecipients.map((recipient, index) => (
                    <div className="detected-row" key={recipient.id}>
                      <span className="row-number">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      <code title={recipient.address}>
                        {shortenAddress(recipient.address, 16, 10)}
                      </code>
                      {recipient.addressInfo.converted && (
                        <code
                          className="converted-address"
                          title={recipient.addressInfo.evmAddress}
                        >
                          →{" "}
                          {shortenAddress(
                            recipient.addressInfo.evmAddress,
                            8,
                            6,
                          )}
                        </code>
                      )}
                      <span
                        className={`detected-type ${
                          recipient.addressInfo.valid
                            ? recipient.addressInfo.converted
                              ? "cosmos"
                              : "evm"
                            : "invalid"
                        }`}
                        title={recipient.addressInfo.message}
                      >
                        {recipient.addressInfo.valid
                          ? recipient.addressInfo.converted
                            ? "COSMOS"
                            : "EVM"
                          : "INVALID"}
                      </span>
                    </div>
                  ))}
                </div>
              )}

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
                      onChange={(event) => {
                        setEstimatedFee(null);
                        setConfirmed(false);
                        setSameAmount(
                          event.target.value.replace(/[^\d.]/g, ""),
                        );
                      }}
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
            <span>{walletName || "INJ Pass"} balance</span>
            <b>{balance === null ? "—" : `${formatUnits(balance, 5)} INJ`}</b>
          </div>
          {account && (
            <div className="balance-row">
              <span>Connection</span>
              <b>{walletMode === "miniapp" ? "INJ Pass host" : "INJ Pass secure popup"}</b>
            </div>
          )}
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
            <p className="action-hint">Connect INJ Pass to simulate and send</p>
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
          construction happen locally; INJ Pass provides the final passkey-secured signature.
        </p>
        <span>BUILT FOR INJECTIVE EVM</span>
      </footer>
    </main>
  );
}
