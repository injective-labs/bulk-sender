# INJ BATCH

Injective EVM 原生 INJ 批量发送器。一次钱包签名即可向多个地址原子发送，
支持 `0x…` 与 `inj1…` 地址混合输入。

## 核心能力

- 自动验证并将 Injective Bech32 (`inj1…`) 地址转换为 20 字节 EVM 地址
- 原始 Cosmos 地址和转换结果同时展示并标记
- 通过 Injective 官方部署的 Multicall3 `aggregate3Value` 一笔批量发送
- Mainnet（Chain ID `1776`）与 Testnet（Chain ID `1439`）切换
- 钱包连接、网络添加/切换、余额读取、Gas 模拟与区块浏览器链接
- 非托管：不接触私钥，地址解析与交易构建都在浏览器本地完成

## 运行

```bash
npm install
npm run dev
```

## 安全说明

当前版本仅发送 Injective EVM 原生 INJ。所有子转账原子执行：任一收款目标拒绝
接收，整笔交易会回滚。普通 Cosmos Hub `cosmos1…` 地址不会被直接转换，因为其
地址派生方式不同；只有 Injective 的 `inj1…` 地址与 EVM 地址是一对一映射。

网络参数与 Multicall3 地址来自
[Injective EVM Network Information](https://docs.injective.network/developers-evm/network-information)
和 [Injective FAQ](https://docs.injective.network/faq)。
