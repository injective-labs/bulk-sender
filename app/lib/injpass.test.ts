import { beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
  embedded: false,
  standaloneInstances: [] as Array<{
    config: { chainId?: number; rpcUrl?: string };
    disconnect: ReturnType<typeof vi.fn>;
    provider: {
      isInjPass: boolean;
      isMetaMask: boolean;
      request: ReturnType<typeof vi.fn>;
      on: ReturnType<typeof vi.fn>;
      removeListener: ReturnType<typeof vi.fn>;
    };
  }>,
  miniSession: {
    authenticated: false,
    address: null as string | null,
    chainId: 1439,
  },
  miniListeners: [] as Array<(session: {
    authenticated: boolean;
    address: string | null;
    walletName?: string;
    chainId: number;
  }) => void>,
  miniRequestLogin: vi.fn(),
  miniProvider: {
    isInjPass: true,
    isMetaMask: false,
    request: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
  },
}));

vi.mock("@injpass/cli", () => {
  class InjPassConnector {
    config: { chainId?: number; rpcUrl?: string };
    disconnect = vi.fn();
    provider = {
      isInjPass: true,
      isMetaMask: false,
      request: vi.fn(),
      on: vi.fn(),
      removeListener: vi.fn(),
    };

    constructor(config: { chainId?: number; rpcUrl?: string }) {
      this.config = config;
      sdk.standaloneInstances.push(this);
    }

    onDisconnect() {
      return () => undefined;
    }

    async connect() {
      return {
        address: "0x1111111111111111111111111111111111111111",
        walletName: "INJ Pass test wallet",
      };
    }

    getEthereumProvider() {
      return this.provider;
    }
  }

  class InjPassMiniAppConnector {
    static isEmbedded() {
      return sdk.embedded;
    }

    getEthereumProvider() {
      return sdk.miniProvider;
    }

    getSession() {
      return sdk.miniSession;
    }

    async connect() {
      if (!sdk.miniSession.authenticated || !sdk.miniSession.address) return null;
      return {
        provider: sdk.miniProvider,
        address: sdk.miniSession.address,
        chainId: sdk.miniSession.chainId,
      };
    }

    async requestLogin() {
      sdk.miniRequestLogin();
    }

    async requestLogout() {}

    onSession(listener: (typeof sdk.miniListeners)[number]) {
      sdk.miniListeners.push(listener);
      return () => {
        sdk.miniListeners = sdk.miniListeners.filter((item) => item !== listener);
      };
    }
  }

  return { InjPassConnector, InjPassMiniAppConnector };
});

describe("INJ Pass provider boundary", () => {
  beforeEach(() => {
    vi.resetModules();
    sdk.embedded = false;
    sdk.standaloneInstances = [];
    sdk.miniSession = { authenticated: false, address: null, chainId: 1439 };
    sdk.miniListeners = [];
    sdk.miniRequestLogin.mockReset();
    Object.defineProperty(window, "ethereum", {
      configurable: true,
      value: { isMetaMask: true, request: vi.fn() },
    });
  });

  it("connects with the requested Injective network without using MetaMask", async () => {
    const { connectInjpass } = await import("@/app/lib/injpass");

    const connection = await connectInjpass({
      chainId: 1439,
      rpcUrl: "https://testnet.example/",
    });

    expect(connection).toMatchObject({
      address: "0x1111111111111111111111111111111111111111",
      chainId: 1439,
      mode: "standalone",
    });
    expect(sdk.standaloneInstances[0]?.config).toMatchObject({
      chainId: 1439,
      rpcUrl: "https://testnet.example/",
    });
    expect(
      (window as unknown as { ethereum: { request: ReturnType<typeof vi.fn> } })
        .ethereum.request,
    ).not.toHaveBeenCalled();
  });

  it("recreates the standalone provider when mainnet/testnet changes", async () => {
    const { connectInjpass } = await import("@/app/lib/injpass");

    await connectInjpass({ chainId: 1776, rpcUrl: "https://mainnet.example/" });
    await connectInjpass({ chainId: 1439, rpcUrl: "https://testnet.example/" });

    expect(sdk.standaloneInstances).toHaveLength(2);
    expect(sdk.standaloneInstances[0]?.disconnect).toHaveBeenCalledOnce();
    expect(sdk.standaloneInstances[1]?.config.chainId).toBe(1439);
  });

  it("adopts the authenticated INJ Pass host session in mini-app mode", async () => {
    sdk.embedded = true;
    const { connectInjpass } = await import("@/app/lib/injpass");
    const pending = connectInjpass({
      chainId: 1439,
      rpcUrl: "https://testnet.example/",
    });
    await vi.waitFor(() => expect(sdk.miniRequestLogin).toHaveBeenCalledOnce());

    sdk.miniSession = {
      authenticated: true,
      address: "0x2222222222222222222222222222222222222222",
      chainId: 1439,
    };
    sdk.miniListeners.forEach((listener) => listener(sdk.miniSession));

    await expect(pending).resolves.toMatchObject({
      provider: sdk.miniProvider,
      address: "0x2222222222222222222222222222222222222222",
      mode: "miniapp",
    });
    expect(sdk.standaloneInstances).toHaveLength(0);
    expect(
      (window as unknown as { ethereum: { request: ReturnType<typeof vi.fn> } })
        .ethereum.request,
    ).not.toHaveBeenCalled();
  });
});
