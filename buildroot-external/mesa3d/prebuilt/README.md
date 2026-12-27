# libpan SPIR-V pré-compilado (Mesa 26.3.3)

Estes `libpan_v*.spv` são a saída do `mesa_clc` sobre os `.cl` de
`src/panfrost/libpan/` no **Mesa 26.3.3** (mesmo conteúdo que o build oficial
gera em `libpan_v<arch>.spv` para as arquiteturas `6, 7, 9..14`).

Existem aqui porque o Buildroot 2025.02 constrói o `mesa3d` com
`-Dllvm=disabled` (`BR2_PACKAGE_MESA3D_LLVM` não é ligado em nenhum aparelho
deste repositório), e o `mesa_clc` exige LLVM/Clang no host. O patch
`0004-build-without-llvm-prebuilt-libpan.patch` troca o `custom_target` que
chamava `mesa_clc` por um `configure_file` que copia estes arquivos.

O diretório é copiado para `src/panfrost/libpan/prebuilt/` na árvore extraída
do Mesa pelo hook `GIOCHI_MESA3D_PREBUILT_LIBPAN`, definido em
`buildroot-external/external.mk`, antes da aplicação dos patches.

Para regerar (build host do Mesa 26.3.3 com o patch 0004 aplicado e os `.spv`
antigos presentes, ou com `mesa_clc`):

```bash
ninja -C <build> src/panfrost/libpan/libpan_v7.spv
```
