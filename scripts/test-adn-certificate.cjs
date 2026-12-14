const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../extension/background.js"), "utf8");
async function main() {
  const endpoint = "https://adn.nfse.gov.br/contribuintes/DFe/0";
  let fetchResponse;
  let listener;
  const chrome = {
    runtime: {
      id: "test-id",
      getURL: name => "chrome-extension://test-id/" + name,
      onMessage: { addListener: callback => { listener = callback; } }
    }
  };
  vm.runInNewContext(source, {
    chrome, AbortController, TypeError, setTimeout, clearTimeout,
    fetch: async (url, options) => {
      assert.equal(url, endpoint);
      assert.equal(options.redirect, "error");
      if (fetchResponse instanceof Error) throw fetchResponse;
      return fetchResponse;
    }
  });
  const sender = { id: chrome.runtime.id, url: chrome.runtime.getURL("certificate-status.html") };
  assert.equal(listener({ type: "NFSE_TEST_ADN" }, { ...sender, url: "https://example.test" }, () => {
    assert.fail("Unexpected response to an untrusted tab");
  }), undefined);
  const check = async (status, data, error) => {
    fetchResponse = { status, ok: status >= 200 && status < 300, json: async () => {
      if (data === undefined) throw new SyntaxError("Not JSON");
      return data;
    } };
    const result = await new Promise(resolve => {
      assert.equal(listener({ type: "NFSE_TEST_ADN" }, sender, resolve), true);
    });
    assert.equal(result.ok, !error, result.error);
    if (error) assert.match(result.error, error);
    else assert.equal(result.status, status);
  };
  await check(200, { LoteDFe: [] });
  await check(404, { Erros: [{ Codigo: "E2220" }] });
  await check(404, undefined, /HTTP 404/);
  await check(404, { Erros: [{ Codigo: "E2230" }] }, /E2230/);
  await check(404, { Erros: [{ Codigo: "E2220" }, { Codigo: "E2213" }] }, /HTTP 404/);
  await check(400, { Erros: [{ Codigo: "E2213" }] }, /expirou.*E2213/);
  await check(403, { Erros: [{ Codigo: "E2220" }] }, /não autorizou/);
  await check(503, undefined, /HTTP 503/);
  await check(200, { LoteDFe: [], Erros: [{ Codigo: "E2210" }] }, /E2210/);
  await check(200, { status: "ok" }, /resposta válida/);
  console.log("OK: certificate probe accepts only recognized ADN responses.");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
