"use client";

import {
  InjPassConnector,
  InjPassMiniAppConnector,
  type Eip1193Provider,
  type InjPassMiniAppSession,
} from "@injpass/cli";

export type { Eip1193Provider } from "@injpass/cli";

export type InjPassNetwork = {
  chainId: number;
  rpcUrl: string;
};

export type InjPassConnection = {
  provider: Eip1193Provider;
  address: string;
  walletName?: string;
  chainId: number;
  mode: "standalone" | "miniapp";
};

let standaloneConnector: InjPassConnector | null = null;
let standaloneProvider: Eip1193Provider | null = null;
let standaloneNetwork: InjPassNetwork | null = null;
let standaloneWallet: Omit<InjPassConnection, "provider" | "mode"> | null =
  null;
let standaloneConnectPromise: Promise<InjPassConnection> | null = null;
let miniAppConnector: InjPassMiniAppConnector | null = null;

function getEmbedUrl(): string {
  return (
    process.env.NEXT_PUBLIC_INJPASS_EMBED_URL ||
    "https://www.injpass.com/embed"
  );
}

function getMiniAppConnector(): InjPassMiniAppConnector | null {
  if (typeof window === "undefined" || !InjPassMiniAppConnector.isEmbedded()) {
    return null;
  }
  miniAppConnector ??= new InjPassMiniAppConnector();
  return miniAppConnector;
}

function isAuthenticatedSession(
  session: InjPassMiniAppSession,
): session is InjPassMiniAppSession & { authenticated: true; address: string } {
  return (
    session.authenticated &&
    typeof session.address === "string" &&
    session.address.length > 0
  );
}

async function connectMiniApp(
  requestLogin: boolean,
): Promise<InjPassConnection> {
  const connector = getMiniAppConnector();
  if (!connector) throw new Error("INJ Pass mini-app host is unavailable.");

  const existing = await connector.connect();
  if (existing) {
    return { ...existing, mode: "miniapp" };
  }
  if (!requestLogin) {
    throw new Error("INJ Pass host session is not connected.");
  }

  await connector.requestLogin();
  const current = connector.getSession();
  if (current && isAuthenticatedSession(current)) {
    return {
      provider: connector.getEthereumProvider(),
      address: current.address,
      walletName: current.walletName,
      chainId: current.chainId,
      mode: "miniapp",
    };
  }

  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      unsubscribe();
      reject(new Error("INJ Pass login was not completed."));
    }, 180_000);
    const unsubscribe = connector.onSession((session) => {
      if (!isAuthenticatedSession(session)) return;
      window.clearTimeout(timeout);
      unsubscribe();
      resolve({
        provider: connector.getEthereumProvider(),
        address: session.address,
        walletName: session.walletName,
        chainId: session.chainId,
        mode: "miniapp",
      });
    });
  });
}

function sameNetwork(left: InjPassNetwork | null, right: InjPassNetwork) {
  return left?.chainId === right.chainId && left.rpcUrl === right.rpcUrl;
}

function clearStandaloneConnection(connector?: InjPassConnector) {
  if (connector && standaloneConnector !== connector) return;
  standaloneConnector = null;
  standaloneProvider = null;
  standaloneNetwork = null;
  standaloneWallet = null;
  standaloneConnectPromise = null;
}

async function connectStandalone(
  network: InjPassNetwork,
): Promise<InjPassConnection> {
  if (
    standaloneConnector &&
    standaloneProvider &&
    standaloneWallet &&
    sameNetwork(standaloneNetwork, network)
  ) {
    return {
      provider: standaloneProvider,
      ...standaloneWallet,
      mode: "standalone",
    };
  }
  if (standaloneConnectPromise && sameNetwork(standaloneNetwork, network)) {
    return standaloneConnectPromise;
  }

  if (standaloneConnector) {
    const previous = standaloneConnector;
    clearStandaloneConnection(previous);
    previous.disconnect();
  }

  const connector = new InjPassConnector({
    embedUrl: getEmbedUrl(),
    rpcUrl: network.rpcUrl,
    chainId: network.chainId,
    mode: "floating",
    autoHide: false,
  });
  standaloneConnector = connector;
  standaloneNetwork = network;

  connector.onDisconnect(() => clearStandaloneConnection(connector));

  const pending = (async () => {
    const wallet = await connector.connect();
    if (standaloneConnector !== connector) {
      throw new Error("INJ Pass network changed while connecting.");
    }
    const provider = connector.getEthereumProvider();
    standaloneProvider = provider;
    standaloneWallet = {
      address: wallet.address,
      walletName: wallet.walletName,
      chainId: network.chainId,
    };
    return {
      provider,
      ...standaloneWallet,
      mode: "standalone" as const,
    };
  })();
  standaloneConnectPromise = pending;

  try {
    return await pending;
  } catch (error) {
    clearStandaloneConnection(connector);
    connector.disconnect();
    throw error;
  }
}

export function isInjpassMiniApp(): boolean {
  return (
    typeof window !== "undefined" && InjPassMiniAppConnector.isEmbedded()
  );
}

export function getInjpassEip1193(): Eip1193Provider | null {
  return getMiniAppConnector()?.getEthereumProvider() || standaloneProvider;
}

export function subscribeToInjpassHostSession(
  listener: (session: InjPassMiniAppSession) => void,
): () => void {
  return getMiniAppConnector()?.onSession(listener) || (() => undefined);
}

export async function connectInjpass(
  network: InjPassNetwork,
  options: { requestLogin?: boolean } = {},
): Promise<InjPassConnection> {
  if (isInjpassMiniApp()) {
    return connectMiniApp(options.requestLogin !== false);
  }
  return connectStandalone(network);
}

export async function disconnectInjpass(): Promise<void> {
  if (isInjpassMiniApp()) {
    await getMiniAppConnector()?.requestLogout();
    return;
  }
  const connector = standaloneConnector;
  clearStandaloneConnection(connector || undefined);
  connector?.disconnect();
}
