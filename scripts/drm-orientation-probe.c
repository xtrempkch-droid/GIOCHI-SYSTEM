// ============================================================
// drm-orientation-probe — qual rotação o sistema está dizendo?
// ============================================================
//
// Issue #22: o `fb0/rotate` diz 0 com o console girado em 3, e nenhum cliente
// KMS tem como saber a rotação sem ler `fbcon/rotate`. A pergunta que os apps
// fazem ("para onde eu giro?") tem QUATRO respostas possíveis nesta árvore, e
// elas podem divergir em silêncio:
//
//   1. a propriedade DRM `panel orientation` do conector — é o caminho que o
//      kernel faz a partir do `rotation` do device tree
//      (`of_drm_get_panel_orientation` → `drm_connector_set_orientation_from_panel`);
//   2. `/sys/class/graphics/fbcon/rotate` — o que o fbcon fez com a tela;
//   3. `rotation` no device tree (graus ANTI-horários);
//   4. `/etc/giochi/rotacao` — o contrato que este projeto publica para apps.
//
// Esta sonda lê as quatro no aparelho e diz se concordam. Ela existe porque as
// três primeiras vezes em que a rotação foi "resolvida" por dedução, uma das
// fontes estava mentindo (§12.88).
//
// ## Por que NÃO usar `fb0/rotate`
//
// `/sys/class/graphics/fb0/rotate` é o `var.rotate` do fbdev. O emulador DRM do
// fbdev deixa esse campo em 0 (`drm_fb_helper.c:1208`) e quem gira é a camada
// `fbcon` — então o arquivo responde 0 num console girado, e quem confia nele
// desenha deitado. Medido na X55 em 03/12/2026.
//
// ## O que a sonda NÃO faz
//
// Não muda nada: só lê. Pode rodar com o launcher no ar (não precisa do DRM
// master), diferente das sondas de flip/GLES.

#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include <xf86drm.h>
#include <xf86drmMode.h>

#define CAMINHO_FBCON "/sys/class/graphics/fbcon/rotate"
#define CAMINHO_CONTRATO "/etc/giochi/rotacao"
#define CAMINHO_CMDLine "/proc/cmdline"

static int ler_inteiro(const char *caminho, long *saida) {
    FILE *f = fopen(caminho, "r");
    if (!f) return -1;
    long v = 0;
    int ok = fscanf(f, "%ld", &v);
    fclose(f);
    if (ok != 1) return -1;
    *saida = v;
    return 0;
}

static int ler_texto(const char *caminho, char *buf, size_t tam) {
    FILE *f = fopen(caminho, "r");
    if (!f) return -1;
    size_t n = fread(buf, 1, tam - 1, f);
    fclose(f);
    buf[n] = 0;
    return 0;
}

// O `rotation` do device tree é u32 BIG-ENDIAN. Ler com a endianness da CPU
// devolveria 0x0e010000 para 270 — e o valor passaria por "plausível" se
// ninguém olhasse (§12.88).
static int ler_rotacao_dt(long *graus, char *onde, size_t tam_onde) {
    static const char *bases[] = {"/proc/device-tree/dsi@fe060000/panel@0",
                                  "/proc/device-tree"};
    for (size_t i = 0; i < sizeof(bases) / sizeof(bases[0]); i++) {
        char caminho[256];
        snprintf(caminho, sizeof(caminho), "%s/rotation", bases[i]);
        int fd = open(caminho, O_RDONLY);
        if (fd < 0) continue;
        unsigned char b[4];
        ssize_t n = read(fd, b, sizeof(b));
        close(fd);
        if (n != 4) continue;
        *graus = ((long)b[0] << 24) | ((long)b[1] << 16) | ((long)b[2] << 8) | (long)b[3];
        snprintf(onde, tam_onde, "%s", caminho);
        return 0;
    }
    return -1;
}

static int ler_contrato(long *graus, char *origem, size_t tam_origem) {
    FILE *f = fopen(CAMINHO_CONTRATO, "r");
    if (!f) return -1;
    char linha[128];
    int achou = 0;
    origem[0] = 0;
    while (fgets(linha, sizeof(linha), f)) {
        long v;
        if (sscanf(linha, "graus=%ld", &v) == 1) {
            *graus = v;
            achou = 1;
        } else if (strncmp(linha, "origem=", 7) == 0) {
            snprintf(origem, tam_origem, "%.*s", (int)tam_origem - 1, linha + 7);
            size_t n = strlen(origem);
            while (n && (origem[n - 1] == '\n' || origem[n - 1] == '\r')) origem[--n] = 0;
        }
    }
    fclose(f);
    return achou ? 0 : -1;
}

int main(void) {
    printf("rotação — as quatro fontes\n");
    printf("────────────────────────────────────────────────────────\n");

    // 1. a propriedade DRM do conector.
    long drm_graus = -1;
    int fd = open("/dev/dri/card0", O_RDWR);
    if (fd < 0) {
        printf("DRM          : não abriu /dev/dri/card0 (%s)\n", strerror(errno));
    } else {
        drmModeRes *res = drmModeGetResources(fd);
        if (!res) {
            printf("DRM          : drmModeGetResources falhou\n");
        } else {
            for (int i = 0; i < res->count_connectors; i++) {
                drmModeConnector *c = drmModeGetConnector(fd, res->connectors[i]);
                if (!c) continue;
                const int ligado = (c->connection == DRM_MODE_CONNECTED);
                printf("conector %-3u : %s\n", c->connector_id,
                       ligado ? "connected" : "disconnected");
                drmModeObjectProperties *props = drmModeObjectGetProperties(
                    fd, c->connector_id, DRM_MODE_OBJECT_CONNECTOR);
                if (props) {
                    for (uint32_t p = 0; p < props->count_props; p++) {
                        drmModePropertyRes *pr = drmModeGetProperty(fd, props->props[p]);
                        if (!pr) continue;
                        if (strcmp(pr->name, "panel orientation") == 0) {
                            const uint64_t v = props->prop_values[p];
                            const char *nome = "?";
                            for (int e = 0; e < pr->count_enums; e++)
                                if ((uint64_t)pr->enums[e].value == v) nome = pr->enums[e].name;
                            printf("  panel orientation = %llu \"%s\"",
                                   (unsigned long long)v, nome);
                            // A enumeração do DRM: 0 normal, 1 upside down,
                            // 2 left side up (270), 3 right side up (90).
                            const long mapa[4] = {0, 180, 270, 90};
                            if (v < 4) {
                                drm_graus = mapa[v];
                                printf(" → %ld°", drm_graus);
                            }
                            printf("\n");
                        }
                        drmModeFreeProperty(pr);
                    }
                    drmModeFreeObjectProperties(props);
                }
                drmModeFreeConnector(c);
            }
            drmModeFreeResources(res);
        }
        close(fd);
    }

    // 2. o que o console fez.
    long fbcon = -1;
    if (ler_inteiro(CAMINHO_FBCON, &fbcon) == 0)
        printf("fbcon/rotate : %ld (× 90 = %ld°)\n", fbcon, fbcon * 90);
    else
        printf("fbcon/rotate : ausente (o fbcon não assumiu a tela)\n");

    // 3. o device tree.
    long dt_graus = -1;
    char dt_onde[256] = "";
    if (ler_rotacao_dt(&dt_graus, dt_onde, sizeof(dt_onde)) == 0)
        printf("DT rotation  : %ld°  (%s)\n", dt_graus, dt_onde);
    else
        printf("DT rotation  : ausente — o DTS deste aparelho não declara painel\n");

    // 4. o contrato do projeto.
    long contrato = -1;
    char origem[128] = "";
    if (ler_contrato(&contrato, origem, sizeof(origem)) == 0)
        printf("%s: graus=%ld origem=%s\n", CAMINHO_CONTRATO, contrato,
               origem[0] ? origem : "?");
    else
        printf("%s: ausente (build anterior ao contrato)\n", CAMINHO_CONTRATO);

    // O `fb0/rotate` fica de fora de propósito: ele NÃO é a rotação do
    // console, e mostrar o valor convidaria à leitura errada. Quem quiser
    // vê-lo: cat /sys/class/graphics/fb0/rotate.
    char cmdline[4096];
    if (ler_texto(CAMINHO_CMDLine, cmdline, sizeof(cmdline)) == 0) {
        if (strstr(cmdline, "fbcon=rotate") != NULL) {
            printf("\nAVISO: a cmdline ainda carrega `fbcon=rotate:` — é a\n"
                   "       segunda fonte que mascarava o DTB (§12.88).\n");
        }
    }

    printf("────────────────────────────────────────────────────────\n");

    // O veredito. A comparação que importa é DT × fbcon (o kernel) e
    // DT × contrato (o build); o DRM é a terceira opinião sobre o mesmo fato.
    int problema = 0;
    if (dt_graus >= 0 && fbcon >= 0 && dt_graus != fbcon * 90) {
        printf("DIVERGE: o DTB diz %ld° e o fbcon está em %ld° (rotate=%ld).\n",
               dt_graus, fbcon * 90, fbcon);
        printf("         alguma cmdline `fbcon=rotate:` ou override sobrou —\n");
        printf("         o kernel segue a cmdline, não o device tree.\n");
        problema = 1;
    }
    if (dt_graus >= 0 && contrato >= 0 && dt_graus != contrato) {
        printf("DIVERGE: o DTB diz %ld° e %s diz %ld° — contrato de build velho.\n",
               dt_graus, CAMINHO_CONTRATO, contrato);
        problema = 1;
    }
    if (dt_graus >= 0 && drm_graus >= 0 && dt_graus != drm_graus) {
        printf("DIVERGE: o DTB diz %ld° e a propriedade DRM diz %ld°.\n",
               dt_graus, drm_graus);
        printf("         o driver do painel não está repassando a orientação.\n");
        problema = 1;
    }
    if (!problema) {
        if (dt_graus >= 0)
            printf("OK: DTB %ld° = fbcon %ld = DRM %ld° = contrato %ld°.\n",
                   dt_graus, fbcon, drm_graus, contrato);
        else
            printf("OK: sem painel declarado no DT — nada a girar (0°).\n");
    }
    printf("\nPara apps: o caminho estável é /etc/giochi/rotacao (ou a\n"
           "propriedade DRM \"panel orientation\"); `fb0/rotate` NÃO serve.\n");
    return problema;
}
