import assert from "node:assert/strict";
import test from "node:test";

test("renders the Injective batch sender", async () => {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  const response = await worker.fetch(
    new Request("http://localhost/", {
      headers: { accept: "text/html" },
    }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );

  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<title>INJ BATCH/);
  assert.match(html, /One transaction/);
  assert.match(html, /Every recipient/);
  assert.match(html, /STEP 01 \/ RECIPIENTS/);
  assert.match(html, /Continue to amounts/);
  assert.match(html, /Connect INJ Pass/);
  assert.match(html, /0x71C7656EC7ab88b098defB751B7401B5f6d8976F/);
  assert.equal((html.match(/<textarea/g) ?? []).length, 1);
  assert.match(html, /Injective EVM/);
  assert.doesNotMatch(html, /[\u3400-\u9fff]/);
  assert.doesNotMatch(html, /codex-preview/);
  assert.doesNotMatch(html, /react-loading-skeleton/);
  assert.doesNotMatch(html, /Connect wallet/);
});
