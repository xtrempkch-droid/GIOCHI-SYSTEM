/*
 * giochi-elf-needs — imprime as bibliotecas DT_NEEDED de um ELF64.
 *
 * Por que existe: o `giochi-compat` precisa decidir se um jogo arm64 foi
 * produzido para X11/Wayland (e então sobe o cage + Xwayland) ou se é um
 * binário nativo de KMSDRM (e roda direto). Essa resposta está no cabeçalho
 * dinâmico do ELF, e no aparelho não há `readelf` nem `ldd`.
 *
 * Uso:
 *   giochi-elf-needs <arquivo>
 *
 * Saída: um nome de biblioteca por linha (ex.: libX11.so.6), na ordem do ELF.
 * Elfs estáticos (sem PT_DYNAMIC) ou sem DT_NEEDED saem com 0 e nenhuma linha.
 * Arquivo que não é ELF64 little-endian sai com 1 e uma linha no stderr —
 * quem chamou trata isso como "não é binário ELF" (um script .sh, por exemplo).
 */
#define _POSIX_C_SOURCE 200809L

#include <elf.h>
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define MAX_PHNUM 1024
#define MAX_NEEDED 256
#define MAX_STRSZ (4u * 1024u * 1024u)

static int
ler_tudo(int fd, off_t off, void *buf, size_t n)
{
	unsigned char *p = buf;
	size_t feito = 0;

	if (off < 0)
		return -1;
	while (feito < n) {
		ssize_t r = pread(fd, p + feito, n - feito, off + (off_t)feito);
		if (r < 0) {
			if (errno == EINTR)
				continue;
			return -1;
		}
		if (r == 0)
			return -1;
		feito += (size_t)r;
	}
	return 0;
}

/* Traduz um endereço virtual de DT_STRTAB para offset no arquivo. */
static int
vaddr_para_offset(const Elf64_Phdr *ph, size_t n, uint64_t vaddr, off_t *saida)
{
	size_t i;

	for (i = 0; i < n; i++) {
		uint64_t fim;

		if (ph[i].p_type != PT_LOAD)
			continue;
		fim = ph[i].p_vaddr + ph[i].p_memsz;
		if (vaddr >= ph[i].p_vaddr && vaddr < fim) {
			*saida = (off_t)(ph[i].p_offset + (vaddr - ph[i].p_vaddr));
			return 0;
		}
	}
	return -1;
}

int
main(int argc, char **argv)
{
	const char *caminho;
	Elf64_Ehdr eh;
	Elf64_Phdr ph[MAX_PHNUM];
	Elf64_Dyn dyn;
	uint64_t needed[MAX_NEEDED];
	size_t n_needed = 0;
	uint64_t strtab = 0;
	uint64_t strsz = 0;
	int tem_strtab = 0;
	off_t dyn_off = -1;
	off_t dyn_size = 0;
	off_t str_off = -1;
	char *strs = NULL;
	int fd;
	size_t i;
	int rc = 1;

	if (argc != 2) {
		fprintf(stderr, "uso: giochi-elf-needs <arquivo>\n");
		return 2;
	}
	caminho = argv[1];
	fd = open(caminho, O_RDONLY);
	if (fd < 0) {
		fprintf(stderr, "giochi-elf-needs: nao consegui abrir %s: %s\n",
			caminho, strerror(errno));
		return 1;
	}
	if (ler_tudo(fd, 0, &eh, sizeof(eh)) != 0) {
		fprintf(stderr, "giochi-elf-needs: %s: arquivo curto demais para ELF64\n", caminho);
		goto fim;
	}
	if (memcmp(eh.e_ident, ELFMAG, SELFMAG) != 0) {
		fprintf(stderr, "giochi-elf-needs: %s: nao e ELF\n", caminho);
		goto fim;
	}
	if (eh.e_ident[EI_CLASS] != ELFCLASS64 || eh.e_ident[EI_DATA] != ELFDATA2LSB) {
		fprintf(stderr, "giochi-elf-needs: %s: esperado ELF64 little-endian\n", caminho);
		goto fim;
	}
	if (eh.e_type != ET_EXEC && eh.e_type != ET_DYN) {
		fprintf(stderr, "giochi-elf-needs: %s: tipo %u nao suportado\n",
			caminho, (unsigned)eh.e_type);
		goto fim;
	}
	if (eh.e_phnum == 0 || eh.e_phnum > MAX_PHNUM ||
	    eh.e_phentsize < sizeof(Elf64_Phdr) || eh.e_phoff == 0) {
		/* ELF sem program headers ou com numero improvável: nao ha
		 * como localizar o segmento dinamico com seguranca. */
		fprintf(stderr, "giochi-elf-needs: %s: program headers invalidos\n", caminho);
		goto fim;
	}
	for (i = 0; i < eh.e_phnum; i++) {
		off_t onde = (off_t)eh.e_phoff + (off_t)i * eh.e_phentsize;
		Elf64_Phdr h;

		if (ler_tudo(fd, onde, &h, sizeof(h)) != 0) {
			fprintf(stderr, "giochi-elf-needs: %s: program header %zu truncado\n",
				caminho, i);
			goto fim;
		}
		ph[i] = h;
		if (h.p_type == PT_DYNAMIC) {
			dyn_off = (off_t)h.p_offset;
			dyn_size = (off_t)h.p_filesz;
		}
	}
	if (dyn_off < 0) {
		/* ELF estatico: nao depende de biblioteca compartilhada. */
		rc = 0;
		goto fim;
	}
	if (dyn_size <= 0 || dyn_size > (1 << 20)) {
		fprintf(stderr, "giochi-elf-needs: %s: PT_DYNAMIC de tamanho improvável\n", caminho);
		goto fim;
	}
	for (i = 0; i < (size_t)dyn_size; i += sizeof(dyn)) {
		uint64_t tag, val;

		if (ler_tudo(fd, dyn_off + (off_t)i, &dyn, sizeof(dyn)) != 0)
			break;
		tag = dyn.d_tag;
		val = dyn.d_un.d_val;
		if (tag == DT_NULL)
			break;
		if (tag == DT_NEEDED) {
			if (n_needed < MAX_NEEDED)
				needed[n_needed++] = val;
		} else if (tag == DT_STRTAB) {
			strtab = val;
			tem_strtab = 1;
		} else if (tag == DT_STRSZ) {
			strsz = val;
		}
	}
	if (!tem_strtab || n_needed == 0) {
		rc = 0;
		goto fim;
	}
	if (strsz == 0 || strsz > MAX_STRSZ) {
		fprintf(stderr, "giochi-elf-needs: %s: DT_STRSZ ausente ou grande demais (%llu)\n",
			caminho, (unsigned long long)strsz);
		goto fim;
	}
	if (vaddr_para_offset(ph, eh.e_phnum, strtab, &str_off) != 0) {
		fprintf(stderr, "giochi-elf-needs: %s: DT_STRTAB fora de PT_LOAD\n", caminho);
		goto fim;
	}
	strs = malloc((size_t)strsz + 1);
	if (strs == NULL) {
		fprintf(stderr, "giochi-elf-needs: sem memoria para a tabela de strings\n");
		goto fim;
	}
	if (ler_tudo(fd, str_off, strs, (size_t)strsz) != 0) {
		fprintf(stderr, "giochi-elf-needs: %s: tabela de strings truncada\n", caminho);
		goto fim;
	}
	strs[strsz] = '\0';
	for (i = 0; i < n_needed; i++) {
		if (needed[i] < strsz && memchr(strs + needed[i], '\0', (size_t)(strsz - needed[i])) != NULL)
			printf("%s\n", strs + needed[i]);
	}
	rc = 0;

fim:
	free(strs);
	close(fd);
	return rc;
}
