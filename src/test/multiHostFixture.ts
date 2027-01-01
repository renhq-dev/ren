interface TestHost {
  cwd: string;
  id: string;
  port: number;
  stop(): Promise<void>;
  archive(id: string): Promise<unknown>;
  previewLinks(): Promise<{ link: string; protectedLink: string }>;
  terminal(): Promise<string>;
}

export interface MultiHostFixture {
  primary: TestHost;
  peer: TestHost;
  restartPeer(): Promise<TestHost>;
  disconnectOrigin(): void;
  wire: {
    address: string;
    pause(): { readonly readableLength: number };
    drop(): void;
    restore(port: number): void;
  };
}
