// Construtor de DTB para teste.
//
// Não há DTB real versionado (os artefatos de build expiram), então o teste
// **constrói** o arquivo. É melhor que um fixture binário: o formato fica
// explícito e qualquer erro de leitura aparece aqui, não num binário opaco.
//
// Isto mora em `tests/lib/` e não em `scripts/lib/fdt.mjs` de propósito:
// escrever FDT é ferramenta de teste, não do produto.

function align4(value) {
  return (value + 3) & ~3;
}

export function u32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value);
  return buffer;
}

export function u32Prop(...values) {
  return Buffer.concat(values.map(u32));
}

export function stringProp(text) {
  return Buffer.concat([Buffer.from(text, "utf8"), Buffer.from([0])]);
}

export function stringsProp(items) {
  const parts = [];
  for (const item of items) {
    parts.push(Buffer.from(item, "utf8"), Buffer.from([0]));
  }
  return Buffer.concat(parts);
}

/** Monta um DTB completo a partir de uma árvore `{ name, props, children }`. */
export function buildFdt(root) {
  const stringBlobs = [];
  const offsets = new Map();
  let stringSize = 0;

  const nameOffset = (name) => {
    if (offsets.has(name)) return offsets.get(name);
    offsets.set(name, stringSize);
    const blob = Buffer.from(name, "utf8");
    stringBlobs.push(blob, Buffer.from([0]));
    stringSize += blob.length + 1;
    return offsets.get(name);
  };

  const structParts = [];

  const emitNode = (node) => {
    structParts.push(u32(0x1)); // FDT_BEGIN_NODE
    const padded = Buffer.alloc(align4(node.name.length + 1));
    padded.write(node.name, 0, "utf8");
    structParts.push(padded);

    for (const [name, data] of node.props ?? []) {
      structParts.push(u32(0x3)); // FDT_PROP
      structParts.push(u32(data.length));
      structParts.push(u32(nameOffset(name)));
      const paddedData = Buffer.alloc(align4(data.length));
      data.copy(paddedData);
      structParts.push(paddedData);
    }

    for (const child of node.children ?? []) emitNode(child);
    structParts.push(u32(0x2)); // FDT_END_NODE
  };

  emitNode(root);
  structParts.push(u32(0x9)); // FDT_END

  const structBlock = Buffer.concat(structParts);
  const stringsBlock = Buffer.concat(stringBlobs);

  const headerSize = 40;
  const rsvmapSize = 16;
  const offStruct = headerSize + rsvmapSize;
  const offStrings = offStruct + structBlock.length;
  const total = offStrings + stringsBlock.length;

  const header = Buffer.alloc(headerSize);
  header.writeUInt32BE(0xd00dfeed, 0);
  header.writeUInt32BE(total, 4);
  header.writeUInt32BE(offStruct, 8);
  header.writeUInt32BE(offStrings, 12);
  header.writeUInt32BE(headerSize, 16); // off_mem_rsvmap
  header.writeUInt32BE(17, 20); // version
  header.writeUInt32BE(16, 24); // last_comp_version
  header.writeUInt32BE(0, 28);
  header.writeUInt32BE(stringsBlock.length, 32);
  header.writeUInt32BE(structBlock.length, 36);

  return Buffer.concat([header, Buffer.alloc(rsvmapSize), structBlock, stringsBlock]);
}

/**
 * DTB mínimo com um painel DSI, no formato do X55:
 *
 *   /dsi@fe060000/panel@0 { rotation = <graus>; }
 */
export function dtbComPainel(graus, { semRotation = false } = {}) {
  const props = semRotation ? [] : [["rotation", u32Prop(graus)]];
  return buildFdt({
    name: "",
    props: [["compatible", stringsProp(["teste,aparelho"])]],
    children: [
      {
        name: "dsi@fe060000",
        props: [],
        children: [{ name: "panel@0", props }],
      },
    ],
  });
}
