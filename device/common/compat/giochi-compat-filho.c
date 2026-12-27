/*
 * giochi-compat-filho — executa o jogo e o mata junto com o compositor.
 *
 * Por que existe: o `giochi-compat` roda `cage -- giochi-compat-filho <jogo>`.
 * O cage é o filho direto do launcher; quando o launcher usa a saída de
 * emergência (START+B), ele manda SIGKILL no filho — o cage — e o jogo, que é
 * neto, ficaria órfão segurando o DRM. O `PR_SET_PDEATHSIG(SIGKILL)` faz o
 * kernel matar este processo (que vira o jogo via exec) no instante em que o
 * cage morrer, por qualquer motivo.
 *
 * Uso: giochi-compat-filho <binário> [argumentos...]
 */
#define _POSIX_C_SOURCE 200809L

#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/prctl.h>
#include <unistd.h>

int
main(int argc, char **argv)
{
	pid_t pai;

	if (argc < 2) {
		fprintf(stderr, "uso: giochi-compat-filho <binario> [argumentos...]\n");
		return 2;
	}
	/* Depois do prctl, se o pai ja tiver morrido antes, o sinal nao vem:
	 * conferir getppid() fecha a janela. */
	pai = getppid();
	if (prctl(PR_SET_PDEATHSIG, SIGKILL) != 0) {
		fprintf(stderr, "giochi-compat-filho: prctl(PR_SET_PDEATHSIG) falhou: %s\n",
			strerror(errno));
		return 1;
	}
	if (getppid() != pai) {
		fprintf(stderr, "giochi-compat-filho: o pai morreu antes de eu comecar\n");
		return 1;
	}
	execvp(argv[1], argv + 1);
	fprintf(stderr, "giochi-compat-filho: nao consegui executar %s: %s\n",
		argv[1], strerror(errno));
	return 127;
}
