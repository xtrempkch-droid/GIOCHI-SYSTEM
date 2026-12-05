/*
 * drm-capture — captura o framebuffer ATIVO do scanout para um PPM.
 *
 * ## Por que este programa existe
 *
 * A pergunta que ele responde é "o que está NA TELA, e em que orientação?" —
 * e nem o `/dev/fb0` nem o `read_pixels` de um app respondem por ela:
 *
 *   - `/dev/fb0` é o emulador de fbdev do `drm_fb_helper`. Com um cliente KMS
 *     master no ar, ele **não reflete o scanout** (é um buffer próprio, e o
 *     `drm_fb_helper` deixa `var.rotate = 0`). Medido no X55 em 03/12/2026.
 *   - `glReadPixels` devolve o conteúdo a partir de (0,0) do **viewport**, não
 *     do scanout — quem mede *posição* por ele erra (§12.35).
 *
 * O que vale é o CRTC: `drmModeGetCrtc` devolve o FB que está sendo escaneado
 * naquele instante, e o `drmModeMapDumb` dá o mapa de pixels dele.
 *
 * ## Para que serve, concretamente
 *
 * Provar — não deduzir — se a imagem está girada. As duas formas de olhar o
 * PPM que funcionam (e a que NÃO funciona):
 *
 *   | Medida | Vale? |
 *   | --- | --- |
 *   | tamanho do buffer (720x1280 × 1280x720) | sim |
 *   | orientação das bandas de conteúdo (horizontal × vertical) | sim |
 *   | porcentagem de pixel não-preto | sim |
 *   | "o texto está legível" | não — isso só o olho |
 *
 * O truque das bandas mora no `--bandas`: ele percorre as linhas e as colunas e
 * conta quantas têm conteúdo. Conteúdo composto para o buffer de 720 de largura
 * (retrato) dá bandas **horizontais**; composto para 1280 (paisagem girada e
 * depois apresentado) dá bandas **verticais** no buffer. É a mesma leitura que
 * o §12.88 fez à mão e que este programa agora faz por número.
 *
 * ## O que ele NÃO faz
 *
 * Não pega o DRM master: abre o card, lê o CRTC e fecha. Roda com o launcher no
 * ar — diferente das sondas de flip e de GLES, que precisam do master (§12.45).
 */

#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

#include <xf86drm.h>
#include <xf86drmMode.h>

static void uso(const char *prog)
{
	fprintf(stderr,
		"uso: %s [--card /dev/dri/card0] [--out arquivo.ppm] [--bandas]\n"
		"\n"
		"  Captura o framebuffer ATIVO do scanout (o do CRTC) para um PPM.\n"
		"  --bandas  mede a orientação do conteúdo: conta linhas e colunas\n"
		"            com pixel não-preto e diz se as bandas são horizontais\n"
		"            (buffer retrato) ou verticais (conteúdo girado).\n",
		prog);
}

/* Conta quantos pixels de uma linha ou coluna não são pretos. `passo` é o
 * deslocamento entre um pixel e o PRÓXIMO da mesma varredura: `bpp` ao longo de
 * uma linha, `stride` ao longo de uma coluna. Passar `bpp` na coluna anda
 * dentro da mesma linha e devolve 0 — medido em 05/12/2026: 1080 de 1280 linhas
 * com conteúdo e "0 de 720 colunas", que é impossível e denunciou o erro. */
static int tem_conteudo(const uint8_t *p, unsigned n, unsigned passo)
{
	unsigned i;
	for (i = 0; i < n; i++) {
		const uint8_t *q = p + (size_t)i * passo;
		/* RGB565 ou XRGB8888: se QUALQUER componente passa de 8, é conteúdo.
		 * Conservador de propósito — fundo preto puro dá 0. */
		if (q[0] > 8 || q[1] > 8 || q[2] > 8)
			return 1;
	}
	return 0;
}

int main(int argc, char **argv)
{
	const char *card = "/dev/dri/card0";
	const char *out = "/tmp/scanout.ppm";
	int bandas = 0;
	int i, fd;
	drmModeRes *res = NULL;
	drmModeCrtc *crtc = NULL;
	drmModeFB *fb = NULL;
	struct drm_mode_map_dumb map = {0};
	uint8_t *pix = MAP_FAILED;
	FILE *f = NULL;
	int rc = 1;
	unsigned bpp, stride;
	uint64_t tamanho;

	for (i = 1; i < argc; i++) {
		if (!strcmp(argv[i], "--card") && i + 1 < argc)
			card = argv[++i];
		else if (!strcmp(argv[i], "--out") && i + 1 < argc)
			out = argv[++i];
		else if (!strcmp(argv[i], "--bandas"))
			bandas = 1;
		else if (!strcmp(argv[i], "--help") || !strcmp(argv[i], "-h")) {
			uso(argv[0]);
			return 0;
		} else {
			uso(argv[0]);
			return 2;
		}
	}

	fd = open(card, O_RDWR | O_CLOEXEC);
	if (fd < 0) {
		fprintf(stderr, "drm-capture: não abri %s: %s\n", card, strerror(errno));
		return 1;
	}

	res = drmModeGetResources(fd);
	if (!res) {
		fprintf(stderr, "drm-capture: drmModeGetResources falhou: %s\n", strerror(errno));
		goto fim;
	}

	/* O CRTC com um FB ativo é o que está na tela. Se mais de um estiver
	 * ligado (dois monitores), pega o primeiro — este aparelho tem um painel. */
	for (i = 0; i < res->count_crtcs; i++) {
		drmModeCrtc *c = drmModeGetCrtc(fd, res->crtcs[i]);
		if (!c)
			continue;
		if (c->buffer_id && c->mode_valid) {
			crtc = c;
			break;
		}
		drmModeFreeCrtc(c);
	}
	if (!crtc) {
		fprintf(stderr, "drm-capture: nenhum CRTC com framebuffer ativo.\n"
			"             (tela apagada, ou o driver não expõe o FB do scanout)\n");
		goto fim;
	}

	fb = drmModeGetFB(fd, crtc->buffer_id);
	if (!fb) {
		fprintf(stderr, "drm-capture: drmModeGetFB(%u) falhou: %s\n",
			crtc->buffer_id, strerror(errno));
		goto fim;
	}

	bpp    = fb->bpp / 8;
	stride = fb->pitch;
	tamanho = (uint64_t)stride * fb->height;

	printf("crtc %u: fb %u  %ux%u  bpp=%u  pitch=%u\n",
	       crtc->crtc_id, fb->fb_id, fb->width, fb->height, fb->bpp, fb->pitch);

	map.handle = fb->handle;
	if (drmIoctl(fd, DRM_IOCTL_MODE_MAP_DUMB, &map) < 0) {
		fprintf(stderr, "drm-capture: MAP_DUMB falhou: %s\n", strerror(errno));
		goto fim;
	}
	pix = mmap(NULL, tamanho, PROT_READ, MAP_SHARED, fd, map.offset);
	if (pix == MAP_FAILED) {
		fprintf(stderr, "drm-capture: mmap falhou: %s\n", strerror(errno));
		goto fim;
	}

	/* PPM P6 é o formato que o host lê sem biblioteca nenhuma. Converte
	 * XRGB8888 (o formato que os apps desta árvore usam) para RGB. */
	f = fopen(out, "wb");
	if (!f) {
		fprintf(stderr, "drm-capture: não escrevi %s: %s\n", out, strerror(errno));
		goto fim;
	}
	fprintf(f, "P6\n%u %u\n255\n", fb->width, fb->height);
	for (uint32_t y = 0; y < fb->height; y++) {
		const uint8_t *linha = pix + (size_t)y * stride;
		for (uint32_t x = 0; x < fb->width; x++) {
			const uint8_t *q = linha + (size_t)x * bpp;
			/* XRGB8888 little-endian: B G R X */
			uint8_t rgb[3] = { q[2], q[1], q[0] };
			fwrite(rgb, 1, 3, f);
		}
	}
	fclose(f);
	f = NULL;
	printf("escrito: %s (%ux%u)\n", out, fb->width, fb->height);

	if (bandas) {
		unsigned linhas = 0, colunas = 0;
		for (uint32_t y = 0; y < fb->height; y++)
			linhas += tem_conteudo(pix + (size_t)y * stride, fb->width, bpp);
		/* Na coluna o salto entre pixels é o PITCH da linha, não `bpp`:
		 * com `bpp` a varredura nunca sai da primeira linha e o resultado é
		 * sempre 0 — o defeito que esta correção fecha. */
		for (uint32_t x = 0; x < fb->width; x++)
			colunas += tem_conteudo(pix + (size_t)x * bpp, fb->height, stride);

		printf("conteudo: %u de %u linhas, %u de %u colunas\n",
		       linhas, fb->height, colunas, fb->width);

		/* A leitura: conteúdo composto para o buffer RETRATO (720 de largura)
		 * ocupa poucas linhas e a largura toda — bandas horizontais. Composto
		 * para 1280 e apresentado girado, ocupa poucas COLUNAS e a altura toda
		 * — bandas verticais no buffer. O número que separa os dois é a razão
		 * entre as duas coberturas. */
		if (fb->height > fb->width) {
			double fl = (double)linhas / fb->height;
			double fc = (double)colunas / fb->width;
			printf("orientacao: %s (linhas %.0f%% / colunas %.0f%%)\n",
			       fl > fc ? "bandas HORIZONTAIS — conteudo composto para o buffer retrato"
			               : "bandas VERTICAIS — conteudo girado no buffer",
			       fl * 100.0, fc * 100.0);
		} else {
			printf("orientacao: buffer paisagem (%ux%u) — nada a girar\n",
			       fb->width, fb->height);
		}
	}

	rc = 0;

fim:
	if (f)
		fclose(f);
	if (pix != MAP_FAILED)
		munmap(pix, tamanho);
	if (fb)
		drmModeFreeFB(fb);
	if (crtc)
		drmModeFreeCrtc(crtc);
	if (res)
		drmModeFreeResources(res);
	close(fd);
	return rc;
}
