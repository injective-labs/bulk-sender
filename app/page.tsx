"use client";

import { useEffect, useMemo, useState } from "react";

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

const NETWORKS = {
  mainnet: {
    label: "主网",
    chainId: "0x6f0",
    chainIdDecimal: 1776,
    rpcUrl: "https://sentry.evm-rpc.injective.network/",
    explorer: "https://blockscout.injective.network",
  },
  testnet: {
    label: "测试网",
    chainId: "0x59f",
    chainIdDecimal: 1439,
    rpcUrl: "https://k8s.testnet.json-rpc.injective.network/",
    explorer: "https://testnet.blockscout.injective.network",
  },
} as const;

const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const AGGREGATE3_VALUE_SELECTOR = "174dea71";
const BECH32_CHARS = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const INITIAL_ROWS: Recipient[] = [
  { id: 1, address: "", amount: "" },
  { id: 2, address: "", amount: "" },
  { id: 3, address: "", amount: "" },
];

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
    if (value < 0 || value >>> fromBits !== 0) throw new Error("地址编码无效");
    accumulator = (accumulator << fromBits) | value;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      result.push((accumulator >>> bits) & maxValue);
    }
  }

  if (bits >= fromBits || ((accumulator << (toBits - bits)) & maxValue) !== 0) {
    throw new Error("地址填充位无效");
  }

  return result;
}

function decodeInjectiveAddress(address: string) {
  const normalized = address.trim().toLowerCase();
  if (address !== address.toLowerCase() && address !== address.toUpperCase()) {
    throw new Error("地址不能混用大小写");
  }
  const separator = normalized.lastIndexOf("1");
  if (separator < 1 || separator + 7 > normalized.length) {
    throw new Error("Injective 地址格式不完整");
  }
  const hrp = normalized.slice(0, separator);
  if (hrp !== "inj") throw new Error("仅支持 inj1… 格式的 Cosmos 地址");

  const words = [...normalized.slice(separator + 1)].map((char) => {
    const value = BECH32_CHARS.indexOf(char);
    if (value < 0) throw new Error("Injective 地址包含无效字符");
    return value;
  });

  if (bech32Polymod([...expandHrp(hrp), ...words]) !== 1) {
    throw new Error("Injective 地址校验失败");
  }

  const bytes = convertBits(words.slice(0, -6), 5, 8);
  if (bytes.length !== 20) throw new Error("Injective 地址长度无效");
  return `0x${bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function inspectAddress(value: string) {
  const address = value.trim();
  if (!address) {
    return {
      valid: false,
      converted: false,
      evmAddress: "",
      message: "等待输入",
    };
  }
  if (/^0x[0-9a-fA-F]{40}$/.test(address)) {
    return {
      valid: true,
      converted: false,
      evmAddress: address,
      message: "EVM 地址",
    };
  }
  if (/^[a-zA-Z0-9]+1/.test(address)) {
    try {
      const evmAddress = decodeInjectiveAddress(address);
      return {
        valid: true,
        converted: true,
        evmAddress,
        message: "INJ COSMOS → EVM",
      };
    } catch (error) {
      return {
        valid: false,
        converted: false,
        evmAddress: "",
        message: error instanceof Error ? error.message : "地址无效",
      };
    }
  }
  return {
    valid: false,
    converted: false,
    evmAddress: "",
    message: "请输入 0x… 或 inj1… 地址",
  };
}

function parseUnits(value: string, decimals = 18) {
  const clean = value.trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(clean)) {
    throw new Error("金额格式无效");
  }
  const [whole, fraction = ""] = clean.split(".");
  if (fraction.length > decimals) throw new Error("金额最多支持 18 位小数");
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
    if (/user rejected|user denied/i.test(message)) return "你已取消钱包请求";
    if (/insufficient funds/i.test(message)) return "钱包余额不足";
    return message.length > 140 ? `${message.slice(0, 140)}…` : message;
  }
  return "操作未完成，请稍后重试";
}

export default function Home() {
  const [recipients, setRecipients] = useState<Recipient[]>(INITIAL_ROWS);
  const [nextId, setNextId] = useState(4);
  const [network, setNetwork] = useState<NetworkKey>("mainnet");
  const [account, setAccount] = useState("");
  const [walletChainId, setWalletChainId] = useState("");
  const [balance, setBalance] = useState<bigint | null>(null);
  const [estimatedFee, setEstimatedFee] = useState<bigint | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState("");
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
            const value = parseUnits(recipient.amount);
            return value > 0n ? value : null;
          } catch {
            return null;
          }
        })(),
      })),
    [recipients],
  );

  const readyRecipients = analyzed.filter(
    (recipient) => recipient.addressInfo.valid && recipient.amountWei,
  );
  const convertedCount = analyzed.filter(
    (recipient) => recipient.addressInfo.converted,
  ).length;
  const totalValue = readyRecipients.reduce(
    (total, recipient) => total + (recipient.amountWei ?? 0n),
    0n,
  );
  const hasPartialInput = analyzed.some(
    (recipient) => recipient.address.trim() || recipient.amount.trim(),
  );
  const allEnteredRowsValid =
    hasPartialInput &&
    analyzed
      .filter((recipient) => recipient.address.trim() || recipient.amount.trim())
      .every(
        (recipient) => recipient.addressInfo.valid && recipient.amountWei,
      );
  const selectedNetwork = NETWORKS[network];
  const isCorrectNetwork =
    walletChainId.toLowerCase() === selectedNetwork.chainId.toLowerCase();
  const canSend =
    Boolean(account) &&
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
  }, [recipients, network]);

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

  async function ensureNetwork(target: NetworkKey) {
    const provider = getProvider();
    if (!provider) throw new Error("未检测到 EVM 钱包，请先安装 MetaMask");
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
      setNotice("未检测到 EVM 钱包，请安装 MetaMask 或使用钱包内置浏览器");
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
      throw new Error("请先修正收款地址或金额");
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
      setNotice("链上模拟通过，可以安全进入钱包确认");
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
      setNotice("批量交易已广播，所有转账将在同一笔交易中原子执行");
      setConfirmed(false);
    } catch (error) {
      setStatus("error");
      setNotice(errorMessage(error));
    }
  }

  function importBulk() {
    const parsed = bulkText
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line, index) => {
        const [address = "", amount = ""] = line.split(/[\s,;，；\t]+/);
        return { id: nextId + index, address, amount };
      });
    if (!parsed.length) {
      setNotice("请粘贴至少一行“地址, 金额”");
      setStatus("error");
      return;
    }
    setRecipients(parsed);
    setNextId(nextId + parsed.length);
    setBulkOpen(false);
    setBulkText("");
    setStatus("idle");
    setNotice(`已导入 ${parsed.length} 个收款条目`);
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="#top" aria-label="INJ Batch 首页">
          <span className="brand-mark" aria-hidden="true">
            I/
          </span>
          <span>INJ BATCH</span>
        </a>

        <div className="header-actions">
          <div className="network-switch" aria-label="选择 Injective 网络">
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
            {account ? shortenAddress(account) : "连接钱包"}
          </button>
        </div>
      </header>

      <section className="hero" id="top">
        <div>
          <p className="eyebrow">INJECTIVE EVM · ATOMIC MULTISEND</p>
          <h1>
            一笔，
            <br />
            发给所有人。
          </h1>
        </div>
        <div className="hero-note">
          <span className="note-index">01</span>
          <p>
            支持 <b>0x</b> 与 <b>inj1</b> 地址混合输入。
            <br />
            Cosmos 地址会被本地转换并清晰标记。
          </p>
        </div>
      </section>

      <section className="workspace" aria-label="批量转账工作区">
        <div className="editor-panel">
          <div className="section-heading">
            <div>
              <p className="section-kicker">RECIPIENT MANIFEST</p>
              <h2>收款清单</h2>
            </div>
            <div className="heading-actions">
              <button
                className="text-button"
                onClick={() => setBulkOpen((current) => !current)}
                type="button"
              >
                {bulkOpen ? "收起粘贴区" : "批量粘贴"}
              </button>
              <span className="count-badge">{readyRecipients.length} 有效</span>
            </div>
          </div>

          {bulkOpen && (
            <div className="bulk-box">
              <div className="bulk-copy">
                <div>
                  <strong>快速导入</strong>
                  <span>每行一个地址与金额，以逗号或空格分隔</span>
                </div>
                <code>inj1… , 12.5</code>
              </div>
              <textarea
                aria-label="批量粘贴地址与金额"
                value={bulkText}
                onChange={(event) => setBulkText(event.target.value)}
                placeholder={
                  "inj1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx, 2.5\n0x0000000000000000000000000000000000000000, 1"
                }
                rows={5}
              />
              <div className="bulk-actions">
                <span>将替换当前清单</span>
                <button type="button" onClick={importBulk}>
                  解析并导入
                </button>
              </div>
            </div>
          )}

          <div className="recipient-table">
            <div className="table-labels" aria-hidden="true">
              <span># / 收款地址</span>
              <span>金额</span>
              <span />
            </div>
            {analyzed.map((recipient, index) => {
              const hasAddress = Boolean(recipient.address.trim());
              return (
                <div className="recipient-row" key={recipient.id}>
                  <span className="row-number">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <div className="address-field">
                    <label htmlFor={`address-${recipient.id}`}>
                      收款地址 {index + 1}
                    </label>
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
                      placeholder="0x… 或 inj1…"
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <div
                      className={`address-meta ${
                        hasAddress
                          ? recipient.addressInfo.valid
                            ? "valid"
                            : "invalid"
                          : ""
                      }`}
                    >
                      <span>
                        {hasAddress && recipient.addressInfo.valid ? "✓" : "·"}
                      </span>
                      {recipient.addressInfo.message}
                      {recipient.addressInfo.converted && (
                        <code>
                          {shortenAddress(
                            recipient.addressInfo.evmAddress,
                            10,
                            7,
                          )}
                        </code>
                      )}
                    </div>
                  </div>
                  <div className="amount-field">
                    <label htmlFor={`amount-${recipient.id}`}>金额</label>
                    <div className="amount-input">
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
                  <button
                    className="remove-button"
                    aria-label={`删除收款条目 ${index + 1}`}
                    onClick={() => removeRecipient(recipient.id)}
                    type="button"
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>

          <button className="add-button" onClick={addRecipient} type="button">
            <span>＋</span>
            添加收款地址
          </button>

          <div className="conversion-note">
            <span className="conversion-symbol">↔</span>
            <div>
              <strong>地址转换只发生在你的浏览器里</strong>
              <p>
                `inj1…` 与 `0x…` 在 Injective 上是一对一表示；原始地址和转换结果都会保留展示。
              </p>
            </div>
          </div>
        </div>

        <aside className="summary-panel">
          <div className="summary-top">
            <p className="section-kicker">TRANSFER PROOF</p>
            <h2>发送摘要</h2>
            <p className="summary-description">
              交易通过 Injective 官方 Multicall3 合约原子执行：全部成功，或全部回滚。
            </p>
          </div>

          <div className="summary-list">
            <div>
              <span>有效地址</span>
              <strong>{readyRecipients.length}</strong>
            </div>
            <div>
              <span>已转换地址</span>
              <strong>{convertedCount}</strong>
            </div>
            <div>
              <span>网络</span>
              <strong>
                Injective {selectedNetwork.label}
                <small>#{selectedNetwork.chainIdDecimal}</small>
              </strong>
            </div>
          </div>

          <div className="total-card">
            <span>本次发送总额</span>
            <strong>{formatUnits(totalValue, 6)}</strong>
            <em>INJ</em>
          </div>

          <div className="balance-row">
            <span>钱包余额</span>
            <b>{balance === null ? "—" : `${formatUnits(balance, 5)} INJ`}</b>
          </div>
          <div className="balance-row">
            <span>预估网络费</span>
            <b>
              {estimatedFee === null
                ? "尚未模拟"
                : `≈ ${formatUnits(estimatedFee, 7)} INJ`}
            </b>
          </div>

          <button
            className="simulate-button"
            type="button"
            onClick={estimateTransaction}
            disabled={!allEnteredRowsValid || status === "estimating"}
          >
            {status === "estimating" ? "链上模拟中…" : "模拟交易 · 预估 Gas"}
          </button>

          <label className="confirm-row">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            <span className="check-ui" aria-hidden="true" />
            <span>我已复核所有地址与金额，了解链上转账不可撤回。</span>
          </label>

          <button
            className="send-button"
            disabled={!canSend}
            onClick={sendBatch}
            type="button"
          >
            <span>
              {status === "signing" ? "等待钱包签名…" : "一笔批量发送"}
            </span>
            <span className="send-arrow">↗</span>
          </button>

          {!account && (
            <p className="action-hint">连接钱包后即可模拟并发送</p>
          )}
          {account && !isCorrectNetwork && (
            <button
              className="network-warning"
              onClick={() => ensureNetwork(network)}
              type="button"
            >
              钱包网络不一致 · 点击切换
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
              查看交易 {shortenAddress(txHash, 10, 8)}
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
          INJ BATCH 不托管资产。地址解析与交易构建均在本地完成，最终由你的钱包签名。
        </p>
        <span>BUILT FOR INJECTIVE EVM</span>
      </footer>
    </main>
  );
}
