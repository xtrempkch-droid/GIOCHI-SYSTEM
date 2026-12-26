// Metadados do driver EXPERIMENTAL libmali.
//
// O blob da ARM (`libmali`, GLES 3.2 com geometry shader) é uma alternativa ao
// Mesa/panfrost escolhida por GIOCHI_WITH_LIBMALI=1 no build-device.sh. O
// padrão continua sendo panfrost — este arquivo só diz qual blob e qual
// kernel module correspondem a cada aparelho.
//
// A fonte é pinada por commit e cada arquivo por sha256: um blob trocado em
// silêncio mudaria o driver inteiro da imagem sem aparecer no diff.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const LIBMALI_CONFIG_PATH = fileURLToPath(
  new URL("../../config/libmali.json", import.meta.url),
);

/** Lê e valida o config/libmali.json. Lança com mensagem clara em erro. */
export function loadLibmaliConfig(configPath = LIBMALI_CONFIG_PATH) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (error) {
    throw new Error(`libmali: não consegui ler ${configPath}: ${error.message}`);
  }

  const erro = (mensagem) => {
    throw new Error(`libmali.json: ${mensagem}`);
  };
  if (raw.schemaVersion !== 1) erro("schemaVersion deve ser 1");
  if (typeof raw.driverVersion !== "string" || !raw.driverVersion) erro("driverVersion ausente");
  if (!raw.source || typeof raw.source.commit !== "string" || !/^[0-9a-f]{40}$/.test(raw.source.commit)) {
    erro("source.commit deve ser um sha de 40 hex");
  }
  if (typeof raw.source.blobsBaseUrl !== "string" || !raw.source.blobsBaseUrl.startsWith("https://")) {
    erro("source.blobsBaseUrl deve ser https");
  }
  if (!raw.source.eula || !/^[0-9a-f]{64}$/.test(raw.source.eula.sha256 ?? "")) {
    erro("source.eula.sha256 deve ser sha256");
  }
  if (!raw.maliKbase || !/^[0-9a-f]{64}$/.test(raw.maliKbase.sha256 ?? "")) {
    erro("maliKbase.sha256 deve ser sha256");
  }
  if (typeof raw.maliKbase.url !== "string" || !raw.maliKbase.url.startsWith("https://")) {
    erro("maliKbase.url deve ser https");
  }
  if (!raw.devices || typeof raw.devices !== "object" || Object.keys(raw.devices).length === 0) {
    erro("devices vazio");
  }
  for (const [id, item] of Object.entries(raw.devices)) {
    for (const campo of ["soc", "family", "gpu", "blob"]) {
      if (typeof item[campo] !== "string" || !item[campo]) erro(`${id}.${campo} ausente`);
    }
    if (!/^[0-9a-f]{64}$/.test(item.sha256 ?? "")) erro(`${id}.sha256 deve ser sha256`);
  }
  return raw;
}

export function supportedDevices(config = loadLibmaliConfig()) {
  return Object.keys(config.devices).sort();
}

/**
 * Informação do aparelho, já com URLs e hashes resolvidos.
 * Aparelho fora da tabela (ex.: qemu-aarch64) não tem driver libmali.
 */
export function libmaliDeviceInfo(deviceId, config = loadLibmaliConfig()) {
  const item = config.devices[deviceId];
  if (!item) {
    throw new Error(
      `libmali: aparelho "${deviceId}" não tem driver libmali declarado ` +
        `(suportados: ${supportedDevices(config).join(", ")}).`,
    );
  }
  return {
    deviceId,
    ...item,
    blobUrl: `${config.source.blobsBaseUrl}/lib/aarch64-linux-gnu/${item.blob}`,
    eulaUrl: `${config.source.blobsBaseUrl}/${config.source.eula.file}`,
    eulaFile: config.source.eula.file,
    eulaSha256: config.source.eula.sha256,
    kbaseUrl: config.maliKbase.url,
    kbaseSha256: config.maliKbase.sha256,
    kbaseCommit: config.maliKbase.commit,
    kbaseVersion: config.maliKbase.version,
    driverVersion: config.driverVersion,
    glVersion: config.glVersion,
    sourceCommit: config.source.commit,
    sourceRepository: config.source.repository,
  };
}
