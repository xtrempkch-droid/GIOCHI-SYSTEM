# OpenXCloud (Xbox Cloud Gaming): avaliado e medido — promissor, mas com dois bugs no Linux e uma peça de imagem

Pergunta do dono do projeto (22/12/2026): *"achei interessante
https://github.com/shyim/openxcloud e os quesitos são [apt list]. Pode ser
promissor. A Gemini aconselhou: [Vulkan/GLES, rkmpp, cage, cross compile com
multiarch]"*.

**Resposta curta: sim, é promissor — como app de loja em `/user`, sobre uma
imagem construída com `GIOCHI_WITH_GODOT=1` (que já traz o `cage` + eudev).**
Não entra na imagem (é **GPL-3.0-only**, §15). Foram medidos no host, de
verdade e não por leitura:

- o release v0.2.0 é só **amd64** (`.deb` 55,7 MB; binário 252 MB com debug,
  **62,4 MB** depois de `strip --strip-debug`) — para o aparelho é preciso
  compilar do fonte;
- o `NEEDED` é `libudev.so.1 libavutil.so.58 libswscale.so.7 libavcodec.so.60
  libasound.so.2 libgcc_s libm libc ld` — **ffmpeg 6.x**, e o Buildroot 2025.02
  empacota **ffmpeg 6.1.2** (mesmos SONAMEs). Um ffmpeg mínimo (só decodificador
  H.264, LGPL-2.1+) mediu **4,0 MB** (avcodec 2,53 + avutil 0,89 + swscale 0,47
  + swresample 0,10 MiB);
- **os limites do GLES 3.1 do panfrost atendem `wgpu::Limits::downlevel_defaults()`**
  (medido no X55 em 22/12/2026: storage buffers 8, storage textures 32,
  compute 256 invocações / 32 KiB / workgroup 256×256×256 / 65535 por dimensão)
  — o patch de 1 linha não falha por limite no aparelho (§2.3);
- **dois bugs do upstream no caminho Linux**, reproduzidos rodando o binário
  v0.2.0 e o build do fonte no host:
  1. o modo de apresentação padrão é `Immediate`, e o app **entra em pânico**
     quando a superfície não o suporta (`Requested present mode Immediate is not
     in the list of supported present modes: [Fifo]`). Resolve com
     `--present fifo` (ou `render.presentMode = "fifo"` no `settings.json`);
  2. no backend **GL** (`WGPU_BACKEND=gl`), o `device_descriptor` pede
     `Limits::downlevel_webgl2_defaults()` quando o adaptador é `Backend::Gl` —
     isso zera `max_storage_textures_per_shader_stage` e todos os limites de
     compute. O caminho de vídeo do app é **compute** com storage texture
     (`video.nv12_to_rgba`, FSR), então ele **entra em pânico já no start**:
     `Too many bindings of type StorageTextures in Stage ShaderStages(COMPUTE),
     limit is 0, count was 1`. Trocar por `Limits::downlevel_defaults()` (uma
     linha, em `crates/xcloud-app/src/main.rs`) faz o `--smoke` passar com
     `WGPU_BACKEND=gl` e **0 falhas**;
- o app **não tem backend KMS/DRM**: `eframe`/`winit` só com `x11` e `wayland`.
  É a mesma necessidade do Godot — e o `config/godot.fragment` já traz
  `cage` + `wlroots` + wayland + eudev. A imagem de release **não** tem isso
  (é opt-in `GIOCHI_WITH_GODOT=1`);
- o app **não tem rkmpp nem V4L2 M2M**: no Linux a decodificação é **software**
  (FFmpeg) por padrão, com VAAPI **opt-in** (`hardware_decode` → `Hwaccel::Vaapi`).
  VAAPI no RK3566 exigiria `libva` + um driver VA sobre V4L2 stateless
  (`libva-v4l2-request`), que o Buildroot 2025.02 **não empacota** (só
  `libva-intel-driver`). O fps de decodificação em software no RK3566 **não foi
  medido**;
- os tokens vão para o **keyring** (`keyring` 4.2 → `zbus-secret-service` no
  Linux, via D-Bus). A imagem não tem D-Bus/gnome-keyring: ou se usa
  `OPENXCLOUD_MEMORY_TOKENS=1` (tokens só na memória — login a cada execução),
  ou se leva um patch pequeno (GPL permite) para um arquivo no `/user`.

O resto deste documento é a medição e as correções ao conselho da Gemini.

---

## 1. O que é, e por que a licença decide o lugar

| Fato do repositório | Valor |
| --- | --- |
| Licença | **GPL-3.0-only** (o `.deb` também traz `LICENSE`/`THIRD_PARTY_NOTICES.md`, e o próprio binário diz "GNU General Public License v3.0") |
| Linguagem | Rust, **edition 2024**, `rust-version = "1.99"`, `rust-toolchain.toml` = **1.99.1** |
| Stack | `eframe`/`egui` 0.38 (features `wgpu`, `x11`, `wayland`), `wgpu` 30.0.2, `webrtc-rs` 0.21, `ffmpeg-next` 9 (`codec`, `format`, `software-scaling`), `cpal` 0.18 (ALSA), `gilrs` 0.11 (controle), `keyring` 4 |
| README, status Linux | *"Workspace compilation checked; desktop and live-stream validation ongoing"* |
| Commit avaliado | `ebd7a07716987edec62a4b69e62b1c21151a5b76` (`main`, 17/12/2026) |
| Release v0.2.0 (24/11/2026) | `OpenXCloud-linux-amd64.deb` 55 729 814 B, macOS arm64 zip, Windows x64; **sem aarch64** |

Pela regra do §15 — GPL fora da imagem assinada — o OpenXCloud é **app de
loja**: mora em `/user`, instalado como app de terceiros (como RetroArch e
PPSSPP), nunca em `config/`, defconfig ou `BR2_PACKAGE_*`.
`tests/openxcloud.test.mjs` reprova qualquer `BR2_PACKAGE_OPENXCLOUD`.

É um cliente de **Xbox Cloud Gaming**: precisa de internet, de uma conta
Microsoft com acesso ao serviço (a assinatura é do usuário; há jogos
free-to-play) e faz login por **device code** (`https://microsoft.com/devicelogin`
— mostra o código na tela e tenta abrir o navegador; sem navegador no aparelho,
digita-se o código no celular/PC). Não é emulador nem jogo: é streaming.

## 2. O que foi medido no host (22/12/2026)

Ambiente: Linux x86_64, Mesa 26.2.4 (radeonsi RX 580 + llvmpipe), Wayland e
X11; **sem** os pacotes `libavcodec-dev`/`libavutil-dev` do Ubuntu (a distro
tem ffmpeg 8, SONAMEs 62; o app pede 60/58/7). Para rodar o `--smoke` foi
compilado um **ffmpeg 6.1.2 mínimo** (o mesmo que o Buildroot 2025.02 tem):

```sh
./configure --disable-everything --enable-shared --disable-static \
  --disable-programs --disable-network --disable-x86asm \
  --enable-decoder=h264 --enable-parser=h264
```

| Medida | Valor |
| --- | --- |
| `.deb` v0.2.0 (amd64) | 55 729 814 B, sha256 `5782a90afd6d1adfae8690282287157f1486a37f8c1dda6f461abdeff0acc3c7` |
| `/usr/bin/openxcloud` no `.deb` | 252 692 864 B (perfil release tem `debug = 1`); **62 368 096 B** depois de `strip --strip-debug` |
| `NEEDED` do binário | `libudev.so.1 libavutil.so.58 libswscale.so.7 libavcodec.so.60 libasound.so.2 libgcc_s.so.1 libm.so.6 libc.so.6 ld-linux-x86-64.so.2` — **sem `libavformat`, sem link a Vulkan/GL** (o Vulkan é `dlopen` pelo `wgpu`; a ausência dele levou ao GL) |
| Build do fonte (x86_64, `--locked --release`) | **1m26s**, 263 483 824 B (63 197 000 B sem debug) |
| ffmpeg 6.1.2 mínimo (compartilhado) | `libavcodec.so.60` 2 526 816 B · `libavutil.so.58` 887 688 B · `libswscale.so.7` 473 632 B · `libswresample.so.4` 100 864 B → **~4,0 MB**; licença **LGPL-2.1+** |
| `--smoke` (o autoteste do app: desenha todas as telas em janela real) | por padrão **não roda**: o present mode `Immediate` não existe nas superfícies do host (`[Mailbox, Fifo]` no Vulkan, `[Fifo]` no GL) → pânico, exit 101 |
| `--smoke --present fifo` com Vulkan (RADV) | **exit 0, `smoke: 0 failure(s)`**, todas as 8 telas OK, `MetalVideo: video source=64x36 output=3840x2160 upscaler=fsr` |
| `--smoke --present fifo` com `WGPU_BACKEND=gl` (sem patch) | **pânico**: `Too many bindings of type StorageTextures in Stage ShaderStages(COMPUTE), limit is 0, count was 1` |
| `--smoke --present fifo` com `WGPU_BACKEND=gl` e o patch de uma linha | **exit 0, `smoke: 0 failure(s)`**; `wgpu_hal`: `Using Wayland platform … Renderer: AMD Radeon RX 580 Series (radeonsi…) Version: 4.6 (Core Profile) Mesa 26.2.4` |
| o mesmo pelo `settings.json` | `{"render":{"presentMode":"fifo"}}` em `$HOME/.config/openxcloud/settings.json` (sem `--present`) → `present mode Fifo`, exit 0 |

### 2.1 Bug 1: o modo `Immediate` é o padrão e derruba a janela

`crates/xcloud-app/src/state.rs:385`: `present_mode: "immediate".into()`;
`main.rs` passa isso a `SurfaceConfig` sem consultar os modos suportados. O
`wgpu` 30 trata erro de validação como fatal por padrão (`Handling wgpu errors
as fatal by default`), então o sintoma é pânico com o processo morrendo, não um
fallback. Aconteceu **em Vulkan e em GL**, e vai acontecer em qualquer
superfície que só ofereça `Fifo`.

Contorno que resolve: `--present fifo` (existe na CLI, `main.rs:64`) — ou a
mesma chave no settings, `render/presentMode = "fifo"`, que o app persiste.
O wrapper `giochi-xcloud` deve passar `--present fifo`.

### 2.2 Bug 2: o backend GL do upstream zera os limites de compute que ele mesmo usa

`crates/xcloud-app/src/main.rs:186-198`:

```rust
fn device_descriptor(adapter: &wgpu::Adapter) -> wgpu::DeviceDescriptor<'static> {
    let base_limits = if adapter.get_info().backend == wgpu::Backend::Gl {
        wgpu::Limits::downlevel_webgl2_defaults()
    } else {
        wgpu::Limits::default()
    };
    …
}
```

`downlevel_webgl2_defaults()` (wgpu-types 30) tem
`max_storage_textures_per_shader_stage: 0` e **todos** os `max_compute_*` = 0.
E o vídeo do app é **compute**: `crates/xcloud-gpu/src/renderer.rs:673-706`
cria `ComputePipeline`s `video.nv12_to_rgba`, `fsr_easu` e `fsr_rcas` com
`BindingType::StorageTexture`. O `required_limits` vira os limites do
`Device` (`wgpu-core/src/device/resource.rs:553: limits: desc.required_limits.clone()`),
e `create_bind_group_layout` valida contra eles → pânico acima. Medido em
`v0.2.0` (binário do release) e no build do fonte.

O patch medido (**1 linha**; é a correção que leva `WGPU_BACKEND=gl` a
`smoke: 0 failure(s)`):

```diff
diff --git a/crates/xcloud-app/src/main.rs b/crates/xcloud-app/src/main.rs
--- a/crates/xcloud-app/src/main.rs
+++ b/crates/xcloud-app/src/main.rs
@@ -185,7 +185,7 @@ fn open_log_file() -> Option<(File, PathBuf)> {
 /// `xcloud-gpu` can use when the adapter has it (`TIMESTAMP_QUERY` for the HUD timings).
 fn device_descriptor(adapter: &wgpu::Adapter) -> wgpu::DeviceDescriptor<'static> {
     let base_limits = if adapter.get_info().backend == wgpu::Backend::Gl {
-        wgpu::Limits::downlevel_webgl2_defaults()
+        wgpu::Limits::downlevel_defaults()
     } else {
         wgpu::Limits::default()
     };
```

`downlevel_defaults()` pede: storage buffers 4, storage textures 4, limiar de
storage 128 MiB, uniform binding 16 KiB, `max_compute_workgroup_storage_size`
16352, invocations 256, workgroup 256×256×64, workgroups por dimensão 65535,
uniform blocks 12 por estágio e textura 2D 2048 (o app ainda sobe para 8192).
**No host o patch rodou em OpenGL 4.6 de desktop** (o `wgpu-hal` em EGL tenta
desktop GL primeiro e só cai para GLES se o contexto desktop falhar).

### 2.3 A pergunta que decidia: os limites do GLES 3.1 do panfrost, medidos no X55

O `wgpu-hal` 30 é quem deriva o limite do adaptador a partir das queries GLES
(`src/gles/adapter.rs`): `max_storage_textures_per_shader_stage` =
min(`GL_MAX_VERTEX_IMAGE_UNIFORMS`, `GL_MAX_FRAGMENT_IMAGE_UNIFORMS`) — se o de
vértice for 0, usa o de fragmento; `max_storage_buffers_per_shader_stage` idem
com `..._SHADER_STORAGE_BLOCKS`; os `max_compute_*` vêm de `GL_MAX_COMPUTE_*`.
E `request_device` valida o `required_limits` (`downlevel_defaults()`) contra
esses valores.

Medido no X55 em 22/12/2026 (imagem `d78628b`, Mesa 24.0.9, probe EGL+GLES
compilado com o toolchain do build e rodado por SSH; `GL_RENDERER = Mali-G52 r1
(Panfrost)`, `GL_VERSION = OpenGL ES 3.1 Mesa 24.0.9`):

| Query GLES | X55 (panfrost) | `downlevel_defaults()` pede | passa? |
| --- | ---: | ---: | --- |
| `GL_MAX_VERTEX_SHADER_STORAGE_BLOCKS` | 0 | — (cai no de fragmento) | — |
| `GL_MAX_FRAGMENT_SHADER_STORAGE_BLOCKS` | **8** | `max_storage_buffers_per_shader_stage` 4 | sim |
| `GL_MAX_VERTEX_IMAGE_UNIFORMS` | 0 | — (cai no de fragmento) | — |
| `GL_MAX_FRAGMENT_IMAGE_UNIFORMS` | **32** | `max_storage_textures_per_shader_stage` 4 | sim |
| `GL_MAX_SHADER_STORAGE_BLOCK_SIZE` | 134 217 728 | ≠ 0 (habilita storage) | sim |
| `GL_MAX_COMPUTE_SHARED_MEMORY_SIZE` | **32 768** | 16 352 | sim |
| `GL_MAX_COMPUTE_WORK_GROUP_INVOCATIONS` | **256** | 256 | sim |
| `GL_MAX_COMPUTE_WORK_GROUP_SIZE` | **256 × 256 × 256** | 256 × 256 × 64 | sim |
| `GL_MAX_COMPUTE_WORK_GROUP_COUNT` (por dimensão) | **65 535** ×3 | 65 535 | sim |
| `GL_MAX_FRAGMENT_UNIFORM_BLOCKS` / `..._VERTEX_...` | 15 / 15 | `max_uniform_buffers_per_shader_stage` 12 | sim |
| `GL_MAX_UNIFORM_BLOCK_SIZE` | 65 536 | `max_uniform_buffer_binding_size` 16 KiB | sim |
| `GL_MAX_TEXTURE_SIZE` | 8192 | 8192 (`max_texture_dimension_2d`, que o app sobe) | sim |
| `GL_MAX_COLOR_ATTACHMENTS` | 8 | 8 | sim |
| `GL_MAX_SAMPLES` | 4 | 4 | sim |
| `GL_MAX_VARYING_COMPONENTS` | 128 (÷4 = 32) | `max_inter_stage_shader_variables` 16 | sim |

**Todos os limites do adaptador atendem `downlevel_defaults()` com folga** — no
panfrost, `request_device` com o patch não falha por limite. O que **não** foi
medido é o `wgpu-core` aceitando e desenhando no GLES 3.1: o `--smoke` com
`WGPU_BACKEND=gl` rodou no host **em OpenGL 4.6**, não em GLES, e no aparelho
o app nem abre janela (a imagem de release não tem `cage`/Wayland — §3). O
`wgpu` 30 tem `gles` e `vulkan` nos defaults (verificado em
`wgpu-30.0.2/Cargo.toml`; `egui-wgpu` 0.38 liga `wgpu/default`), e o
`WGPU_BACKEND=gl` força o GL.

Os dois bugs são do upstream (`shyim/openxcloud`) e estão prontos para relato
(a §7 traz um rascunho). Enquanto não corrigidos, o caminho é um patch nosso em
`patches/openxcloud/` + `--present fifo`, ou esperar o upstream.

## 3. O que a imagem tem, e o que falta — por dependência

| Dependência do app | Imagem atual (X55, release) | Onde entra |
| --- | --- | --- |
| `libasound.so.2` | **tem** (ALSA do launcher/engine) | — |
| `libGLESv2`/`libEGL` (panfrost, GLES 3.1) | **tem** | — |
| `/dev/dri/card0` | tem; **exclusivo** (o launcher é dono) | o wrapper precisa do DRM livre, como o `giochi-godot`/`giochi-ports` |
| `libudev.so.1` (gilrs) | **NÃO tem** (só existe com eudev) | `GIOCHI_WITH_GODOT=1` (eudev) **ou** o `.so` em `/user/lib` |
| `libavcodec.so.60`/`libavutil.so.58`/`libswscale.so.7` | **NÃO tem** (sem ffmpeg na imagem) | `BR2_PACKAGE_FFMPEG` (6.1.2 no 2025.02; só decodificador H.264/LGPL) ou 4 MB em `/user/lib` |
| Vulkan | **não tem no release de 22/12/2026** (panvk off, §12.103); desde 26/12/2026 o Mesa 26.3.3 traz PanVK 1.3 na Bifrost v7 (`docs/avaliacao-panvk.md`) | não precisa: o `wgpu` tem GLES e o `WGPU_BACKEND=gl` o força |
| **Compositor** (X11 ou Wayland) | **não tem** (só KMSDRM nu) | `cage` + `wlroots` + wayland + eudev — **já em `config/godot.fragment`** (`GIOCHI_WITH_GODOT=1`) |
| D-Bus + Secret Service (keyring) | **não tem** | `OPENXCLOUD_MEMORY_TOKENS=1` (login por execução) **ou** patch de token store em arquivo |
| Internet | Wi-Fi (X55) ou `giochi-net --usb` | precisa; xCloud é streaming (~ Mbps, não MB local) |

O ponto de desenho mais importante: **a imagem de release não tem cage nem
eudev** — o `config/godot.fragment` existe, mas é opt-in (`GIOCHI_WITH_GODOT=1`
e build do zero; o `build-device.sh` recusa com `KEEP_WORK=1`). É o mesmo
caminho do Godot: `giochi-init → launcher (KMSDRM) → [launcher sai] → cage
(Wayland) → app → sai → launcher volta pelo respawn`. O `giochi-godot` já faz
esse ciclo e é o modelo do wrapper.

## 4. Decodificação de vídeo: software, não rkmpp

O conselho da Gemini dizia que "o FFmpeg precisa estar compilado com rkmpp /
V4L2 M2M". **O app não tem esse caminho.** Lido no fonte (`crates/xcloud-media/src/ffmpeg.rs`):

- `Hwaccel::None` é o **padrão no Linux** (só macOS usa `VideoToolbox` por
  padrão);
- `Hwaccel::Vaapi` é **opt-in** (`render.hardwareDecode` → `settings.rs`;
  `stream.rs:120`): `av_hwdevice_ctx_create(AV_HWDEVICE_TYPE_VAAPI)` no render
  node padrão, e os quadros são **baixados para NV12 na CPU**
  (`av_hwframe_transfer_data`) — o caminho zero-copy é só macOS/Windows;
- não existe `V4L2 M2M`, `V4L2 stateless`, `rkmpp` nem `v4l2-request` em
  nenhum lugar do workspace.

E do lado da imagem: o Buildroot 2025.02 tem `libva` e `libva-intel-driver` —
**não** tem um driver VA-API para o V4L2 stateless do Rockchip (o
`libva-v4l2-request` não está no 2025.02). Ou seja: VAAPI no X55/R35S **não
funciona** hoje; sobra **H.264 em software** na CPU (4× Cortex-A55 no X55).
O app oferece reduzir a carga: `stream.resolutionProfile` aceita `"720p"`
(padrão é `1440p`; o serviço pode entregar menos), e o FSR 1.0 é compute na
GPU (leve). **O fps de decodificação em software no RK3566 não foi medido** —
é o número que decide a usabilidade e só o aparelho dá.

## 5. Controle, áudio e login

- **Controle:** `gilrs` lê evdev via libudev. O `Giochi Gamepad` (virtual,
  17 botões + 4 eixos) é um device evdev comum e deve aparecer. Mas o mapa do
  `gilrs` é o **padrão Xbox** (`South→A, East→B, West→X, North→Y`;
  `crates/xcloud-input/src/native/gilrs_backend.rs:58-74`), enquanto a
  convenção do projeto é **A = `BTN_EAST`** (§12.74) — o mesmo descasamento que
  o SDL gerava sozinho. O app tem a opção **`input.swapAB`** ("Swap A/B") na
  tela de ajustes; o wrapper pode gravar `"swapAB": true` no settings para
  bater com o plástico.
- **Áudio:** `cpal` → ALSA (`libasound`), presente na imagem (rk817).
- **Login:** device code em `https://microsoft.com/devicelogin`; o app tenta
  `open::that_detached` para abrir o navegador e, falhando, mostra o código na
  tela (o usuário digita no celular). Funciona sem navegador no aparelho.
- **Tokens:** `KeyringTokenStore` → `keyring` 4.2 → `zbus-secret-service` no
  Linux; sem D-Bus/Secret Service, as operações de chaveiro falham
  (`Error::TokenStore`). `OPENXCLOUD_MEMORY_TOKENS=1` usa `MemoryTokenStore`
  (documentado em `services.rs:43`; é o que os testes usam) — funciona, ao
  custo de repetir o device code em cada execução. Um patch de store em
  arquivo (trait `TokenStore`/`CredentialBackend` é pequeno) resolve de vez.
- **Config/saves:** `$HOME/.config/openxcloud/settings.json`,
  `$HOME/.local/share/openxcloud/openxcloud.log`. Com `HOME=/user/openxcloud`
  (o mesmo padrão do `giochi-retro`) tudo cai na partição de dados.

## 6. Como seria o empacotamento (e por que o cross-compile da Gemini não serve)

O conselho da Gemini propõe `dpkg --add-architecture arm64` + `.deb` do Ubuntu
e `cargo build --target aarch64-unknown-linux-gnu` no runner. **Não é o jeito
desta árvore** e tem dois problemas concretos: (1) linka contra glibc/ffmpeg do
Ubuntu 24.04 em vez do sysroot do Buildroot — é a classe de defeito que o
`scripts/engine-build.sh` documenta (`libsndio.so.7`/`libwayland-egl` ausentes
no aparelho); (2) o `pkg-config` de multiarch complica o `ffmpeg-sys-next`, que
usa `bindgen` (clang) e pkg-config para **libavcodec/libavutil/libswscale/
libavformat**.

O caminho que segue o padrão do repositório (como `engine-build.sh` e
`retroarch-build.sh`):

1. **Pré-requisito de sysroot:** ffmpeg 6.1.2 (libs + headers + `.pc`) e
   libudev (eudev) para aarch64. libudev vem do `config/godot.fragment`
   (`BR2_PACKAGE_EUDEV=y`, que instala `libudev.so` e `libudev.h` no sysroot no
   próximo build do zero). O ffmpeg pode entrar no fragmento comum
   (`BR2_PACKAGE_FFMPEG=y` com `BR2_PACKAGE_FFMPEG_DECODERS` restrito ao H.264;
   licença LGPL-2.1+ — dinamicamente ligada, como o libasound) **ou** ser
   construído no prefixo do app, se a imagem não puder crescer 4 MB.
2. **Host:** Rust 1.99.1 (rustup — o rust do Buildroot é velho demais para
   edition 2024/1.99) + `rustup target add aarch64-unknown-linux-gnu`,
   `LIBCLANG_PATH` (bindgen do `ffmpeg-sys-next`), e o linker do Buildroot:
   `CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=…-buildroot-linux-gnu-gcc`,
   `PKG_CONFIG_ALLOW_CROSS=1`, `PKG_CONFIG_SYSROOT_DIR=$SYSROOT`,
   `PKG_CONFIG_LIBDIR=$SYSROOT/usr/lib/pkgconfig:$SYSROOT/usr/share/pkgconfig`
   (a regra do §12.54: o `pkg-config` do host não pode responder).
3. **Patch + wrapper:** `patches/openxcloud/0001-limites-gl-e-present-mode.patch`
   (o diff da §2.2, mais o default `fifo` se quiserem), e `giochi-xcloud`
   seguindo o `giochi-godot`: checa `cage`/udev/DRM livre, sobe
   `cage -- $OPENXCLOUD --present fifo` com `WGPU_BACKEND=gl`,
   `OPENXCLOUD_MEMORY_TOKENS=1` (ou store em arquivo, se patchado),
   `HOME=/user/openxcloud` e o settings pré-semeado (`presentMode`, `swapAB`,
   `resolutionProfile: "720p"`).
4. **Tamanho no cartão:** binário 62 MB (ou menos, com `[profile.release]
   debug = 0`/strip), ffmpeg ~4 MB, sem mudar a imagem além do `GIOCHI_WITH_GODOT`.
   Não vai na imagem (GPL-3.0) — vai como app de loja, como o RetroArch.

## 7. Correções ao conselho da Gemini, ponto a ponto

| O que a Gemini disse | O que foi medido |
| --- | --- |
| "FFmpeg precisa estar compilado com suporte a `rkmpp` / V4L2 M2M para não travar a CPU" | o app **não tem** esse caminho: no Linux o padrão é software; VAAPI é opt-in; não há V4L2 M2M/rkmpp no fonte. E o Buildroot 2025.02 não tem driver VA para o Rockchip |
| "`wgpu` prioriza Vulkan; precisará fazer fallback para OpenGL ES 3.1+" | o `wgpu` 30 compila `gles` por padrão, mas o app **quebra no GL** (limites webgl2 zeram compute/storage) e no modo `Immediate`; com o patch de 1 linha + `--present fifo` o GL do host (OpenGL 4.6) dá `smoke: 0 failure(s)`. No X55 os limites do **GLES 3.1 do panfrost** atendem `downlevel_defaults()` com folga (§2.3); o app rodando em GLES de verdade **não foi medido** (a imagem não tem `cage`) |
| "a sessão de janela exige Wayland ou X11; não roda nativo em KMS/DRM; usar `cage`" | **certo**: `winit` só `x11`/`wayland`; o `cage` já está no `config/godot.fragment` (`GIOCHI_WITH_GODOT=1`), mas **não** na imagem de release |
| "cross-compile com `dpkg --add-architecture arm64` e pacotes Ubuntu `:arm64`" | funciona para gerar um binário, mas linka contra glibc/ffmpeg do Ubuntu — o padrão daqui é o sysroot do Buildroot; e `libudev`/`ffmpeg` **não estão** no sysroot atual (eudev vem com `GIOCHI_WITH_GODOT`; ffmpeg é decisão de imagem) |
| "saída em `target/…/release/openxcloud`, colocar na pasta de apps + `.desktop`/manifesto" | o launcher desta árvore não usa `.desktop`: usa `/user/apps/<slug>/metadata.json` + entrypoint (o `giochi-godot`/`giochi-ports` são os moldes) |

Rascunho de issue para o upstream (não aberta daqui — é repo de terceiro; o
texto fica para quem quiser abrir):

> **Two Linux bugs in 0.2.0: default `immediate` present mode panics on
> surfaces without it, and the GL backend requests `downlevel_webgl2_defaults()`
> which zeroes the compute/storage limits `xcloud-gpu` needs.**
> 1. `state.rs` default `present_mode = "immediate"` is passed to
>    `SurfaceConfig` unconditionally → `Requested present mode Immediate is not
>    in the list of supported present modes: [Mailbox, Fifo]` (Vulkan) /
>    `[Fifo]` (GL) and the process aborts (wgpu fatal error handler).
> 2. `main.rs::device_descriptor` uses `Limits::downlevel_webgl2_defaults()` for
>    `Backend::Gl`, so `max_storage_textures_per_shader_stage` and every
>    `max_compute_*` are 0; `VideoRenderer::new` then aborts at
>    `create_bind_group_layout("video.nv12_to_rgba")`:
>    `Too many bindings of type StorageTextures in Stage COMPUTE, limit is 0`.
>    `Limits::downlevel_defaults()` fixes both and `--smoke --present fifo` with
>    `WGPU_BACKEND=gl` gives `smoke: 0 failure(s)` on Mesa.

## 8. O que NÃO foi medido

- **Nada do app rodando no X55**: o probe mediu os **limites** do GLES 3.1 do
  panfrost (§2.3), mas o OpenXCloud não foi executado lá — a imagem de release
  não tem `cage`/Wayland, e não há build aarch64. Nem o `cage` rodando o app,
  nem o fps do H.264 em software na A55, nem stream real (login/device code,
  rede, vídeo, áudio, controle).
- **Build aarch64**: não foi feito (falta ffmpeg/libudev no sysroot do X55; ver
  §6). O tamanho aarch64 deve ficar perto dos 62 MB x86_64, não medido.
- **VAAPI no RK3566**: bloqueado por falta de driver VA (não há
  `libva-v4l2-request` no Buildroot 2025.02).
- **Keyring/Secret Service**: sem D-Bus a imagem não tem; só o
  `OPENXCLOUD_MEMORY_TOKENS=1` foi lido (não exercitado no aparelho).
- **Python não é requisito** (é do empacotamento Ubuntu do `.deb`/CI, não do
  app em runtime).

O que fica preso no teste: `tests/openxcloud.test.mjs` (GPL fora da imagem, o
documento com os números medidos, os dois bugs e o patch, a necessidade do
`cage`/`GIOCHI_WITH_GODOT`, o `--present fifo`, o ffmpeg 6.1.2/SONAMEs, e a
correção do "rkmpp").

## 9. Apêndice: o probe que mediu os limites (§2.3)

Foi um programa C avulso (não versionado — o número e o comando ficam aqui),
compilado com o toolchain do build do X55 e rodado por SSH:

```sh
CC="$HOME/.cache/giochi-system/work/powkiddy-x55/build/host/bin/aarch64-buildroot-linux-gnu-gcc"
$CC -O2 -o /tmp/gl-limits-probe gl-limits-probe.c -lEGL -lGLESv2
scp /tmp/gl-limits-probe root@10.55.0.2:/tmp/ && ssh root@10.55.0.2 /tmp/gl-limits-probe
```

O corpo: `eglGetDisplay(EGL_DEFAULT_DISPLAY)` → `eglInitialize` →
`eglChooseConfig` ES3 (`EGL_PBUFFER_BIT`/`EGL_OPENGL_ES3_BIT`) →
`eglCreateContext` com `EGL_CONTEXT_CLIENT_VERSION=3` →
`eglMakeCurrent(dpy, EGL_NO_SURFACE, EGL_NO_SURFACE, ctx)`; então imprime
`glGetString(GL_RENDERER/GL_VERSION)` e `glGetIntegerv`/`glGetIntegeri_v` das
constantes da tabela do §2.3 (`GL_MAX_VERTEX_SHADER_STORAGE_BLOCKS` 0x90D6,
`GL_MAX_FRAGMENT_SHADER_STORAGE_BLOCKS` 0x90DA, `GL_MAX_VERTEX_IMAGE_UNIFORMS`
0x90CA, `GL_MAX_FRAGMENT_IMAGE_UNIFORMS` 0x90CE, `GL_MAX_SHADER_STORAGE_BLOCK_SIZE`
0x8DE2, `GL_MAX_COMPUTE_SHARED_MEMORY_SIZE` 0x8262,
`GL_MAX_COMPUTE_WORK_GROUP_INVOCATIONS` 0x90EB, `GL_MAX_COMPUTE_WORK_GROUP_COUNT`
0x91BE, `GL_MAX_COMPUTE_WORK_GROUP_SIZE` 0x91BF — as duas últimas indexadas por
`glGetIntegeri_v`). O contexto EGL surfaceless não pede o DRM master: o probe
rodou com o launcher no ar.
