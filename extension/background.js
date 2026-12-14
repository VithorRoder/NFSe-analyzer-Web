const SITE_URL = "https://nfseanalyzer.vercel.app/";
const ADN_TEST_URL = "https://adn.nfse.gov.br/contribuintes/DFe/0";

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message?.type === "NFSE_TEST_ADN") {
    if (sender.url !== chrome.runtime.getURL("certificate-status.html")) return;
    testAdnConnection()
      .then(result => sendResponse({ ok: true, ...result }))
      .catch(error => sendResponse({ ok: false, error: error.message || "Falha na conexão com o ADN." }));
    return true;
  }
  if (message?.type === "NFSE_ADN_BATCH") {
    if (sender.tab?.url?.startsWith(SITE_URL) !== true) {
      sendResponse({ ok: false, error: "Solicitação fora do NFSe Analyzer." });
      return;
    }
    getAdnBatch(message.nsu)
      .then(result => sendResponse({ ok: true, ...result }))
      .catch(error => sendResponse({ ok: false, error: error.message || "Falha ao consultar o ADN." }));
    return true;
  }
});

async function testAdnConnection() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(ADN_TEST_URL, {
      method: "GET",
      cache: "no-store",
      redirect: "error",
      signal: controller.signal
    });
    let data;
    try {
      data = await response.json();
    } catch (error) {
      if (error.name !== "SyntaxError") throw error;
    }
    const errors = Array.isArray(data?.Erros) ? data.Erros : [];

    // E2220 is the ADN's authenticated response for an empty distribution.
    // Do not treat a generic 404 or other ADN error as a valid certificate.
    if (response.status === 404 && errors.length === 1 && errors[0]?.Codigo === "E2220") {
      return { status: response.status };
    }
    if (!response.ok || errors.length) {
      const knownError = errors.find(error => /^E\d{3,4}$/.test(error?.Codigo || ""))?.Codigo;
      const certificateErrors = {
        E2210: "O ADN recusou o certificado de transmissão como inválido.",
        E2211: "O ADN informou que o certificado de transmissão foi revogado.",
        E2212: "O ADN informou um erro na cadeia de certificação.",
        E2213: "O ADN informou que o certificado de transmissão expirou.",
        E2214: "O ADN não conseguiu consultar a lista de certificados revogados."
      };
      const detail = certificateErrors[knownError] || (
        response.status === 401 || response.status === 403
          ? "O ADN não autorizou o acesso com o certificado em uso."
          : response.status >= 500
            ? "O serviço do ADN retornou uma falha."
            : "O ADN não confirmou o acesso."
      );
      throw new Error(`${detail} (HTTP ${response.status}${knownError ? ", " + knownError : ""}).`);
    }
    if (!Array.isArray(data?.LoteDFe)) {
      throw new Error("O ADN não retornou uma resposta válida da distribuição de documentos.");
    }
    return { status: response.status };
  } catch (error) {
    if (controller.signal.aborted) throw new Error("O ADN não respondeu a tempo. Tente novamente.");
    if (error instanceof TypeError) {
      throw new Error("Não foi possível estabelecer a conexão com o ADN. O Chrome pode não ter apresentado o certificado, ou o serviço pode estar indisponível.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function getAdnBatch(nsu) {
  if (!Number.isSafeInteger(nsu) || nsu < 0) throw new Error("NSU inválido.");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(`https://adn.nfse.gov.br/contribuintes/DFe/${nsu}`, {
      method: "GET", cache: "no-store", redirect: "error", signal: controller.signal
    });
    if (response.status === 404) return { items: [], finished: true };
    if (!response.ok) throw new Error(`O ADN respondeu HTTP ${response.status}.`);
    const data = await response.json();
    if (Array.isArray(data.Erros) && data.Erros.length) {
      throw new Error("O ADN informou um erro ao consultar o lote.");
    }
    if (!Array.isArray(data.LoteDFe) || data.LoteDFe.length > 50) {
      throw new Error("Resposta inesperada do ADN.");
    }
    if (data.LoteDFe.reduce((size, item) => size + String(item.ArquivoXml || "").length, 0) > 12000000) {
      throw new Error("O lote excedeu o tamanho esperado.");
    }
    const items = data.LoteDFe.map(item => {
      const itemNsu = Number(item.NSU);
      if (!Number.isSafeInteger(itemNsu) || itemNsu <= nsu ||
        typeof item.ArquivoXml !== "string" || item.ArquivoXml.length > 10000000) {
        throw new Error("Documento inválido na resposta do ADN.");
      }
      return {
        nsu: itemNsu,
        key: String(item.ChaveAcesso || ""),
        type: String(item.TipoDocumento || ""),
        archive: item.ArquivoXml
      };
    });
    return { items, finished: items.length === 0 };
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error("Falha de conexão com o ADN. Abra o ADN pelo complemento, selecione o certificado e tente novamente.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
