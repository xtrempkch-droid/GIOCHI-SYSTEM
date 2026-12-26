#!/usr/bin/env node
// Consulta os metadados do driver experimental libmali.
//
// Uso:
//   node scripts/libmali-info.mjs <device-id> <campo>
//   node scripts/libmali-info.mjs --supported
//
// Campos: soc, family, gpu, blob, blob-url, blob-sha256, eula-file, eula-url,
// eula-sha256, kbase-url, kbase-sha256, kbase-commit, kbase-version,
// driver-version, gl-version, source-commit, json.
import { libmaliDeviceInfo, supportedDevices } from "./lib/libmali.mjs";

const argv = process.argv.slice(2);

function falhar(mensagem) {
  console.error(`libmali-info: ${mensagem}`);
  process.exit(2);
}

if (argv[0] === "--supported") {
  for (const id of supportedDevices()) console.log(id);
  process.exit(0);
}

const [deviceId, campo = "json"] = argv;
if (!deviceId || deviceId.startsWith("--")) {
  falhar(
    "uso: node scripts/libmali-info.mjs <device-id> <campo>\n" +
      "     node scripts/libmali-info.mjs --supported",
  );
}

let info;
try {
  info = libmaliDeviceInfo(deviceId);
} catch (error) {
  falhar(error.message);
}

const campos = {
  soc: info.soc,
  family: info.family,
  gpu: info.gpu,
  blob: info.blob,
  "blob-url": info.blobUrl,
  "blob-sha256": info.sha256,
  "eula-file": info.eulaFile,
  "eula-url": info.eulaUrl,
  "eula-sha256": info.eulaSha256,
  "kbase-url": info.kbaseUrl,
  "kbase-sha256": info.kbaseSha256,
  "kbase-commit": info.kbaseCommit,
  "kbase-version": info.kbaseVersion,
  "driver-version": info.driverVersion,
  "gl-version": info.glVersion,
  "source-commit": info.sourceCommit,
  json: JSON.stringify(info, null, 2),
};

if (!(campo in campos)) {
  falhar(`campo desconhecido: ${campo}`);
}
console.log(campos[campo]);
