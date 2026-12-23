import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateCmdlineSpec } from "./cmdline.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const DEVICE_ROOT = path.join(ROOT, "device");
export const DEVICES_INDEX = path.join(DEVICE_ROOT, "devices.json");
export const BUILDROOT_VERSION_FILE = path.join(ROOT, "buildroot.version");

const ID_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DEFCONFIG_RE = /^[a-z0-9][a-z0-9_]*_defconfig$/;
const ARCHES = new Set(["arm64", "x86_64", "arm"]);
const STATUSES = new Set(["ready", "draft"]);

async function pathExists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function readJson(filePath) {
  const text = await readFile(filePath, "utf8");
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${path.relative(ROOT, filePath)}: JSON inválido (${error.message})`);
  }
}

function assertRelativePath(value, field) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${field} deve ser uma string não vazia.`);
  }
  if (path.isAbsolute(value) || value.includes("\\") || value.split("/").includes("..")) {
    throw new Error(`${field} deve ser um caminho relativo seguro: ${value}`);
  }
}

function assertSafeFolder(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("folder deve ser uma string não vazia.");
  }
  if (value === "." || value === ".." || /[\\/]/.test(value)) {
    throw new Error(`folder inválido: ${value}`);
  }
}

export async function readBuildrootVersion() {
  const version = (await readFile(BUILDROOT_VERSION_FILE, "utf8")).trim();
  if (!/^\d{4}\.\d{2}(?:\.\d+)?$/.test(version)) {
    throw new Error(
      `buildroot.version inválido: "${version}". Use algo como 2024.02.`,
    );
  }
  return version;
}

export async function loadIndex() {
  const index = await readJson(DEVICES_INDEX);
  if (index.schemaVersion !== 1) {
    throw new Error("device/devices.json: schemaVersion deve ser 1.");
  }
  if (!Array.isArray(index.devices) || index.devices.length === 0) {
    throw new Error("device/devices.json: devices deve ser um array não vazio.");
  }
  if (!ARCHES.has(index.defaultArch)) {
    throw new Error(`device/devices.json: defaultArch inválido: ${index.defaultArch}`);
  }

  const ids = new Set();
  const folders = new Set();

  for (const entry of index.devices) {
    if (!entry || typeof entry !== "object") {
      throw new Error("device/devices.json: cada item de devices deve ser um objeto.");
    }
    if (!ID_RE.test(entry.id || "")) {
      throw new Error(`device/devices.json: id inválido: ${entry.id}`);
    }
    if (ids.has(entry.id)) {
      throw new Error(`device/devices.json: id duplicado: ${entry.id}`);
    }
    ids.add(entry.id);

    assertSafeFolder(entry.folder);
    if (folders.has(entry.folder)) {
      throw new Error(`device/devices.json: folder duplicada: ${entry.folder}`);
    }
    folders.add(entry.folder);

    if (!ARCHES.has(entry.arch)) {
      throw new Error(`device/devices.json: arch inválido para ${entry.id}: ${entry.arch}`);
    }
    if (typeof entry.enabled !== "boolean") {
      throw new Error(`device/devices.json: enabled deve ser booleano em ${entry.id}.`);
    }
  }

  return index;
}

export function devicePath(entry) {
  const directory = path.resolve(DEVICE_ROOT, entry.folder);
  const prefix = `${path.resolve(DEVICE_ROOT)}${path.sep}`;
  if (!directory.startsWith(prefix)) {
    throw new Error(`Caminho de dispositivo fora de device/: ${entry.folder}`);
  }
  return directory;
}

export async function loadDevice(id, index = null) {
  const sourceIndex = index || (await loadIndex());
  const entry = sourceIndex.devices.find((item) => item.id === id);
  if (!entry) {
    throw new Error(`Dispositivo não encontrado em device/devices.json: ${id}`);
  }

  const directory = devicePath(entry);
  if (!(await pathExists(directory))) {
    throw new Error(`Pasta do dispositivo não existe: ${path.relative(ROOT, directory)}`);
  }

  const filePath = path.join(directory, "device.json");
  if (!(await pathExists(filePath))) {
    throw new Error(`device.json não encontrado em ${path.relative(ROOT, directory)}`);
  }

  const config = await readJson(filePath);
  const device = {
    ...config,
    id: entry.id,
    folder: entry.folder,
    arch: entry.arch,
    enabled: entry.enabled,
    directory,
    relativeDirectory: path.relative(ROOT, directory),
  };

  const errors = await validateDevice(device);
  if (errors.length > 0) {
    const error = new Error(
      `Configuração inválida para ${id}:\n- ${errors.join("\n- ")}`,
    );
    error.errors = errors;
    throw error;
  }

  return device;
}

export async function validateDevice(device) {
  const errors = [];
  const require = (condition, message) => {
    if (!condition) errors.push(message);
  };

  require(device.schemaVersion === 1, "schemaVersion deve ser 1.");
  require(ID_RE.test(device.id || ""), `id inválido: ${device.id}`);
  require(
    typeof device.name === "string" && device.name.trim().length >= 2,
    "name deve ter pelo menos 2 caracteres.",
  );
  require(
    typeof device.description === "string" && device.description.trim().length >= 10,
    "description deve ter pelo menos 10 caracteres.",
  );
  require(ARCHES.has(device.arch), `arch inválido: ${device.arch}`);
  require(HOSTNAME_RE.test(device.hostname || ""), `hostname inválido: ${device.hostname}`);
  require(STATUSES.has(device.status), `status deve ser ready ou draft: ${device.status}`);
  require(
    typeof device.buildrootDefconfig === "string",
    "buildrootDefconfig deve ser string (vazia em drafts).",
  );

  if (device.buildrootDefconfig) {
    require(
      DEFCONFIG_RE.test(device.buildrootDefconfig),
      `buildrootDefconfig inválido: ${device.buildrootDefconfig}`,
    );
  }

  if (device.enabled) {
    require(device.status === "ready", "device habilitado precisa ter status ready.");
    require(
      Boolean(device.buildrootDefconfig),
      "device habilitado precisa de um buildrootDefconfig.",
    );
  }

  require(
    typeof device.runner === "string" && /^[A-Za-z0-9._-]+$/.test(device.runner),
    `runner inválido: ${device.runner}`,
  );
  require(
    Number.isInteger(device.timeoutMinutes) &&
      device.timeoutMinutes >= 60 &&
      device.timeoutMinutes <= 360,
    "timeoutMinutes deve ser inteiro entre 60 e 360.",
  );

  try {
    assertRelativePath(device.buildrootFragment, "buildrootFragment");
    const fragmentPath = path.join(device.directory, device.buildrootFragment);
    require(await pathExists(fragmentPath), `fragmento não encontrado: ${device.buildrootFragment}`);
  } catch (error) {
    errors.push(error.message);
  }

  require(
    Array.isArray(device.rootfsOverlays) && device.rootfsOverlays.length > 0,
    "rootfsOverlays deve ser um array não vazio.",
  );
  if (Array.isArray(device.rootfsOverlays)) {
    for (const overlay of device.rootfsOverlays) {
      try {
        assertRelativePath(overlay, "rootfsOverlays[]");
        const overlayPath = path.join(device.directory, overlay);
        require(await pathExists(overlayPath), `overlay não encontrado: ${overlay}`);
      } catch (error) {
        errors.push(error.message);
      }
    }
  }

  require(
    Array.isArray(device.artifacts) && device.artifacts.length > 0,
    "artifacts deve ser um array não vazio.",
  );
  if (Array.isArray(device.artifacts)) {
    for (const artifact of device.artifacts) {
      require(
        typeof artifact === "string" && artifact.length > 0 && !artifact.includes(".."),
        `artifact inválido: ${artifact}`,
      );
    }
  }

  // kernelPatches: lista de arquivos .patch ou diretórios aplicados ao kernel
  // antes do `make`. Opcional, mas se declarado precisa existir — patch que
  // "não foi encontrado" e o build segue entrega imagem sem a correção, que é
  // exatamente a falha silenciosa que este repositório evita.
  if (device.kernelPatches !== undefined) {
    require(Array.isArray(device.kernelPatches), "kernelPatches deve ser um array.");
    if (Array.isArray(device.kernelPatches)) {
      for (const patchPath of device.kernelPatches) {
        try {
          assertRelativePath(patchPath, "kernelPatches[]");
          require(
            await pathExists(path.join(device.directory, patchPath)),
            `patch de kernel não encontrado: ${patchPath}`,
          );
        } catch (error) {
          errors.push(error.message);
        }
      }
    }
  }

  // buildrootFragments: fragmentos por área (painel, input, áudio…), aplicados
  // DEPOIS de buildroot.fragment. Existem porque um aparelho que herda o
  // defconfig de outro acumula exceções por área, e um arquivo único vira
  // listas que ninguém sabe de onde vieram. Declarado e inexistente = build
  // sem a opção de painel, que é falha silenciosa (§12.1).
  if (device.buildrootFragments !== undefined) {
    require(
      Array.isArray(device.buildrootFragments),
      "buildrootFragments deve ser um array.",
    );
    if (Array.isArray(device.buildrootFragments)) {
      for (const extra of device.buildrootFragments) {
        try {
          assertRelativePath(extra, "buildrootFragments[]");
          require(
            await pathExists(path.join(device.directory, extra)),
            `fragmento por área não encontrado: ${extra}`,
          );
        } catch (error) {
          errors.push(error.message);
        }
      }
    }
  }

  // firmwareFiles: blobs que o aparelho precisa e que NÃO vêm do tarball do
  // linux-firmware (ficam versionados em device/<pasta>/ e são copiados para o
  // staging). Firmware que ESTÁ no tarball vai por `LINUX_FIRMWARE_FILES`, em
  // config/package-overrides.mk — é outra pergunta (§12.17).
  // O destino no rootfs é sempre /lib/firmware/, preservando a subpasta: o
  // driver pede o caminho relativo (`rtl_bt/rtl8821cs_config.bin`), não o nome.
  if (device.firmwareFiles !== undefined) {
    require(Array.isArray(device.firmwareFiles), "firmwareFiles deve ser um array.");
    if (Array.isArray(device.firmwareFiles)) {
      for (const firmware of device.firmwareFiles) {
        try {
          assertRelativePath(firmware, "firmwareFiles[]");
          require(
            await pathExists(path.join(device.directory, firmware)),
            `firmware não encontrado: ${firmware}`,
          );
        } catch (error) {
          errors.push(error.message);
        }
      }
    }
  }

  try {
    assertRelativePath(device.docs, "docs");
    const docsPath = path.join(device.directory, device.docs);
    require(await pathExists(docsPath), `documentação não encontrada: ${device.docs}`);
  } catch (error) {
    errors.push(error.message);
  }

  // bootloader: qual esquema de carregamento o SoC aceita.
  //   ausente            → mainline do Buildroot (idbloader TPL+SPL + u-boot.itb)
  //   "rockchip-legacy"  → três peças do BootROM (RK3326/PX30)
  // Valor desconhecido é ERRO, não aviso: um nome errado faria o build gerar a
  // imagem com o firmware padrão e o aparelho travar sem mensagem.
  if (device.bootloader !== undefined) {
    const permitidos = ["rockchip-legacy"];
    if (!permitidos.includes(device.bootloader)) {
      errors.push(
        `bootloader "${device.bootloader}" desconhecido; use ${permitidos.join(" ou ")}.`,
      );
    }
  }

  // dtsPaths: DTS/DTSI fora da árvore do kernel. Caminhos RELATIVOS à pasta do
  // aparelho, porque o build faz staging deles (§12.6: lista separada por
  // espaço) e usa o caminho preparado, não o do repositório.
  if (device.dtsPaths !== undefined) {
    const { isArray } = Array;
    if (!isArray(device.dtsPaths) || device.dtsPaths.length === 0) {
      errors.push("dtsPaths deve ser array não vazio quando presente.");
    } else {
      for (const [index, item] of device.dtsPaths.entries()) {
        if (typeof item !== "string" || item.length === 0) {
          errors.push(`dtsPaths[${index}] deve ser caminho relativo não vazio.`);
        } else if (path.isAbsolute(item)) {
          errors.push(`dtsPaths[${index}] deve ser relativo à pasta do aparelho: ${item}`);
        }
      }
    }
  }

  // kernelCmdline: opcional no schema, OBRIGATÓRIO para gerar imagem de cartão
  // (make-sd-image.sh falha sem ele). Aqui a validação é de forma — o build de
  // rascunho legitimamente ainda não sabe a UART do aparelho.
  if (device.kernelCmdline !== undefined) {
    for (const message of validateCmdlineSpec(device.kernelCmdline)) {
      errors.push(message);
    }
  }

  // panel: resolução NATIVA do painel, em pixels, e a rotação declarada.
  //
  // Por que a resolução precisa estar declarada, e não ser lida do painel: o
  // `psplash` NÃO escala nem centraliza a imagem — ele desenha em (0,0) do
  // framebuffer. Uma imagem de 640x480 numa tela de 720x1280 aparece no canto,
  // com o resto preto, o que é pior que não ter splash. E a resolução nativa de
  // um painel MIPI-DSI NÃO é parâmetro de build (§12.23): ela vem do driver,
  // então tem de ser declarada aqui, onde o build consegue lê-la.
  //
  // `rotation` é em GRAUS NO SENTIDO ANTI-HORÁRIO (0, 90, 180 ou 270) — a MESMA
  // convenção e os mesmos valores da propriedade `rotation` do device tree.
  // Não é uma segunda fonte que decide a rotação do sistema: é a declaração que
  // o build usa para gerar o splash (o psplash precisa do tamanho lógico ANTES
  // de o kernel ser compilado), e o `post-build.sh` CONFERE contra o DTB
  // compilado — divergir falha o build (§12.88).
  //
  // `renderScale` (opcional, 0.25..1) é a fração do alvo lógico em que o toolkit
  // (o patch do libSDL2 no KMSDRM) desenha o FBO antes de ampliar para o painel.
  // Existe porque num RK3566 o custo por pixel é o que limita o jogo: medido no
  // X55 em 22/12/2026, 1280x720 dá 36,8 fps e 720x405 dá 57,9 fps no mesmo
  // jogo (§12.108). Só tem efeito com rotação (é o caminho do FBO) — declarar
  // num painel sem rotação seria pedir algo que não acontece em silêncio.
  if (device.panel !== undefined) {
    if (typeof device.panel !== "object" || Array.isArray(device.panel)) {
      errors.push("panel deve ser objeto { width, height, rotation?, renderScale? }.");
    } else {
      const { width, height, rotation, renderScale } = device.panel;
      for (const [nome, valor] of [["width", width], ["height", height]]) {
        if (!Number.isInteger(valor) || valor < 64 || valor > 8192) {
          errors.push(
            `panel.${nome} deve ser inteiro entre 64 e 8192 (recebido: ${JSON.stringify(valor)}).`,
          );
        }
      }
      // Painel não é quadrado em nenhum aparelho desta árvore, e largura igual a
      // altura seria quase sempre erro de digitação (640 no lugar de 480).
      if (Number.isInteger(width) && width === height) {
        errors.push("panel.width e panel.height iguais — conferir a resolução.");
      }
      if (rotation !== undefined && ![0, 90, 180, 270].includes(rotation)) {
        errors.push(
          `panel.rotation deve ser 0, 90, 180 ou 270 (graus anti-horários, como no DT); recebido: ${JSON.stringify(rotation)}.`,
        );
      }
      if (renderScale !== undefined) {
        if (typeof renderScale !== "number" || !Number.isFinite(renderScale) ||
            renderScale < 0.25 || renderScale > 1) {
          errors.push(
            `panel.renderScale deve ser um número entre 0.25 e 1 (recebido: ${JSON.stringify(renderScale)}).`,
          );
        } else if (renderScale !== 1 && !rotation) {
          errors.push(
            "panel.renderScale só tem efeito com rotação (o FBO do toolkit existe no caminho girado); " +
              `painel sem rotation não pode declarar ${renderScale}.`,
          );
        }
      }
      // Campo com nome quase certo é o erro que não aparece em lugar nenhum:
      // `rotate` no lugar de `rotation` seria lido como ausente e a tela sairia
      // deitada. A lista é curta de propósito.
      for (const chave of Object.keys(device.panel)) {
        if (!["width", "height", "rotation", "renderScale"].includes(chave)) {
          errors.push(`panel: campo desconhecido "${chave}".`);
        }
      }
    }
  }

  return errors;
}

export async function getBuildableDevices({ arch = null, deviceId = "all", allowDraft = false } = {}) {
  const index = await loadIndex();
  const targetArch = arch || index.defaultArch;

  let entries = index.devices.filter(
    (entry) => entry.enabled && entry.arch === targetArch,
  );

  if (deviceId && deviceId !== "all") {
    const entry = index.devices.find((item) => item.id === deviceId);
    if (!entry) throw new Error(`Dispositivo não encontrado: ${deviceId}`);
    if (!entry.enabled && !allowDraft) {
      throw new Error(
        `Dispositivo desabilitado: ${deviceId}. ` +
          `Para construir um rascunho, peça este id (não "all") e ligue o ` +
          `allow_draft — no CI é a entrada allow_draft="true"; local é ALLOW_DRAFT=1.`,
      );
    }
    if (entry.arch !== targetArch) {
      throw new Error(
        `Dispositivo ${deviceId} é ${entry.arch}, mas o filtro é ${targetArch}.`,
      );
    }
    entries = [entry];
  }

  if (entries.length === 0) {
    throw new Error(
      `Nenhum dispositivo habilitado para arch=${targetArch}. Verifique device/devices.json.`,
    );
  }

  const devices = [];
  for (const entry of entries) {
    const device = await loadDevice(entry.id, index);
    // Um rascunho entra na matriz por dois critérios: precisa ser pedido pelo
    // id (`--device`) e precisa declarar defconfig. `device=all` NUNCA puxa
    // rascunho, nem com allowDraft: tentar todos os rascunhos de uma vez é
    // como se perde uma tarde. Sem defconfig o job falharia antes de compilar,
    // e um CI vermelho por rascunho treina todo mundo a ignorar o vermelho.
    if (!device.enabled && !(allowDraft && deviceId !== "all" && device.buildrootDefconfig)) {
      continue;
    }
    devices.push(device);
  }

  if (devices.length === 0) {
    throw new Error(
      `Nenhum dispositivo construível para arch=${targetArch}.` +
        (allowDraft
          ? " Nenhum rascunho desta arquitetura declara buildrootDefconfig."
          : " Verifique device/devices.json ou use --allow-draft."),
    );
  }
  return devices;
}

export async function buildGithubMatrix({ arch = null, deviceId = "all", allowDraft = false } = {}) {
  const devices = await getBuildableDevices({ arch, deviceId, allowDraft });
  return {
    include: devices.map((device) => ({
      device: device.id,
      name: device.name,
      arch: device.arch,
      runner: device.runner,
      timeout: device.timeoutMinutes,
    })),
  };
}

export async function loadAllDevices() {
  const index = await loadIndex();
  const devices = [];
  const errors = [];
  for (const entry of index.devices) {
    try {
      devices.push(await loadDevice(entry.id, index));
    } catch (error) {
      errors.push(error);
    }
  }
  return { index, devices, errors };
}

export { ARCHES, ID_RE, HOSTNAME_RE, DEFCONFIG_RE };
