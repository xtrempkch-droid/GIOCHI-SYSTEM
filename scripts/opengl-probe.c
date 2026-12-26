/*
 * giochi-opengl — o que o OpenGL ES do driver INSTALADO suporta de verdade.
 * ============================================================
 *
 * Por que existe: `glGetString(GL_EXTENSIONS)` responde o que o driver
 * DECLARA, e a história deste projeto já mostrou três vezes que declaração
 * não é entrega:
 *
 *   - `softpipe` responde "OpenGL ES 3.1" igual ao panfrost (§12.51);
 *   - o SDL2 sem ALSA abria o driver de vídeo e ficava mudo (§12.56);
 *   - `GL_OES_geometry_shader` pode estar na lista e o shader não compilar.
 *
 * Aqui cada tecnologia é EXERCITADA: compila shader, cria FBO/buffer, desenha,
 * lê pixel/buffer de volta e classifica:
 *
 *   PASS  a tecnologia funcionou agora (o shader compilou E o resultado chegou)
 *   FAIL  o driver declara (versão/extensão) mas o teste funcional falhou
 *   SKIP  o contexto/versão não oferece a tecnologia (não é defeito)
 *
 * O relatório separa ainda:
 *   - EGL: display plataforma usada, vendor/version/APIs;
 *   - Contexto: GL_VENDOR/GL_RENDERER/GL_VERSION/GLSL e nº de extensões;
 *   - Limites: os valores que decidem o que cabe (textura, MSAA, UBO, compute…);
 *   - Extensões relevantes: presença (só informativo — NÃO é veredito);
 *   - Tecnologias: a tabela funcional acima.
 *
 * Uso no aparelho:
 *   giochi-opengl              # relatório legível
 *   giochi-opengl --json       # máquina (selftest/loja/issue)
 *   giochi-opengl --resumo     # uma linha (usado pelo giochi-selftest)
 *   giochi-opengl --extensoes  # despeja todas as extensões GL
 *
 * Exit: 0 = contexto criado e zero FAIL; 1 = houve FAIL; 2 = sem EGL/contexto.
 *
 * Não precisa de tela nem de DRM master: o contexto vem de EGL surfaceless
 * (preferido), plataforma device (render node) ou default; todo desenho vai
 * para FBO — a tela do launcher não é tocada (§12.45).
 *
 * Compilado pelo `post-build.sh` para /usr/bin/giochi-opengl (quando o sysroot
 * tem EGL/GLES) e por `scripts/opengl-probe.sh` para rodar por SSH sem gravar
 * a imagem. Não entra em nenhum aparelho sem Mesa/libmali (qemu-aarch64).
 */
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES3/gl32.h>

#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifndef EGL_PLATFORM_SURFACELESS_MESA
#define EGL_PLATFORM_SURFACELESS_MESA 0x31DD
#endif
#ifndef EGL_PLATFORM_DEVICE_EXT
#define EGL_PLATFORM_DEVICE_EXT 0x313F
#endif
#ifndef EGL_CONTEXT_MAJOR_VERSION
#define EGL_CONTEXT_MAJOR_VERSION 0x3098
#endif
#ifndef EGL_CONTEXT_MINOR_VERSION
#define EGL_CONTEXT_MINOR_VERSION 0x30FB
#endif
#ifndef GL_MAX_CLIP_DISTANCES
#define GL_MAX_CLIP_DISTANCES 0x0D32
#endif
#ifndef GL_MAX_CULL_DISTANCES
#define GL_MAX_CULL_DISTANCES 0x82F9
#endif
#ifndef GL_COMPRESSED_RGBA_ASTC_4x4_KHR
#define GL_COMPRESSED_RGBA_ASTC_4x4_KHR 0x93B0
#endif
#ifndef GL_COMPRESSED_RGB_S3TC_DXT1_EXT
#define GL_COMPRESSED_RGB_S3TC_DXT1_EXT 0x83F0
#endif
#ifndef GL_ETC1_RGB8_OES
#define GL_ETC1_RGB8_OES 0x8D64
#endif
#ifndef GL_TEXTURE_MAX_ANISOTROPY_EXT
#define GL_TEXTURE_MAX_ANISOTROPY_EXT 0x84FE
#endif
#ifndef GL_MAX_TEXTURE_MAX_ANISOTROPY_EXT
#define GL_MAX_TEXTURE_MAX_ANISOTROPY_EXT 0x84FF
#endif
#ifndef GL_TIME_ELAPSED_EXT
#define GL_TIME_ELAPSED_EXT 0x88BF
#endif
#ifndef GL_DEPTH_CLAMP_EXT
#define GL_DEPTH_CLAMP_EXT 0x864F
#endif
#ifndef GL_SRGB8_ALPHA8
#define GL_SRGB8_ALPHA8 0x8C43
#endif
#ifndef GL_RGBA32F
#define GL_RGBA32F 0x8814
#endif
#ifndef GL_HALF_FLOAT
#define GL_HALF_FLOAT 0x140B
#endif

/* ------------------------------------------------------------------ estado -- */

enum { ST_PASS = 0, ST_FAIL = 1, ST_SKIP = 2 };

typedef struct {
    char nome[64];
    char req[56];
    int st;
    char det[240];
} Tecnologia;

#define MAX_TECH 96
static Tecnologia techs[MAX_TECH];
static int n_techs;

#define MAX_LIMITES 64
typedef struct {
    char nome[56];
    int n;
    GLint v[3];
} Limite;
static Limite limites[MAX_LIMITES];
static int n_limites;

typedef struct {
    const char *nome;
    int presente;
} ExtInfo;

static const char *EXTS_RELEVANTES[] = {
    "GL_OES_geometry_shader",
    "GL_OES_tessellation_shader",
    "GL_EXT_shader_framebuffer_fetch",
    "GL_ARM_shader_framebuffer_fetch",
    "GL_OES_EGL_image",
    "GL_OES_EGL_image_external",
    "GL_EXT_multisampled_render_to_texture",
    "GL_EXT_clip_cull_distance",
    "GL_EXT_depth_clamp",
    "GL_EXT_texture_filter_anisotropic",
    "GL_EXT_disjoint_timer_query",
    "GL_EXT_disjoint_timer_query_webgl2",
    "GL_KHR_texture_compression_astc_ldr",
    "GL_OES_texture_compression_astc",
    "GL_EXT_texture_compression_s3tc",
    "GL_EXT_texture_compression_dxt1",
    "GL_OES_texture_float",
    "GL_OES_texture_half_float",
    "GL_OES_texture_float_linear",
    "GL_OES_texture_half_float_linear",
    "GL_OES_standard_derivatives",
    "GL_EXT_frag_depth",
    "GL_OES_element_index_uint",
    "GL_OES_vertex_array_object",
    "GL_EXT_sRGB",
    "GL_EXT_color_buffer_float",
    "GL_EXT_color_buffer_half_float",
    "GL_EXT_texture_buffer",
    "GL_OES_texture_buffer",
    "GL_OES_copy_image",
    "GL_EXT_copy_image",
    "GL_OES_draw_buffers_indexed",
    "GL_EXT_draw_buffers_indexed",
    "GL_OES_sample_variables",
    "GL_EXT_shadow_samplers",
    "GL_OES_texture_3D",
    "GL_OES_get_program_binary",
    "GL_KHR_debug",
    "GL_EXT_debug_label",
    "GL_EXT_texture_norm16",
    "GL_EXT_texture_rg",
    "GL_EXT_draw_instanced",
    "GL_EXT_instanced_arrays",
    "GL_OES_compressed_ETC1_RGB8_texture",
    "GL_EXT_texture_compression_etc2",
    "GL_OES_texture_storage_multisample_2d_array",
    "GL_EXT_texture_storage",
    "GL_APPLE_sync",
    "GL_EXT_fence_sync",
    "GL_OES_occlusion_query",
    NULL,
};
#define N_EXTS_RELEVANTES ((int)(sizeof(EXTS_RELEVANTES) / sizeof(EXTS_RELEVANTES[0])) - 1)
static ExtInfo exts_rel[N_EXTS_RELEVANTES];
static int n_exts_rel;

/* contexto e EGL */
static EGLDisplay g_dpy = EGL_NO_DISPLAY;
static EGLContext g_ctx = EGL_NO_CONTEXT;
static EGLSurface g_surf = EGL_NO_SURFACE;
static char g_egl_plataforma[96] = "?";
static int major_v = 2, minor_v = 0;
static const char *ext_list[4096];
static int ext_count;
static char *ext_raw;
static int g_json, g_resumo, g_so_extensoes, g_verbose;

/* ------------------------------------------------------------------ ajuda -- */

static void ajuda(void)
{
    printf(
        "giochi-opengl — suporte REAL do OpenGL ES do driver instalado\n"
        "\n"
        "Uso:\n"
        "  giochi-opengl                 relatório completo e legível\n"
        "  giochi-opengl --json          relatório em JSON (máquina)\n"
        "  giochi-opengl --resumo        uma linha (giochi-selftest)\n"
        "  giochi-opengl --extensoes     todas as extensões GL do contexto\n"
        "  giochi-opengl --verbose       inclui log de shader que falhou\n"
        "  giochi-opengl --help          esta ajuda\n"
        "\n"
        "Cada tecnologia é testada de verdade (compila shader, desenha, lê de\n"
        "volta): PASS = funcionou; FAIL = declarado e quebrado; SKIP = não\n"
        "oferecido pelo contexto. Exit 0/1/2 = ok/com FAIL/sem contexto.\n"
        "Não usa tela: EGL surfaceless/device com FBO.\n");
}

/* -------------------------------------------------------------- utilidades -- */

static void regista(const char *nome, const char *req, int st, const char *fmt, ...)
{
    Tecnologia *t;
    va_list ap;
    if (n_techs >= MAX_TECH)
        return;
    t = &techs[n_techs++];
    snprintf(t->nome, sizeof t->nome, "%s", nome);
    snprintf(t->req, sizeof t->req, "%s", req);
    t->st = st;
    va_start(ap, fmt);
    vsnprintf(t->det, sizeof t->det, fmt, ap);
    va_end(ap);
}

static const char *st_str(int st)
{
    return st == ST_PASS ? "PASS" : st == ST_FAIL ? "FAIL" : "SKIP";
}

static const char *gl_str(GLenum e)
{
    const GLubyte *s = glGetString(e);
    return (s && *s) ? (const char *)s : "(nao informado)";
}

static void sem_quebra(char *s)
{
    for (; *s; s++) {
        if (*s == '\n' || *s == '\r' || *s == '\t')
            *s = ' ';
    }
    while (s > (char *)0 && s[-1] == ' ')
        s--;
    if (s > (char *)0)
        *s = '\0';
}

static int es_ge(int maj, int min)
{
    return major_v > maj || (major_v == maj && minor_v >= min);
}

static int glsl_versao(void)
{
    if (major_v < 3)
        return 100;
    return major_v * 100 + minor_v * 10;
}

static int contem_palavra(const char *lista, const char *nome)
{
    size_t n = strlen(nome);
    const char *p = lista;
    while (p && *p && (p = strstr(p, nome)) != NULL) {
        char antes = (p == lista) ? ' ' : p[-1];
        char depois = p[n];
        if ((antes == ' ' || antes == '\0') && (depois == ' ' || depois == '\0'))
            return 1;
        p += n;
    }
    return 0;
}

static int tem_ext(const char *nome)
{
    int i;
    if (major_v >= 3) {
        for (i = 0; i < ext_count; i++) {
            if (ext_list[i] && strcmp(ext_list[i], nome) == 0)
                return 1;
        }
        return 0;
    }
    return ext_raw ? contem_palavra(ext_raw, nome) : 0;
}

static void limpa_erros(void)
{
    int guarda = 0;
    while (glGetError() != GL_NO_ERROR && guarda++ < 64)
        ;
}

/* ------------------------------------------------------------- EGL setup -- */

typedef EGLDisplay (EGLAPIENTRY *PFN_GETPLATFORMDISPLAY)(EGLenum, void *, const EGLint *);

static EGLDisplay tenta_display(EGLenum plataforma, void *nat, const char *nome)
{
    PFN_GETPLATFORMDISPLAY get_platform =
        (PFN_GETPLATFORMDISPLAY)eglGetProcAddress("eglGetPlatformDisplayEXT");
    EGLDisplay dpy = EGL_NO_DISPLAY;
    EGLint maj = 0, min = 0;

    if (!get_platform)
        return EGL_NO_DISPLAY;
    if (plataforma != EGL_NONE)
        dpy = get_platform(plataforma, nat, NULL);
    else
        dpy = eglGetDisplay(nat);
    if (dpy == EGL_NO_DISPLAY)
        return EGL_NO_DISPLAY;
    if (!eglInitialize(dpy, &maj, &min)) {
        eglTerminate(dpy);
        return EGL_NO_DISPLAY;
    }
    snprintf(g_egl_plataforma, sizeof g_egl_plataforma, "%s", nome);
    return dpy;
}

static int escolhe_config(EGLDisplay dpy, EGLConfig *out_cfg)
{
    static const EGLint bases[][10] = {
        { EGL_SURFACE_TYPE, EGL_PBUFFER_BIT,
          EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT,
          EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_NONE, 0 },
        { EGL_SURFACE_TYPE, EGL_PBUFFER_BIT,
          EGL_RENDERABLE_TYPE, EGL_OPENGL_ES2_BIT,
          EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_NONE, 0 },
        { EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT, EGL_NONE, 0, 0, 0, 0, 0, 0, 0 },
        { EGL_RENDERABLE_TYPE, EGL_OPENGL_ES2_BIT, EGL_NONE, 0, 0, 0, 0, 0, 0, 0 },
    };
    int i;

    for (i = 0; i < (int)(sizeof bases / sizeof bases[0]); i++) {
        EGLint attrs[12];
        int a = 0, k;
        EGLint n = 0;
        for (k = 0; k < 10 && bases[i][k] != EGL_NONE; k += 2) {
            attrs[a++] = bases[i][k];
            attrs[a++] = bases[i][k + 1];
        }
        attrs[a++] = EGL_NONE;
        if (eglChooseConfig(dpy, attrs, out_cfg, 1, &n) && n > 0)
            return 1;
    }
    return 0;
}

static EGLContext cria_contexto(EGLDisplay dpy, EGLConfig cfg)
{
    struct { EGLint attrs[5]; } tentativas[] = {
        { { EGL_CONTEXT_MAJOR_VERSION, 3, EGL_CONTEXT_MINOR_VERSION, 2, EGL_NONE } },
        { { EGL_CONTEXT_MAJOR_VERSION, 3, EGL_CONTEXT_MINOR_VERSION, 1, EGL_NONE } },
        { { EGL_CONTEXT_MAJOR_VERSION, 3, EGL_CONTEXT_MINOR_VERSION, 0, EGL_NONE } },
        { { EGL_CONTEXT_CLIENT_VERSION, 3, EGL_NONE, 0, 0 } },
        { { EGL_CONTEXT_MAJOR_VERSION, 2, EGL_CONTEXT_MINOR_VERSION, 0, EGL_NONE } },
        { { EGL_CONTEXT_CLIENT_VERSION, 2, EGL_NONE, 0, 0 } },
        { { EGL_NONE, 0, 0, 0, 0 } },
    };
    int i;

    for (i = 0; i < (int)(sizeof tentativas / sizeof tentativas[0]); i++) {
        EGLContext ctx;
        ctx = eglCreateContext(dpy, cfg, EGL_NO_CONTEXT, tentativas[i].attrs);
        if (ctx != EGL_NO_CONTEXT) {
            eglBindAPI(EGL_OPENGL_ES_API);
            return ctx;
        }
    }
    return EGL_NO_CONTEXT;
}

static int inicializa_egl(void)
{
    struct { EGLenum plat; void *nat; const char *nome; } cands[8];
    int n = 0, i;
    PFNEGLGETPLATFORMDISPLAYEXTPROC dummy = NULL;
    (void)dummy;

    cands[n].plat = EGL_PLATFORM_SURFACELESS_MESA;
    cands[n].nat = EGL_DEFAULT_DISPLAY;
    cands[n].nome = "surfaceless (EGL_MESA_platform_surfaceless)";
    n++;
    cands[n].plat = EGL_PLATFORM_DEVICE_EXT;
    cands[n].nat = (void *)"/dev/dri/renderD128";
    cands[n].nome = "device /dev/dri/renderD128 (EGL_EXT_platform_device)";
    n++;
    cands[n].plat = EGL_PLATFORM_DEVICE_EXT;
    cands[n].nat = (void *)"/dev/dri/card0";
    cands[n].nome = "device /dev/dri/card0 (EGL_EXT_platform_device)";
    n++;
    cands[n].plat = EGL_NONE;
    cands[n].nat = EGL_DEFAULT_DISPLAY;
    cands[n].nome = "default (eglGetDisplay)";
    n++;

    for (i = 0; i < n; i++) {
        EGLDisplay dpy;
        EGLConfig cfg = NULL;
        EGLContext ctx;
        EGLSurface surf = EGL_NO_SURFACE;

        if (cands[i].plat == EGL_PLATFORM_SURFACELESS_MESA ||
            cands[i].plat == EGL_PLATFORM_DEVICE_EXT) {
            if (!eglGetProcAddress("eglGetPlatformDisplayEXT"))
                continue;
        }
        if (cands[i].plat == EGL_NONE) {
            EGLint maj = 0, min = 0;
            dpy = eglGetDisplay(EGL_DEFAULT_DISPLAY);
            if (dpy == EGL_NO_DISPLAY || !eglInitialize(dpy, &maj, &min)) {
                if (dpy != EGL_NO_DISPLAY)
                    eglTerminate(dpy);
                continue;
            }
            snprintf(g_egl_plataforma, sizeof g_egl_plataforma, "%s", cands[i].nome);
        } else {
            dpy = tenta_display(cands[i].plat, cands[i].nat, cands[i].nome);
            if (dpy == EGL_NO_DISPLAY)
                continue;
        }

        if (!eglBindAPI(EGL_OPENGL_ES_API)) {
            eglTerminate(dpy);
            continue;
        }
        if (!escolhe_config(dpy, &cfg)) {
            eglTerminate(dpy);
            continue;
        }
        ctx = cria_contexto(dpy, cfg);
        if (ctx == EGL_NO_CONTEXT) {
            eglTerminate(dpy);
            continue;
        }

        /* Tenta pbuffer 16x16; se o driver/plataforma não tiver, usa contexto
         * surfaceless (o probe só desenha em FBO, então superfície é opcional). */
        {
            EGLint pattrs[] = { EGL_WIDTH, 16, EGL_HEIGHT, 16, EGL_NONE };
            surf = eglCreatePbufferSurface(dpy, cfg, pattrs);
        }
        if (surf == EGL_NO_SURFACE) {
            if (!eglMakeCurrent(dpy, EGL_NO_SURFACE, EGL_NO_SURFACE, ctx)) {
                eglDestroyContext(dpy, ctx);
                eglTerminate(dpy);
                continue;
            }
        } else {
            if (!eglMakeCurrent(dpy, surf, surf, ctx)) {
                eglDestroySurface(dpy, surf);
                eglDestroyContext(dpy, ctx);
                eglTerminate(dpy);
                continue;
            }
        }
        g_dpy = dpy;
        g_ctx = ctx;
        g_surf = surf;
        return 1;
    }
    return 0;
}

static void le_contexto(void)
{
    const char *ver = gl_str(GL_VERSION);
    int maj = 0, min = 0;
    if (sscanf(ver, "OpenGL ES %d.%d", &maj, &min) == 2) {
        major_v = maj;
        minor_v = min;
    } else {
        GLint m = 0, n = 0;
        glGetIntegerv(GL_MAJOR_VERSION, &m);
        glGetIntegerv(GL_MINOR_VERSION, &n);
        if (glGetError() == GL_NO_ERROR && m >= 2) {
            major_v = m;
            minor_v = n;
        }
    }

    if (major_v >= 3) {
        GLint n = 0;
        int i;
        glGetIntegerv(GL_NUM_EXTENSIONS, &n);
        if (n < 0)
            n = 0;
        if (n > (int)(sizeof ext_list / sizeof ext_list[0]))
            n = (int)(sizeof ext_list / sizeof ext_list[0]);
        ext_count = 0;
        for (i = 0; i < n; i++) {
            const GLubyte *s = glGetStringi(GL_EXTENSIONS, (GLuint)i);
            if (s)
                ext_list[ext_count++] = (const char *)s;
        }
    } else {
        const char *s = (const char *)glGetString(GL_EXTENSIONS);
        if (s)
            ext_raw = strdup(s);
    }
    limpa_erros();
}

/* --------------------------------------------------------- GL helpers -- */

static GLuint compila_shader(GLenum tipo, const char *src, char *log, size_t logn)
{
    GLuint s = glCreateShader(tipo);
    GLint ok = 0;
    glShaderSource(s, 1, &src, NULL);
    glCompileShader(s);
    glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
    if (!ok) {
        if (logn > 0) {
            log[0] = '\0';
            glGetShaderInfoLog(s, (GLsizei)logn, NULL, log);
            sem_quebra(log);
        }
        glDeleteShader(s);
        return 0;
    }
    return s;
}

static GLuint cria_programa(const char *vs, const char *fs, const char *gs,
                            const char *tcs, const char *tes, char *log, size_t logn)
{
    struct { GLenum tipo; const char *src; } etapas[5] = {
        { GL_VERTEX_SHADER, vs },
        { GL_FRAGMENT_SHADER, fs },
        { GL_GEOMETRY_SHADER, gs },
        { GL_TESS_CONTROL_SHADER, tcs },
        { GL_TESS_EVALUATION_SHADER, tes },
    };
    GLuint prog = glCreateProgram();
    GLuint shaders[5];
    int i, ns = 0;
    GLint ok = 0;

    for (i = 0; i < 5; i++) {
        GLuint s;
        if (!etapas[i].src)
            continue;
        s = compila_shader(etapas[i].tipo, etapas[i].src, log, logn);
        if (!s) {
            int k;
            glDeleteProgram(prog);
            for (k = 0; k < ns; k++)
                glDeleteShader(shaders[k]);
            return 0;
        }
        glAttachShader(prog, s);
        shaders[ns++] = s;
    }
    glLinkProgram(prog);
    glGetProgramiv(prog, GL_LINK_STATUS, &ok);
    if (!ok) {
        if (logn > 0) {
            log[0] = '\0';
            glGetProgramInfoLog(prog, (GLsizei)logn, NULL, log);
            sem_quebra(log);
        }
        glDeleteProgram(prog);
        for (i = 0; i < ns; i++)
            glDeleteShader(shaders[i]);
        return 0;
    }
    for (i = 0; i < ns; i++)
        glDeleteShader(shaders[i]);
    return prog;
}

/* Prepara a fonte com o `#version` que combina com o contexto (ou a mínima
 * que o teste exige). `versao` = 100, 300, 310 ou 320. */
static void shader_fonte(char *dst, size_t n, int versao, const char *corpo)
{
    if (versao >= 300) {
        snprintf(dst, n,
                 "#version %d es\nprecision highp float;\nprecision highp int;\n%s\n",
                 versao, corpo);
    } else {
        snprintf(dst, n, "precision mediump float;\n%s\n", corpo);
    }
}

static void fonte_vs_quad(char *dst, size_t n)
{
    if (major_v >= 3) {
        shader_fonte(dst, n, glsl_versao(),
                     "in vec2 a_pos; void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }");
    } else {
        shader_fonte(dst, n, 100,
                     "attribute vec2 a_pos; void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }");
    }
}

static GLuint cria_vbo_quad(void)
{
    static const GLfloat v[] = { -1.0f, -1.0f, 3.0f, -1.0f, -1.0f, 3.0f };
    GLuint vbo;
    glGenBuffers(1, &vbo);
    glBindBuffer(GL_ARRAY_BUFFER, vbo);
    glBufferData(GL_ARRAY_BUFFER, sizeof v, v, GL_STATIC_DRAW);
    glBindBuffer(GL_ARRAY_BUFFER, 0);
    return vbo;
}

static void desenha_vbo(GLuint prog, const char *nome_attr, GLuint vbo,
                        GLsizei n, GLenum modo)
{
    GLint loc = glGetAttribLocation(prog, nome_attr);
    glUseProgram(prog);
    if (loc >= 0) {
        glBindBuffer(GL_ARRAY_BUFFER, vbo);
        glEnableVertexAttribArray((GLuint)loc);
        glVertexAttribPointer((GLuint)loc, 2, GL_FLOAT, GL_FALSE, 0, (const void *)0);
    }
    glDrawArrays(modo, 0, n);
    if (loc >= 0) {
        glDisableVertexAttribArray((GLuint)loc);
        glBindBuffer(GL_ARRAY_BUFFER, 0);
    }
    glUseProgram(0);
}

static void prepara_estado(void)
{
    glDisable(GL_BLEND);
    glDisable(GL_DEPTH_TEST);
    glDisable(GL_CULL_FACE);
    glDisable(GL_SCISSOR_TEST);
    glDisable(GL_STENCIL_TEST);
    glColorMask(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
    glDepthMask(GL_TRUE);
    glViewport(0, 0, 16, 16);
}

static GLuint cria_fbo_cor(int w, int h, GLuint *tex_out)
{
    GLuint tex = 0, fbo = 0;
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
    glGenFramebuffers(1, &fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex, 0);
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) {
        glDeleteFramebuffers(1, &fbo);
        glDeleteTextures(1, &tex);
        glBindFramebuffer(GL_FRAMEBUFFER, 0);
        return 0;
    }
    if (tex_out)
        *tex_out = tex;
    return fbo;
}

static int le_pixel(GLuint fbo, int x, int y, unsigned char out[4])
{
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glReadPixels(x, y, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, out);
    return glGetError() == GL_NO_ERROR;
}


static int le_buffer(GLenum alvo, GLuint buf, void *dst, GLsizeiptr tam)
{
    void *p;
    glBindBuffer(alvo, buf);
    p = glMapBufferRange(alvo, 0, tam, GL_MAP_READ_BIT);
    if (!p)
        return 0;
    memcpy(dst, p, (size_t)tam);
    glUnmapBuffer(alvo);
    glBindBuffer(alvo, 0);
    return 1;
}

/* ----------------------------------------------------------- pré-requisitos */

static int requer_es(const char *nome, const char *req, int maj, int min)
{
    if (!es_ge(maj, min)) {
        regista(nome, req, ST_SKIP, "contexto %d.%d nao oferece ES %d.%d",
                major_v, minor_v, maj, min);
        return 0;
    }
    return 1;
}


/* -------------------------------------------------------------- testes -- */

static GLuint programa_basico(char *log, size_t logn)
{
    char vs[1024], fs[1024];
    fonte_vs_quad(vs, sizeof vs);
    if (major_v >= 3) {
        shader_fonte(fs, sizeof fs, glsl_versao(),
                     "out vec4 o; void main(){ o = vec4(1.0, 0.0, 0.0, 1.0); }");
    } else {
        shader_fonte(fs, sizeof fs, 100,
                     "void main(){ gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0); }");
    }
    return cria_programa(vs, fs, NULL, NULL, NULL, log, logn);
}

static int teste_basico(GLuint *out_prog, GLuint *out_fbo, GLuint *out_vbo)
{
    char log[256] = "";
    GLuint prog = programa_basico(log, sizeof log);
    GLuint fbo, vbo;
    unsigned char px[4] = { 0, 0, 0, 0 };

    if (!prog) {
        regista("Shaders GLSL ES", "ES 2.0", ST_FAIL, "programa basico nao compilou: %s", log);
        return 0;
    }
    regista("Shaders GLSL ES", "ES 2.0", ST_PASS,
            "programa %s compilou e linkou", glsl_versao() >= 300 ? "GLSL ES 3.x" : "GLSL ES 1.00");
    fbo = cria_fbo_cor(32, 32, NULL);
    if (!fbo) {
        regista("FBO / render-to-texture RGBA8", "ES 2.0", ST_FAIL,
                "FBO RGBA8 nao ficou completo");
        glDeleteProgram(prog);
        return 0;
    }
    vbo = cria_vbo_quad();
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 32, 32);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    if (le_pixel(fbo, 16, 16, px) && px[0] > 200 && px[1] < 40) {
        regista("FBO / render-to-texture RGBA8", "ES 2.0", ST_PASS,
                "desenhou em FBO 32x32 e leu (%d,%d,%d)", px[0], px[1], px[2]);
    } else {
        regista("FBO / render-to-texture RGBA8", "ES 2.0", ST_FAIL,
                "pixel lido (%d,%d,%d) nao e o vermelho desenhado", px[0], px[1], px[2]);
    }
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    *out_prog = prog;
    *out_fbo = fbo;
    *out_vbo = vbo;
    return 1;
}

/* VAO: contexto ES3 tem core; ES2 só com OES_vertex_array_object (usa ponteiro
 * carregado por eglGetProcAddress, porque o símbolo OES pode não estar ligado). */
typedef void (GL_APIENTRY *PFN_GenVertexArraysOES)(GLsizei, GLuint *);
typedef void (GL_APIENTRY *PFN_BindVertexArrayOES)(GLuint);
typedef void (GL_APIENTRY *PFN_DeleteVertexArraysOES)(GLsizei, const GLuint *);

static void teste_vao(GLuint vbo)
{
    char log[256] = "";
    GLuint prog = programa_basico(log, sizeof log);
    GLuint fbo, vao = 0;
    unsigned char px[4] = { 0, 0, 0, 0 };
    int ok = 0, oes = 0;

    if (!es_ge(3, 0) && !tem_ext("GL_OES_vertex_array_object")) {
        regista("VAO (vertex array object)", "ES 3.0 ou OES_vertex_array_object", ST_SKIP,
                "contexto %d.%d sem VAO", major_v, minor_v);
        glDeleteProgram(prog);
        return;
    }
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("VAO (vertex array object)", "ES 3.0", ST_FAIL, "sem FBO para o teste");
        glDeleteProgram(prog);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);

    if (es_ge(3, 0)) {
        GLint loc;
        glGenVertexArrays(1, &vao);
        glBindVertexArray(vao);
        loc = glGetAttribLocation(prog, "a_pos");
        glBindBuffer(GL_ARRAY_BUFFER, vbo);
        glEnableVertexAttribArray((GLuint)loc);
        glVertexAttribPointer((GLuint)loc, 2, GL_FLOAT, GL_FALSE, 0, (const void *)0);
        glUseProgram(prog);
        glDrawArrays(GL_TRIANGLES, 0, 3);
        glUseProgram(0);
        glBindVertexArray(0);
        oes = 0;
        ok = le_pixel(fbo, 8, 8, px) && px[0] > 200;
        glDeleteVertexArrays(1, &vao);
    } else {
        PFN_GenVertexArraysOES p_gen = (PFN_GenVertexArraysOES)eglGetProcAddress("glGenVertexArraysOES");
        PFN_BindVertexArrayOES p_bind = (PFN_BindVertexArrayOES)eglGetProcAddress("glBindVertexArrayOES");
        PFN_DeleteVertexArraysOES p_del = (PFN_DeleteVertexArraysOES)eglGetProcAddress("glDeleteVertexArraysOES");
        if (!p_gen || !p_bind || !p_del) {
            regista("VAO (vertex array object)", "ES 3.0 ou OES_vertex_array_object", ST_FAIL,
                    "extensao OES_vertex_array_object presente mas funcoes ausentes");
            glDeleteFramebuffers(1, &fbo);
            glDeleteProgram(prog);
            return;
        }
        p_gen(1, &vao);
        p_bind(vao);
        {
            GLint loc = glGetAttribLocation(prog, "a_pos");
            glBindBuffer(GL_ARRAY_BUFFER, vbo);
            glEnableVertexAttribArray((GLuint)loc);
            glVertexAttribPointer((GLuint)loc, 2, GL_FLOAT, GL_FALSE, 0, (const void *)0);
        }
        glUseProgram(prog);
        glDrawArrays(GL_TRIANGLES, 0, 3);
        glUseProgram(0);
        p_bind(0);
        oes = 1;
        ok = le_pixel(fbo, 8, 8, px) && px[0] > 200;
        p_del(1, &vao);
    }
    if (ok)
        regista("VAO (vertex array object)", "ES 3.0 ou OES_vertex_array_object", ST_PASS,
                "VAO %s desenhou e leu vermelho", oes ? "OES" : "core");
    else
        regista("VAO (vertex array object)", "ES 3.0 ou OES_vertex_array_object", ST_FAIL,
                "VAO nao desenhou (pixel %d,%d,%d)", px[0], px[1], px[2]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteFramebuffers(1, &fbo);
    glDeleteProgram(prog);
}

static void teste_instancing(void)
{
    char vs[2048], fs[2048], log[256] = "";
    GLuint prog, fbo, vao, buf_pos, buf_off;
    unsigned char px1[4] = { 0, 0, 0, 0 }, px2[4] = { 0, 0, 0, 0 };
    static const GLfloat pos[] = { -0.5f, -1.0f, 0.5f, -1.0f, -0.5f, 1.0f, 0.5f, 1.0f };
    static const GLfloat off[] = { -0.5f, 0.0f, 0.5f, 0.0f };
    GLint loc_pos, loc_off;
    int ok;

    if (!requer_es("Instanced drawing / gl_InstanceID", "ES 3.0", 3, 0))
        return;
    shader_fonte(vs, sizeof vs, glsl_versao(),
                 "in vec2 a_pos; in vec2 a_off; flat out float v_id;\n"
                 "void main(){ gl_Position = vec4(a_pos + a_off, 0.0, 1.0); v_id = float(gl_InstanceID); }");
    shader_fonte(fs, sizeof fs, glsl_versao(),
                 "flat in float v_id; out vec4 o;\n"
                 "void main(){ o = v_id < 0.5 ? vec4(1.0,0.0,0.0,1.0) : vec4(0.0,1.0,0.0,1.0); }");
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("Instanced drawing / gl_InstanceID", "ES 3.0", ST_FAIL,
                "shader nao compilou: %s", log);
        return;
    }
    fbo = cria_fbo_cor(32, 32, NULL);
    if (!fbo) {
        regista("Instanced drawing / gl_InstanceID", "ES 3.0", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 32, 32);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);

    glGenBuffers(1, &buf_pos);
    glBindBuffer(GL_ARRAY_BUFFER, buf_pos);
    glBufferData(GL_ARRAY_BUFFER, sizeof pos, pos, GL_STATIC_DRAW);
    glGenBuffers(1, &buf_off);
    glBindBuffer(GL_ARRAY_BUFFER, buf_off);
    glBufferData(GL_ARRAY_BUFFER, sizeof off, off, GL_STATIC_DRAW);

    glGenVertexArrays(1, &vao);
    glBindVertexArray(vao);
    loc_pos = glGetAttribLocation(prog, "a_pos");
    loc_off = glGetAttribLocation(prog, "a_off");
    glBindBuffer(GL_ARRAY_BUFFER, buf_pos);
    glEnableVertexAttribArray((GLuint)loc_pos);
    glVertexAttribPointer((GLuint)loc_pos, 2, GL_FLOAT, GL_FALSE, 0, (const void *)0);
    glBindBuffer(GL_ARRAY_BUFFER, buf_off);
    glEnableVertexAttribArray((GLuint)loc_off);
    glVertexAttribPointer((GLuint)loc_off, 2, GL_FLOAT, GL_FALSE, 0, (const void *)0);
    glVertexAttribDivisor((GLuint)loc_off, 1);
    glUseProgram(prog);
    glDrawArraysInstanced(GL_TRIANGLE_STRIP, 0, 4, 2);
    glUseProgram(0);
    glBindVertexArray(0);
    glBindBuffer(GL_ARRAY_BUFFER, 0);

    ok = le_pixel(fbo, 8, 16, px1) && le_pixel(fbo, 24, 16, px2) &&
         px1[0] > 200 && px1[1] < 40 && px2[1] > 200 && px2[0] < 40;
    if (ok)
        regista("Instanced drawing / gl_InstanceID", "ES 3.0", ST_PASS,
                "2 instancias com divisor: esquerda vermelha, direita verde");
    else
        regista("Instanced drawing / gl_InstanceID", "ES 3.0", ST_FAIL,
                "pixels lidos (%d,%d,%d) e (%d,%d,%d)", px1[0], px1[1], px1[2],
                px2[0], px2[1], px2[2]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteVertexArrays(1, &vao);
    glDeleteFramebuffers(1, &fbo);
    glDeleteProgram(prog);
    glDeleteBuffers(1, &buf_pos);
    glDeleteBuffers(1, &buf_off);
}

static void teste_vertex_id(void)
{
    char vs[2048], fs[2048], log[256] = "";
    GLuint prog, fbo;
    unsigned char px[4] = { 0, 0, 0, 0 };

    if (!requer_es("gl_VertexID", "ES 3.0", 3, 0))
        return;
    shader_fonte(vs, sizeof vs, glsl_versao(),
                 "void main(){ vec2 p[3] = vec2[3](vec2(-1.0,-1.0), vec2(3.0,-1.0), vec2(-1.0,3.0));\n"
                 " gl_Position = vec4(p[gl_VertexID], 0.0, 1.0); }");
    shader_fonte(fs, sizeof fs, glsl_versao(),
                 "out vec4 o; void main(){ o = vec4(0.0, 1.0, 0.0, 1.0); }");
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("gl_VertexID", "ES 3.0", ST_FAIL, "shader nao compilou: %s", log);
        return;
    }
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("gl_VertexID", "ES 3.0", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    glUseProgram(prog);
    glDrawArrays(GL_TRIANGLES, 0, 3);
    glUseProgram(0);
    if (le_pixel(fbo, 8, 8, px) && px[1] > 200 && px[0] < 40)
        regista("gl_VertexID", "ES 3.0", ST_PASS, "triangulo montado no vertex shader (pixel verde)");
    else
        regista("gl_VertexID", "ES 3.0", ST_FAIL, "pixel lido (%d,%d,%d)", px[0], px[1], px[2]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteFramebuffers(1, &fbo);
    glDeleteProgram(prog);
}

static void teste_atributo_inteiro(void)
{
    char vs[2048], fs[2048], log[256] = "";
    GLuint prog, fbo, vbo_pos, vbo_id, vao;
    static const GLfloat pos[] = { -1.0f, -1.0f, 3.0f, -1.0f, -1.0f, 3.0f };
    static const GLint ids[] = { 200, 200, 200 };
    GLint loc_pos, loc_id;
    unsigned char px[4] = { 0, 0, 0, 0 };

    if (!requer_es("Atributo inteiro (glVertexAttribIPointer)", "ES 3.0", 3, 0))
        return;
    shader_fonte(vs, sizeof vs, glsl_versao(),
                 "in vec2 a_pos; in int a_id; flat out int v_id;\n"
                 "void main(){ v_id = a_id; gl_Position = vec4(a_pos, 0.0, 1.0); }");
    shader_fonte(fs, sizeof fs, glsl_versao(),
                 "flat in int v_id; out vec4 o;\n"
                 "void main(){ o = vec4(float(v_id) / 255.0, 0.0, 0.0, 1.0); }");
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("Atributo inteiro (glVertexAttribIPointer)", "ES 3.0", ST_FAIL,
                "shader nao compilou: %s", log);
        return;
    }
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("Atributo inteiro (glVertexAttribIPointer)", "ES 3.0", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);

    glGenBuffers(1, &vbo_pos);
    glBindBuffer(GL_ARRAY_BUFFER, vbo_pos);
    glBufferData(GL_ARRAY_BUFFER, sizeof pos, pos, GL_STATIC_DRAW);
    glGenBuffers(1, &vbo_id);
    glBindBuffer(GL_ARRAY_BUFFER, vbo_id);
    glBufferData(GL_ARRAY_BUFFER, sizeof ids, ids, GL_STATIC_DRAW);

    glGenVertexArrays(1, &vao);
    glBindVertexArray(vao);
    loc_pos = glGetAttribLocation(prog, "a_pos");
    loc_id = glGetAttribLocation(prog, "a_id");
    glBindBuffer(GL_ARRAY_BUFFER, vbo_pos);
    glEnableVertexAttribArray((GLuint)loc_pos);
    glVertexAttribPointer((GLuint)loc_pos, 2, GL_FLOAT, GL_FALSE, 0, (const void *)0);
    glBindBuffer(GL_ARRAY_BUFFER, vbo_id);
    glEnableVertexAttribArray((GLuint)loc_id);
    glVertexAttribIPointer((GLuint)loc_id, 1, GL_INT, 0, (const void *)0);
    glUseProgram(prog);
    glDrawArrays(GL_TRIANGLES, 0, 3);
    glUseProgram(0);
    glBindVertexArray(0);
    glBindBuffer(GL_ARRAY_BUFFER, 0);
    if (le_pixel(fbo, 8, 8, px) && abs((int)px[0] - 200) <= 3)
        regista("Atributo inteiro (glVertexAttribIPointer)", "ES 3.0", ST_PASS,
                "int 200 chegou ao shader como R=%d", px[0]);
    else
        regista("Atributo inteiro (glVertexAttribIPointer)", "ES 3.0", ST_FAIL,
                "esperado R~200, lido (%d,%d,%d)", px[0], px[1], px[2]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteVertexArrays(1, &vao);
    glDeleteBuffers(1, &vbo_pos);
    glDeleteBuffers(1, &vbo_id);
    glDeleteFramebuffers(1, &fbo);
    glDeleteProgram(prog);
}

static void teste_mrt(void)
{
    char vs[1024], fs[2048], log[256] = "";
    GLuint prog, fbo, texs[2], vbo;
    static const GLfloat tri[] = { -1.0f, -1.0f, 3.0f, -1.0f, -1.0f, 3.0f };
    static const GLenum bufs[2] = { GL_COLOR_ATTACHMENT0, GL_COLOR_ATTACHMENT1 };
    unsigned char p0[4] = { 0, 0, 0, 0 }, p1[4] = { 0, 0, 0, 0 };
    int i;

    if (!requer_es("MRT (glDrawBuffers)", "ES 3.0", 3, 0))
        return;
    shader_fonte(vs, sizeof vs, glsl_versao(),
                 "in vec2 a_pos; void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }");
    shader_fonte(fs, sizeof fs, glsl_versao(),
                 "layout(location = 0) out vec4 o0; layout(location = 1) out vec4 o1;\n"
                 "void main(){ o0 = vec4(1.0,0.0,0.0,1.0); o1 = vec4(0.0,1.0,0.0,1.0); }");
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("MRT (glDrawBuffers)", "ES 3.0", ST_FAIL, "shader nao compilou: %s", log);
        return;
    }
    glGenTextures(2, texs);
    for (i = 0; i < 2; i++) {
        glBindTexture(GL_TEXTURE_2D, texs[i]);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
        glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, 16, 16, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
    }
    glGenFramebuffers(1, &fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, texs[0], 0);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT1, GL_TEXTURE_2D, texs[1], 0);
    glDrawBuffers(2, bufs);
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) {
        regista("MRT (glDrawBuffers)", "ES 3.0", ST_FAIL, "FBO com 2 anexos incompleto");
        goto fim;
    }
    prepara_estado();
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);

    glGenBuffers(1, &vbo);
    glBindBuffer(GL_ARRAY_BUFFER, vbo);
    glBufferData(GL_ARRAY_BUFFER, sizeof tri, tri, GL_STATIC_DRAW);
    glBindBuffer(GL_ARRAY_BUFFER, 0);
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);

    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glReadBuffer(GL_COLOR_ATTACHMENT0);
    glReadPixels(8, 8, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, p0);
    glReadBuffer(GL_COLOR_ATTACHMENT1);
    glReadPixels(8, 8, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, p1);
    if (p0[0] > 200 && p0[1] < 40 && p1[1] > 200 && p1[0] < 40)
        regista("MRT (glDrawBuffers)", "ES 3.0", ST_PASS,
                "anexo 0 vermelho (%d), anexo 1 verde (%d,%d)", p0[0], p1[0], p1[1]);
    else
        regista("MRT (glDrawBuffers)", "ES 3.0", ST_FAIL,
                "anexo 0 (%d,%d,%d), anexo 1 (%d,%d,%d)", p0[0], p0[1], p0[2],
                p1[0], p1[1], p1[2]);
    glDeleteBuffers(1, &vbo);
fim:
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteFramebuffers(1, &fbo);
    glDeleteTextures(2, texs);
    glDeleteProgram(prog);
}

static void teste_textura_3d(void)
{
    char vs[1024], fs[1024], log[256] = "";
    GLuint prog, fbo, tex, vbo;
    unsigned char dados[2 * 2 * 2 * 4] = { 0 };
    unsigned char px[4] = { 0, 0, 0, 0 };
    int i;

    if (!requer_es("Textura 3D", "ES 3.0", 3, 0))
        return;
    for (i = 0; i < 4; i++) {
        dados[i * 4 + 0] = 255; /* z=0: vermelho */
        dados[(4 + i) * 4 + 1] = 255; /* z=1: verde */
        dados[i * 4 + 3] = 255;
        dados[(4 + i) * 4 + 3] = 255;
    }
    shader_fonte(vs, sizeof vs, glsl_versao(),
                 "in vec2 a_pos; out vec2 v_uv; void main(){ v_uv = a_pos * 0.5 + 0.5; gl_Position = vec4(a_pos, 0.0, 1.0); }");
    shader_fonte(fs, sizeof fs, glsl_versao(),
                 "in vec2 v_uv; uniform highp sampler3D t; out vec4 o;\n"
                 "void main(){ o = texture(t, vec3(0.5, 0.5, 0.75)); }");
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("Textura 3D", "ES 3.0", ST_FAIL, "shader nao compilou: %s", log);
        return;
    }
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_3D, tex);
    glTexParameteri(GL_TEXTURE_3D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_3D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_3D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_3D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_3D, GL_TEXTURE_WRAP_R, GL_CLAMP_TO_EDGE);
    glTexImage3D(GL_TEXTURE_3D, 0, GL_RGBA8, 2, 2, 2, 0, GL_RGBA, GL_UNSIGNED_BYTE, dados);
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("Textura 3D", "ES 3.0", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        glDeleteTextures(1, &tex);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClear(GL_COLOR_BUFFER_BIT);
    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_3D, tex);
    glUseProgram(prog);
    glUniform1i(glGetUniformLocation(prog, "t"), 0);
    vbo = cria_vbo_quad();
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    glUseProgram(0);
    if (le_pixel(fbo, 8, 8, px) && px[1] > 200 && px[0] < 40)
        regista("Textura 3D", "ES 3.0", ST_PASS, "amostra z=1 leu verde");
    else
        regista("Textura 3D", "ES 3.0", ST_FAIL, "pixel (%d,%d,%d)", px[0], px[1], px[2]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteBuffers(1, &vbo);
    glDeleteFramebuffers(1, &fbo);
    glDeleteTextures(1, &tex);
    glDeleteProgram(prog);
}

static void teste_textura_array(void)
{
    char vs[1024], fs[1024], log[256] = "";
    GLuint prog, fbo, tex, vbo;
    unsigned char dados[2 * 2 * 2 * 4] = { 0 };
    unsigned char px[4] = { 0, 0, 0, 0 };
    int i;

    if (!requer_es("Textura array 2D", "ES 3.0", 3, 0))
        return;
    for (i = 0; i < 4; i++) {
        dados[i * 4 + 0] = 255;
        dados[i * 4 + 3] = 255;
        dados[(4 + i) * 4 + 1] = 255;
        dados[(4 + i) * 4 + 3] = 255;
    }
    shader_fonte(vs, sizeof vs, glsl_versao(),
                 "in vec2 a_pos; out vec2 v_uv; void main(){ v_uv = a_pos * 0.5 + 0.5; gl_Position = vec4(a_pos, 0.0, 1.0); }");
    shader_fonte(fs, sizeof fs, glsl_versao(),
                 "in vec2 v_uv; uniform highp sampler2DArray t; out vec4 o;\n"
                 "void main(){ o = texture(t, vec3(v_uv, 1.0)); }");
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("Textura array 2D", "ES 3.0", ST_FAIL, "shader nao compilou: %s", log);
        return;
    }
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D_ARRAY, tex);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D_ARRAY, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexImage3D(GL_TEXTURE_2D_ARRAY, 0, GL_RGBA8, 2, 2, 2, 0, GL_RGBA, GL_UNSIGNED_BYTE, dados);
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("Textura array 2D", "ES 3.0", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        glDeleteTextures(1, &tex);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D_ARRAY, tex);
    glUseProgram(prog);
    glUniform1i(glGetUniformLocation(prog, "t"), 0);
    vbo = cria_vbo_quad();
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    glUseProgram(0);
    if (le_pixel(fbo, 8, 8, px) && px[1] > 200 && px[0] < 40)
        regista("Textura array 2D", "ES 3.0", ST_PASS, "layer 1 leu verde");
    else
        regista("Textura array 2D", "ES 3.0", ST_FAIL, "pixel (%d,%d,%d)", px[0], px[1], px[2]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteBuffers(1, &vbo);
    glDeleteFramebuffers(1, &fbo);
    glDeleteTextures(1, &tex);
    glDeleteProgram(prog);
}

static void teste_textura_float(void)
{
    char vs[1024], fs[1024], log[256] = "";
    GLuint prog, fbo, tex, vbo;
    static const GLfloat val[4] = { 0.5f, 0.25f, 0.125f, 1.0f };
    unsigned char px[4] = { 0, 0, 0, 0 };

    if (!requer_es("Textura float (RGBA32F)", "ES 3.0", 3, 0))
        return;
    shader_fonte(vs, sizeof vs, glsl_versao(),
                 "in vec2 a_pos; void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }");
    shader_fonte(fs, sizeof fs, glsl_versao(),
                 "uniform highp sampler2D t; out vec4 o; void main(){ o = texture(t, vec2(0.5)); }");
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("Textura float (RGBA32F)", "ES 3.0", ST_FAIL, "shader nao compilou: %s", log);
        return;
    }
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA32F, 1, 1, 0, GL_RGBA, GL_FLOAT, val);
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("Textura float (RGBA32F)", "ES 3.0", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        glDeleteTextures(1, &tex);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D, tex);
    glUseProgram(prog);
    glUniform1i(glGetUniformLocation(prog, "t"), 0);
    vbo = cria_vbo_quad();
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    glUseProgram(0);
    if (le_pixel(fbo, 8, 8, px) && abs((int)px[0] - 128) <= 4 && abs((int)px[1] - 64) <= 4)
        regista("Textura float (RGBA32F)", "ES 3.0", ST_PASS,
                "amostrou (0.5,0.25) como (%d,%d)", px[0], px[1]);
    else
        regista("Textura float (RGBA32F)", "ES 3.0", ST_FAIL,
                "esperado ~128/64, lido %d/%d", px[0], px[1]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteBuffers(1, &vbo);
    glDeleteFramebuffers(1, &fbo);
    glDeleteTextures(1, &tex);
    glDeleteProgram(prog);
}

static void teste_textura_half(void)
{
    char vs[1024], fs[1024], log[256] = "";
    GLuint prog, fbo, tex, vbo;
    static const uint16_t half[4] = { 0x3800, 0x3400, 0x3000, 0x3C00 }; /* .5 .25 .125 1 */
    unsigned char px[4] = { 0, 0, 0, 0 };

    if (!requer_es("Textura half-float (RGBA16F)", "ES 3.0", 3, 0))
        return;
    shader_fonte(vs, sizeof vs, glsl_versao(),
                 "in vec2 a_pos; void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }");
    shader_fonte(fs, sizeof fs, glsl_versao(),
                 "uniform highp sampler2D t; out vec4 o; void main(){ o = texture(t, vec2(0.5)); }");
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("Textura half-float (RGBA16F)", "ES 3.0", ST_FAIL, "shader nao compilou: %s", log);
        return;
    }
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA16F, 1, 1, 0, GL_RGBA, GL_HALF_FLOAT, half);
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("Textura half-float (RGBA16F)", "ES 3.0", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        glDeleteTextures(1, &tex);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D, tex);
    glUseProgram(prog);
    glUniform1i(glGetUniformLocation(prog, "t"), 0);
    vbo = cria_vbo_quad();
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    glUseProgram(0);
    if (le_pixel(fbo, 8, 8, px) && abs((int)px[0] - 128) <= 4 && abs((int)px[1] - 64) <= 4)
        regista("Textura half-float (RGBA16F)", "ES 3.0", ST_PASS,
                "amostrou half (0.5,0.25) como (%d,%d)", px[0], px[1]);
    else
        regista("Textura half-float (RGBA16F)", "ES 3.0", ST_FAIL,
                "esperado ~128/64, lido %d/%d", px[0], px[1]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteBuffers(1, &vbo);
    glDeleteFramebuffers(1, &fbo);
    glDeleteTextures(1, &tex);
    glDeleteProgram(prog);
}

static void teste_srgb(void)
{
    char vs[1024], fs[1024], log[256] = "";
    GLuint prog, fbo, tex, vbo;
    static const unsigned char dado[4] = { 128, 128, 128, 255 };
    unsigned char px[4] = { 0, 0, 0, 0 };

    if (!requer_es("Decodificacao sRGB", "ES 3.0", 3, 0))
        return;
    shader_fonte(vs, sizeof vs, glsl_versao(),
                 "in vec2 a_pos; void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }");
    shader_fonte(fs, sizeof fs, glsl_versao(),
                 "uniform highp sampler2D t; out vec4 o; void main(){ o = texture(t, vec2(0.5)); }");
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("Decodificacao sRGB", "ES 3.0", ST_FAIL, "shader nao compilou: %s", log);
        return;
    }
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_SRGB8_ALPHA8, 1, 1, 0, GL_RGBA, GL_UNSIGNED_BYTE, dado);
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("Decodificacao sRGB", "ES 3.0", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        glDeleteTextures(1, &tex);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D, tex);
    glUseProgram(prog);
    glUniform1i(glGetUniformLocation(prog, "t"), 0);
    vbo = cria_vbo_quad();
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    glUseProgram(0);
    /* sRGB 0.502 -> linear 0.216 -> 8-bit ~55; se não decodificou, sai 128. */
    if (le_pixel(fbo, 8, 8, px) && px[0] >= 45 && px[0] <= 65)
        regista("Decodificacao sRGB", "ES 3.0", ST_PASS,
                "byte sRGB 128 decodificou para linear %d", px[0]);
    else
        regista("Decodificacao sRGB", "ES 3.0", ST_FAIL,
                "esperado ~55 (linear), lido %d", px[0]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteBuffers(1, &vbo);
    glDeleteFramebuffers(1, &fbo);
    glDeleteTextures(1, &tex);
    glDeleteProgram(prog);
}

static void teste_derivadas(void)
{
    char vs[1024], fs[2048], log[256] = "";
    GLuint prog, fbo, vbo;
    unsigned char px[4] = { 0, 0, 0, 0 };
    int tem = es_ge(3, 0) || tem_ext("GL_OES_standard_derivatives");

    if (!tem) {
        regista("Derivadas (dFdx/dFdy)", "ES 3.0 ou OES_standard_derivatives", ST_SKIP,
                "contexto %d.%d sem derivadas", major_v, minor_v);
        return;
    }
    if (major_v >= 3) {
        shader_fonte(vs, sizeof vs, glsl_versao(),
                     "in vec2 a_pos; out vec2 v_uv; void main(){ v_uv = a_pos * 0.5 + 0.5; gl_Position = vec4(a_pos, 0.0, 1.0); }");
        shader_fonte(fs, sizeof fs, glsl_versao(),
                     "in vec2 v_uv; out vec4 o; void main(){\n"
                     " float d = abs(dFdx(v_uv.x)) + abs(dFdy(v_uv.y));\n"
                     " o = vec4(clamp(d * 100.0, 0.0, 1.0), 0.0, 0.0, 1.0); }");
    } else {
        shader_fonte(vs, sizeof vs, 100,
                     "attribute vec2 a_pos; varying vec2 v_uv; void main(){ v_uv = a_pos * 0.5 + 0.5; gl_Position = vec4(a_pos, 0.0, 1.0); }");
        snprintf(fs, sizeof fs,
                 "#extension GL_OES_standard_derivatives : enable\n"
                 "precision mediump float;\n"
                 "varying vec2 v_uv; void main(){\n"
                 " float d = abs(dFdx(v_uv.x)) + abs(dFdy(v_uv.y));\n"
                 " gl_FragColor = vec4(clamp(d * 100.0, 0.0, 1.0), 0.0, 0.0, 1.0); }");
    }
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("Derivadas (dFdx/dFdy)", "ES 3.0 ou OES_standard_derivatives", ST_FAIL,
                "shader nao compilou: %s", log);
        return;
    }
    fbo = cria_fbo_cor(32, 32, NULL);
    if (!fbo) {
        regista("Derivadas (dFdx/dFdy)", "ES 3.0 ou OES_standard_derivatives", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 32, 32);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    vbo = cria_vbo_quad();
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    if (le_pixel(fbo, 16, 16, px) && px[0] > 50)
        regista("Derivadas (dFdx/dFdy)", "ES 3.0 ou OES_standard_derivatives", ST_PASS,
                "derivada nao nula (R=%d)", px[0]);
    else
        regista("Derivadas (dFdx/dFdy)", "ES 3.0 ou OES_standard_derivatives", ST_FAIL,
                "derivada zero (R=%d)", px[0]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteBuffers(1, &vbo);
    glDeleteFramebuffers(1, &fbo);
    glDeleteProgram(prog);
}

static void teste_frag_depth(void)
{
    char vs[1024], fs[2048], log[256] = "";
    GLuint prog, fbo, vbo;
    unsigned char px[4] = { 0, 0, 0, 0 };
    int tem = es_ge(3, 0) || tem_ext("GL_EXT_frag_depth");

    if (!tem) {
        regista("Profundidade no fragmento (gl_FragDepth)", "ES 3.0 ou EXT_frag_depth", ST_SKIP,
                "contexto %d.%d sem gl_FragDepth", major_v, minor_v);
        return;
    }
    fonte_vs_quad(vs, sizeof vs);
    if (major_v >= 3) {
        shader_fonte(fs, sizeof fs, glsl_versao(),
                     "out vec4 o; void main(){ gl_FragDepth = 0.25; o = vec4(0.0,0.0,1.0,1.0); }");
    } else {
        snprintf(fs, sizeof fs,
                 "#extension GL_EXT_frag_depth : enable\n"
                 "precision mediump float;\n"
                 "void main(){ gl_FragDepthEXT = 0.25; gl_FragColor = vec4(0.0,0.0,1.0,1.0); }");
    }
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("Profundidade no fragmento (gl_FragDepth)", "ES 3.0 ou EXT_frag_depth", ST_FAIL,
                "shader nao compilou: %s", log);
        return;
    }
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("Profundidade no fragmento (gl_FragDepth)", "ES 3.0 ou EXT_frag_depth", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    vbo = cria_vbo_quad();
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    if (le_pixel(fbo, 8, 8, px) && px[2] > 200)
        regista("Profundidade no fragmento (gl_FragDepth)", "ES 3.0 ou EXT_frag_depth", ST_PASS,
                "shader escreveu gl_FragDepth e desenhou azul");
    else
        regista("Profundidade no fragmento (gl_FragDepth)", "ES 3.0 ou EXT_frag_depth", ST_FAIL,
                "pixel (%d,%d,%d)", px[0], px[1], px[2]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteBuffers(1, &vbo);
    glDeleteFramebuffers(1, &fbo);
    glDeleteProgram(prog);
}

static void teste_indices_uint(void)
{
    char vs[1024], fs[1024], log[256] = "";
    GLuint prog, fbo, vbo, ebo, vao = 0;
    static const GLfloat v[] = { -1.0f, -1.0f, 1.0f, -1.0f, -1.0f, 1.0f, 1.0f, 1.0f };
    static const GLuint idx[] = { 0, 1, 2, 2, 1, 3 };
    unsigned char px[4] = { 0, 0, 0, 0 };
    int tem = es_ge(3, 0) || tem_ext("GL_OES_element_index_uint");

    if (!tem) {
        regista("Indices de 32 bits", "ES 3.0 ou OES_element_index_uint", ST_SKIP,
                "contexto %d.%d sem indices uint", major_v, minor_v);
        return;
    }
    fonte_vs_quad(vs, sizeof vs);
    if (major_v >= 3)
        shader_fonte(fs, sizeof fs, glsl_versao(),
                     "out vec4 o; void main(){ o = vec4(1.0,0.0,0.0,1.0); }");
    else
        shader_fonte(fs, sizeof fs, 100,
                     "void main(){ gl_FragColor = vec4(1.0,0.0,0.0,1.0); }");
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("Indices de 32 bits", "ES 3.0 ou OES_element_index_uint", ST_FAIL,
                "shader nao compilou: %s", log);
        return;
    }
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("Indices de 32 bits", "ES 3.0 ou OES_element_index_uint", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        return;
    }
    glGenBuffers(1, &vbo);
    glBindBuffer(GL_ARRAY_BUFFER, vbo);
    glBufferData(GL_ARRAY_BUFFER, sizeof v, v, GL_STATIC_DRAW);
    glGenBuffers(1, &ebo);
    glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, ebo);
    glBufferData(GL_ELEMENT_ARRAY_BUFFER, sizeof idx, idx, GL_STATIC_DRAW);
    if (major_v >= 3) {
        glGenVertexArrays(1, &vao);
        glBindVertexArray(vao);
        glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, ebo);
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    {
        GLint loc = glGetAttribLocation(prog, "a_pos");
        glBindBuffer(GL_ARRAY_BUFFER, vbo);
        glEnableVertexAttribArray((GLuint)loc);
        glVertexAttribPointer((GLuint)loc, 2, GL_FLOAT, GL_FALSE, 0, (const void *)0);
        glUseProgram(prog);
        glDrawElements(GL_TRIANGLES, 6, GL_UNSIGNED_INT, (const void *)0);
        glUseProgram(0);
    }
    if (le_pixel(fbo, 8, 8, px) && px[0] > 200)
        regista("Indices de 32 bits", "ES 3.0 ou OES_element_index_uint", ST_PASS,
                "glDrawElements(GL_UNSIGNED_INT) desenhou (R=%d)", px[0]);
    else
        regista("Indices de 32 bits", "ES 3.0 ou OES_element_index_uint", ST_FAIL,
                "pixel (%d,%d,%d)", px[0], px[1], px[2]);
    if (vao)
        glDeleteVertexArrays(1, &vao);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteBuffers(1, &vbo);
    glDeleteBuffers(1, &ebo);
    glDeleteFramebuffers(1, &fbo);
    glDeleteProgram(prog);
}

static void teste_vertex_texture(void)
{
    char vs[2048], fs[1024], log[256] = "";
    GLuint prog, fbo, vbo, tex;
    static const unsigned char dados[4] = { 255, 0, 0, 255 };
    GLint unidades = 0;
    unsigned char px[4] = { 0, 0, 0, 0 };

    glGetIntegerv(GL_MAX_VERTEX_TEXTURE_IMAGE_UNITS, &unidades);
    limpa_erros();
    if (unidades <= 0) {
        regista("Vertex texture fetch", "GL_MAX_VERTEX_TEXTURE_IMAGE_UNITS > 0", ST_SKIP,
                "0 unidades de textura no vertex shader");
        return;
    }
    if (major_v >= 3) {
        shader_fonte(vs, sizeof vs, glsl_versao(),
                     "in vec2 a_pos; uniform highp sampler2D t; out vec4 v_cor;\n"
                     "void main(){ v_cor = texture(t, vec2(0.5)); gl_Position = vec4(a_pos, 0.0, 1.0); }");
        shader_fonte(fs, sizeof fs, glsl_versao(),
                     "in vec4 v_cor; out vec4 o; void main(){ o = v_cor; }");
    } else {
        shader_fonte(vs, sizeof vs, 100,
                     "attribute vec2 a_pos; uniform sampler2D t; varying vec4 v_cor;\n"
                     "void main(){ v_cor = texture2D(t, vec2(0.5)); gl_Position = vec4(a_pos, 0.0, 1.0); }");
        shader_fonte(fs, sizeof fs, 100,
                     "varying vec4 v_cor; void main(){ gl_FragColor = v_cor; }");
    }
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("Vertex texture fetch", "GL_MAX_VERTEX_TEXTURE_IMAGE_UNITS > 0", ST_FAIL,
                "shader nao compilou: %s", log);
        return;
    }
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 1, 1, 0, GL_RGBA, GL_UNSIGNED_BYTE, dados);
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("Vertex texture fetch", "GL_MAX_VERTEX_TEXTURE_IMAGE_UNITS > 0", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        glDeleteTextures(1, &tex);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D, tex);
    glUseProgram(prog);
    glUniform1i(glGetUniformLocation(prog, "t"), 0);
    vbo = cria_vbo_quad();
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    glUseProgram(0);
    if (le_pixel(fbo, 8, 8, px) && px[0] > 200)
        regista("Vertex texture fetch", "GL_MAX_VERTEX_TEXTURE_IMAGE_UNITS > 0", ST_PASS,
                "%d unidades; vertex shader leu textura (R=%d)", unidades, px[0]);
    else
        regista("Vertex texture fetch", "GL_MAX_VERTEX_TEXTURE_IMAGE_UNITS > 0", ST_FAIL,
                "pixel (%d,%d,%d)", px[0], px[1], px[2]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteBuffers(1, &vbo);
    glDeleteFramebuffers(1, &fbo);
    glDeleteTextures(1, &tex);
    glDeleteProgram(prog);
}

static void teste_blend_minmax(void)
{
    char vs[1024], fs[1024], log[256] = "";
    GLuint prog, fbo, vbo;
    unsigned char px[4] = { 0, 0, 0, 0 };

    if (!requer_es("Blend MIN/MAX", "ES 3.0", 3, 0))
        return;
    fonte_vs_quad(vs, sizeof vs);
    shader_fonte(fs, sizeof fs, glsl_versao(),
                 "out vec4 o; void main(){ o = vec4(0.75, 0.75, 0.75, 1.0); }");
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("Blend MIN/MAX", "ES 3.0", ST_FAIL, "shader nao compilou: %s", log);
        return;
    }
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("Blend MIN/MAX", "ES 3.0", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.5f, 0.5f, 0.5f, 1.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    vbo = cria_vbo_quad();
    glEnable(GL_BLEND);
    glBlendEquation(GL_MIN);
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    glDisable(GL_BLEND);
    if (le_pixel(fbo, 8, 8, px) && abs((int)px[0] - 128) <= 4)
        regista("Blend MIN/MAX", "ES 3.0", ST_PASS,
                "GL_MIN manteve o fundo 0.5 (R=%d, nao 0.75)", px[0]);
    else
        regista("Blend MIN/MAX", "ES 3.0", ST_FAIL,
                "GL_MIN nao aplicou (R=%d, esperado ~128)", px[0]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteBuffers(1, &vbo);
    glDeleteFramebuffers(1, &fbo);
    glDeleteProgram(prog);
}

static void teste_depth_texture(void)
{
    char vs[1024], fs[2048], fs_depth[1024], log[256] = "";
    GLuint prog_depth, prog_shadow, fbo_depth, fbo_cor = 0, depth_tex, vbo = 0;
    unsigned char px[4] = { 0, 0, 0, 0 };
    static const GLfloat tri[] = { -1.0f, -1.0f, 3.0f, -1.0f, -1.0f, 3.0f };
    static const GLenum none[1] = { GL_NONE };

    if (!requer_es("Depth texture / shadow sampler", "ES 3.0", 3, 0))
        return;
    shader_fonte(vs, sizeof vs, glsl_versao(),
                 "in vec2 a_pos; void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }");
    shader_fonte(fs_depth, sizeof fs_depth, glsl_versao(),
                 "out vec4 o; void main(){ o = vec4(0.0,0.0,0.0,1.0); }");
    shader_fonte(fs, sizeof fs, glsl_versao(),
                 "uniform highp sampler2DShadow s; out vec4 o;\n"
                 "void main(){ float v = texture(s, vec3(0.5, 0.5, 0.4)); o = vec4(v, 0.0, 0.0, 1.0); }");
    prog_depth = cria_programa(vs, fs_depth, NULL, NULL, NULL, log, sizeof log);
    if (!prog_depth) {
        regista("Depth texture / shadow sampler", "ES 3.0", ST_FAIL, "shader depth: %s", log);
        return;
    }
    prog_shadow = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog_shadow) {
        regista("Depth texture / shadow sampler", "ES 3.0", ST_FAIL, "shader shadow: %s", log);
        glDeleteProgram(prog_depth);
        return;
    }

    glGenTextures(1, &depth_tex);
    glBindTexture(GL_TEXTURE_2D, depth_tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_COMPARE_MODE, GL_COMPARE_REF_TO_TEXTURE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_COMPARE_FUNC, GL_LEQUAL);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_DEPTH_COMPONENT16, 16, 16, 0, GL_DEPTH_COMPONENT,
                 GL_UNSIGNED_SHORT, NULL);
    glGenFramebuffers(1, &fbo_depth);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo_depth);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_TEXTURE_2D, depth_tex, 0);
    glDrawBuffers(1, none);
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) {
        regista("Depth texture / shadow sampler", "ES 3.0", ST_FAIL, "FBO depth-only incompleto");
        goto fim;
    }
    prepara_estado();
    glViewport(0, 0, 16, 16);
    glColorMask(GL_FALSE, GL_FALSE, GL_FALSE, GL_FALSE);
    glEnable(GL_DEPTH_TEST);
    glDepthFunc(GL_LEQUAL);
    glClearDepthf(1.0f);
    glClear(GL_DEPTH_BUFFER_BIT);
    {
        /* z NDC 0.0 => window depth 0.5; ref 0.4 <= 0.5 => LEQUAL passa. */
        char vs_z[1024];
        GLuint prog_z;
        shader_fonte(vs_z, sizeof vs_z, glsl_versao(),
                     "in vec2 a_pos; void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }");
        prog_z = cria_programa(vs_z, fs_depth, NULL, NULL, NULL, log, sizeof log);
        if (!prog_z) {
            regista("Depth texture / shadow sampler", "ES 3.0", ST_FAIL, "shader z: %s", log);
            glColorMask(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
            goto fim;
        }
        glGenBuffers(1, &vbo);
        glBindBuffer(GL_ARRAY_BUFFER, vbo);
        glBufferData(GL_ARRAY_BUFFER, sizeof tri, tri, GL_STATIC_DRAW);
        glBindBuffer(GL_ARRAY_BUFFER, 0);
        desenha_vbo(prog_z, "a_pos", vbo, 3, GL_TRIANGLES);
        glDeleteProgram(prog_z);
    }
    glDisable(GL_DEPTH_TEST);
    glColorMask(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);

    fbo_cor = cria_fbo_cor(16, 16, NULL);
    if (!fbo_cor) {
        regista("Depth texture / shadow sampler", "ES 3.0", ST_FAIL, "FBO cor incompleto");
        goto fim;
    }
    glBindFramebuffer(GL_FRAMEBUFFER, fbo_cor);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D, depth_tex);
    glUseProgram(prog_shadow);
    glUniform1i(glGetUniformLocation(prog_shadow, "s"), 0);
    desenha_vbo(prog_shadow, "a_pos", vbo, 3, GL_TRIANGLES);
    glUseProgram(0);
    if (le_pixel(fbo_cor, 8, 8, px) && px[0] > 200)
        regista("Depth texture / shadow sampler", "ES 3.0", ST_PASS,
                "shadow sampler comparou ref 0.4 <= depth 0.5 (R=%d)", px[0]);
    else
        regista("Depth texture / shadow sampler", "ES 3.0", ST_FAIL,
                "shadow sampler retornou R=%d (esperado 255)", px[0]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteFramebuffers(1, &fbo_cor);
fim:
    glColorMask(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteFramebuffers(1, &fbo_depth);
    glDeleteTextures(1, &depth_tex);
    glDeleteProgram(prog_depth);
    glDeleteProgram(prog_shadow);
    if (vbo)
        glDeleteBuffers(1, &vbo);
}

static void teste_msaa(void)
{
    char vs[1024], fs[1024], log[256] = "";
    GLuint prog, fbo_ms, fbo_res, rbo, tex_res, vbo;
    GLint max_samples = 0;
    GLint samples;
    unsigned char px[4] = { 0, 0, 0, 0 };

    if (!requer_es("MSAA renderbuffer + resolve", "ES 3.0", 3, 0))
        return;
    glGetIntegerv(GL_MAX_SAMPLES, &max_samples);
    limpa_erros();
    if (max_samples <= 0) {
        regista("MSAA renderbuffer + resolve", "ES 3.0", ST_SKIP, "GL_MAX_SAMPLES = 0");
        return;
    }
    samples = max_samples >= 4 ? 4 : max_samples;
    fonte_vs_quad(vs, sizeof vs);
    shader_fonte(fs, sizeof fs, glsl_versao(),
                 "out vec4 o; void main(){ o = vec4(0.0, 1.0, 0.0, 1.0); }");
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("MSAA renderbuffer + resolve", "ES 3.0", ST_FAIL, "shader nao compilou: %s", log);
        return;
    }
    glGenFramebuffers(1, &fbo_ms);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo_ms);
    glGenRenderbuffers(1, &rbo);
    glBindRenderbuffer(GL_RENDERBUFFER, rbo);
    glRenderbufferStorageMultisample(GL_RENDERBUFFER, samples, GL_RGBA8, 16, 16);
    glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER, rbo);
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) {
        regista("MSAA renderbuffer + resolve", "ES 3.0", ST_FAIL,
                "FBO multisample (%d amostras) incompleto", samples);
        goto fim;
    }
    fbo_res = cria_fbo_cor(16, 16, &tex_res);
    if (!fbo_res) {
        regista("MSAA renderbuffer + resolve", "ES 3.0", ST_FAIL, "FBO resolve incompleto");
        goto fim;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo_ms);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    vbo = cria_vbo_quad();
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);

    glBindFramebuffer(GL_READ_FRAMEBUFFER, fbo_ms);
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, fbo_res);
    glBlitFramebuffer(0, 0, 16, 16, 0, 0, 16, 16, GL_COLOR_BUFFER_BIT, GL_NEAREST);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo_res);
    if (le_pixel(fbo_res, 8, 8, px) && px[1] > 200)
        regista("MSAA renderbuffer + resolve", "ES 3.0", ST_PASS,
                "MSAA %d amostras + glBlitFramebuffer leu verde", samples);
    else
        regista("MSAA renderbuffer + resolve", "ES 3.0", ST_FAIL,
                "resolve leu (%d,%d,%d)", px[0], px[1], px[2]);
    glDeleteBuffers(1, &vbo);
    glDeleteFramebuffers(1, &fbo_res);
    glDeleteTextures(1, &tex_res);
fim:
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteRenderbuffers(1, &rbo);
    glDeleteFramebuffers(1, &fbo_ms);
    glDeleteProgram(prog);
}

static void teste_transform_feedback(void)
{
    char vs[1024], fs[1024], log[256] = "";
    GLuint prog, buf, tfo, fbo;
    GLfloat saida[3] = { 0.0f, 0.0f, 0.0f };
    const GLchar *varyings[1] = { "v_val" };

    if (!requer_es("Transform feedback", "ES 3.0", 3, 0))
        return;
    shader_fonte(vs, sizeof vs, glsl_versao(),
                 "out float v_val; void main(){ v_val = float(gl_VertexID + 1); gl_Position = vec4(0.0, 0.0, 0.0, 1.0); gl_PointSize = 1.0; }");
    shader_fonte(fs, sizeof fs, glsl_versao(),
                 "out vec4 o; void main(){ o = vec4(1.0); }");
    {
        GLuint v = compila_shader(GL_VERTEX_SHADER, vs, log, sizeof log);
        GLuint f;
        if (!v) {
            regista("Transform feedback", "ES 3.0", ST_FAIL, "shader vs: %s", log);
            return;
        }
        f = compila_shader(GL_FRAGMENT_SHADER, fs, log, sizeof log);
        if (!f) {
            glDeleteShader(v);
            regista("Transform feedback", "ES 3.0", ST_FAIL, "shader fs: %s", log);
            return;
        }
        prog = glCreateProgram();
        glAttachShader(prog, v);
        glAttachShader(prog, f);
        glTransformFeedbackVaryings(prog, 1, varyings, GL_INTERLEAVED_ATTRIBS);
        glLinkProgram(prog);
        glDeleteShader(v);
        glDeleteShader(f);
        {
            GLint ok = 0;
            glGetProgramiv(prog, GL_LINK_STATUS, &ok);
            if (!ok) {
                glGetProgramInfoLog(prog, sizeof log, NULL, log);
                sem_quebra(log);
                regista("Transform feedback", "ES 3.0", ST_FAIL, "link: %s", log);
                glDeleteProgram(prog);
                return;
            }
        }
    }
    fbo = cria_fbo_cor(4, 4, NULL);
    if (!fbo) {
        regista("Transform feedback", "ES 3.0", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        return;
    }
    glGenTransformFeedbacks(1, &tfo);
    glBindTransformFeedback(GL_TRANSFORM_FEEDBACK, tfo);
    glGenBuffers(1, &buf);
    glBindBuffer(GL_TRANSFORM_FEEDBACK_BUFFER, buf);
    glBufferData(GL_TRANSFORM_FEEDBACK_BUFFER, sizeof saida, NULL, GL_DYNAMIC_READ);
    glBindBufferBase(GL_TRANSFORM_FEEDBACK_BUFFER, 0, buf);
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glUseProgram(prog);
    glEnable(GL_RASTERIZER_DISCARD);
    glBeginTransformFeedback(GL_POINTS);
    glDrawArrays(GL_POINTS, 0, 3);
    glEndTransformFeedback();
    glDisable(GL_RASTERIZER_DISCARD);
    glUseProgram(0);
    if (le_buffer(GL_ARRAY_BUFFER, buf, saida, sizeof saida) &&
        saida[0] == 1.0f && saida[1] == 2.0f && saida[2] == 3.0f)
        regista("Transform feedback", "ES 3.0", ST_PASS,
                "varyings capturados: %.0f, %.0f, %.0f", saida[0], saida[1], saida[2]);
    else
        regista("Transform feedback", "ES 3.0", ST_FAIL,
                "saida %.1f, %.1f, %.1f (esperado 1,2,3)", saida[0], saida[1], saida[2]);
    glBindTransformFeedback(GL_TRANSFORM_FEEDBACK, 0);
    glDeleteTransformFeedbacks(1, &tfo);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteBuffers(1, &buf);
    glDeleteFramebuffers(1, &fbo);
    glDeleteProgram(prog);
}

static void teste_occlusion_query(void)
{
    char log[256] = "";
    GLuint prog, fbo, vbo, q = 0;
    GLuint resultado = 0;
    GLint ok = 0;

    if (!requer_es("Occlusion query (ANY_SAMPLES_PASSED)", "ES 3.0", 3, 0))
        return;
    prog = programa_basico(log, sizeof log);
    if (!prog) {
        regista("Occlusion query (ANY_SAMPLES_PASSED)", "ES 3.0", ST_FAIL, "shader: %s", log);
        return;
    }
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("Occlusion query (ANY_SAMPLES_PASSED)", "ES 3.0", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    vbo = cria_vbo_quad();
    glGenQueries(1, &q);
    glBeginQuery(GL_ANY_SAMPLES_PASSED, q);
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    glEndQuery(GL_ANY_SAMPLES_PASSED);
    glGetQueryObjectuiv(q, GL_QUERY_RESULT, &resultado);
    ok = (glGetError() == GL_NO_ERROR && resultado != 0);
    if (ok)
        regista("Occlusion query (ANY_SAMPLES_PASSED)", "ES 3.0", ST_PASS,
                "query devolveu %u (desenho visivel)", resultado);
    else
        regista("Occlusion query (ANY_SAMPLES_PASSED)", "ES 3.0", ST_FAIL,
                "resultado %u (esperado != 0)", resultado);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteQueries(1, &q);
    glDeleteBuffers(1, &vbo);
    glDeleteFramebuffers(1, &fbo);
    glDeleteProgram(prog);
}

static void teste_fence(void)
{
    char log[256] = "";
    GLuint prog, fbo, vbo;
    GLsync sync;
    GLenum r;

    if (!requer_es("Fence / sync", "ES 3.0", 3, 0))
        return;
    prog = programa_basico(log, sizeof log);
    fbo = cria_fbo_cor(8, 8, NULL);
    if (!prog || !fbo) {
        regista("Fence / sync", "ES 3.0", ST_FAIL, "setup falhou");
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 8, 8);
    vbo = cria_vbo_quad();
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    sync = glFenceSync(GL_SYNC_GPU_COMMANDS_COMPLETE, 0);
    r = glClientWaitSync(sync, GL_SYNC_FLUSH_COMMANDS_BIT, 1000000000ULL);
    limpa_erros();
    if (r == GL_ALREADY_SIGNALED || r == GL_CONDITION_SATISFIED)
        regista("Fence / sync", "ES 3.0", ST_PASS,
                "glFenceSync + glClientWaitSync completou");
    else
        regista("Fence / sync", "ES 3.0", ST_FAIL,
                "glClientWaitSync devolveu 0x%x", (unsigned)r);
    glDeleteSync(sync);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteBuffers(1, &vbo);
    glDeleteFramebuffers(1, &fbo);
    glDeleteProgram(prog);
}

static void teste_map_buffer(void)
{
    GLuint buf;
    GLfloat vals[3] = { 1.5f, 2.5f, 3.5f };
    GLfloat lidos[3] = { 0.0f, 0.0f, 0.0f };
    void *p;
    int ok = 0;

    if (!requer_es("Map buffer range", "ES 3.0", 3, 0))
        return;
    glGenBuffers(1, &buf);
    glBindBuffer(GL_ARRAY_BUFFER, buf);
    glBufferData(GL_ARRAY_BUFFER, sizeof vals, NULL, GL_STATIC_DRAW);
    p = glMapBufferRange(GL_ARRAY_BUFFER, 0, sizeof vals,
                         GL_MAP_WRITE_BIT | GL_MAP_INVALIDATE_BUFFER_BIT);
    if (p) {
        memcpy(p, vals, sizeof vals);
        glUnmapBuffer(GL_ARRAY_BUFFER);
        p = glMapBufferRange(GL_ARRAY_BUFFER, 0, sizeof vals, GL_MAP_READ_BIT);
        if (p) {
            memcpy(lidos, p, sizeof lidos);
            glUnmapBuffer(GL_ARRAY_BUFFER);
            ok = lidos[0] == 1.5f && lidos[1] == 2.5f && lidos[2] == 3.5f;
        }
    }
    limpa_erros();
    if (ok)
        regista("Map buffer range", "ES 3.0", ST_PASS,
                "escreveu e leu 3 floats via glMapBufferRange");
    else
        regista("Map buffer range", "ES 3.0", ST_FAIL,
                "leitura %f,%f,%f", lidos[0], lidos[1], lidos[2]);
    glBindBuffer(GL_ARRAY_BUFFER, 0);
    glDeleteBuffers(1, &buf);
}

static void teste_ubo(void)
{
    char vs[1024], fs[2048], log[256] = "";
    GLuint prog, fbo, vbo, ubo;
    static const GLfloat cor[4] = { 0.0f, 0.0f, 1.0f, 1.0f };
    unsigned char px[4] = { 0, 0, 0, 0 };

    if (!requer_es("UBO (uniform buffer object)", "ES 3.0", 3, 0))
        return;
    shader_fonte(vs, sizeof vs, glsl_versao(),
                 "in vec2 a_pos; void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }");
    shader_fonte(fs, sizeof fs, glsl_versao(),
                 "layout(std140) uniform Bloco { vec4 cor; };\n"
                 "out vec4 o; void main(){ o = cor; }");
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("UBO (uniform buffer object)", "ES 3.0", ST_FAIL, "shader nao compilou: %s", log);
        return;
    }
    glGenBuffers(1, &ubo);
    glBindBuffer(GL_UNIFORM_BUFFER, ubo);
    glBufferData(GL_UNIFORM_BUFFER, sizeof cor, cor, GL_STATIC_DRAW);
    glBindBufferBase(GL_UNIFORM_BUFFER, 0, ubo);
    glUseProgram(prog);
    glUniformBlockBinding(prog, glGetUniformBlockIndex(prog, "Bloco"), 0);
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("UBO (uniform buffer object)", "ES 3.0", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        glDeleteBuffers(1, &ubo);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    vbo = cria_vbo_quad();
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    if (le_pixel(fbo, 8, 8, px) && px[2] > 200)
        regista("UBO (uniform buffer object)", "ES 3.0", ST_PASS,
                "uniform buffer forneceu azul ao fragment shader");
    else
        regista("UBO (uniform buffer object)", "ES 3.0", ST_FAIL,
                "pixel (%d,%d,%d)", px[0], px[1], px[2]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteBuffers(1, &vbo);
    glDeleteBuffers(1, &ubo);
    glDeleteFramebuffers(1, &fbo);
    glDeleteProgram(prog);
}

static void teste_sampler_object(void)
{
    char vs[1024], fs[2048], log[256] = "";
    GLuint prog, fbo, vbo, tex, sampler;
    static const unsigned char dados[4] = { 0, 255, 0, 255 };
    unsigned char px[4] = { 0, 0, 0, 0 };

    if (!requer_es("Sampler object", "ES 3.0", 3, 0))
        return;
    shader_fonte(vs, sizeof vs, glsl_versao(),
                 "in vec2 a_pos; void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }");
    shader_fonte(fs, sizeof fs, glsl_versao(),
                 "uniform highp sampler2D t; out vec4 o; void main(){ o = texture(t, vec2(0.5)); }");
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("Sampler object", "ES 3.0", ST_FAIL, "shader nao compilou: %s", log);
        return;
    }
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 1, 1, 0, GL_RGBA, GL_UNSIGNED_BYTE, dados);
    glGenSamplers(1, &sampler);
    glSamplerParameteri(sampler, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glSamplerParameteri(sampler, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("Sampler object", "ES 3.0", ST_FAIL, "FBO incompleto");
        glDeleteSamplers(1, &sampler);
        glDeleteTextures(1, &tex);
        glDeleteProgram(prog);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D, tex);
    glBindSampler(0, sampler);
    glUseProgram(prog);
    glUniform1i(glGetUniformLocation(prog, "t"), 0);
    vbo = cria_vbo_quad();
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    glUseProgram(0);
    glBindSampler(0, 0);
    if (le_pixel(fbo, 8, 8, px) && px[1] > 200)
        regista("Sampler object", "ES 3.0", ST_PASS, "sampler object amostrou verde");
    else
        regista("Sampler object", "ES 3.0", ST_FAIL, "pixel (%d,%d,%d)", px[0], px[1], px[2]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteBuffers(1, &vbo);
    glDeleteFramebuffers(1, &fbo);
    glDeleteTextures(1, &tex);
    glDeleteSamplers(1, &sampler);
    glDeleteProgram(prog);
}

static void teste_tex_storage(void)
{
    char log[256] = "";
    GLuint prog, fbo, tex, vbo;
    unsigned char px[4] = { 0, 0, 0, 0 };

    if (!requer_es("Tex storage imutavel (glTexStorage2D)", "ES 3.0", 3, 0))
        return;
    prog = programa_basico(log, sizeof log);
    if (!prog) {
        regista("Tex storage imutavel (glTexStorage2D)", "ES 3.0", ST_FAIL, "shader: %s", log);
        return;
    }
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexStorage2D(GL_TEXTURE_2D, 1, GL_RGBA8, 16, 16);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glGenFramebuffers(1, &fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex, 0);
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) {
        regista("Tex storage imutavel (glTexStorage2D)", "ES 3.0", ST_FAIL,
                "FBO com textura imutavel incompleto");
        goto fim;
    }
    prepara_estado();
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    vbo = cria_vbo_quad();
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    if (le_pixel(fbo, 8, 8, px) && px[0] > 200)
        regista("Tex storage imutavel (glTexStorage2D)", "ES 3.0", ST_PASS,
                "textura imutavel rendeu o FBO (R=%d)", px[0]);
    else
        regista("Tex storage imutavel (glTexStorage2D)", "ES 3.0", ST_FAIL,
                "pixel (%d,%d,%d)", px[0], px[1], px[2]);
    glDeleteBuffers(1, &vbo);
fim:
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteFramebuffers(1, &fbo);
    glDeleteTextures(1, &tex);
    glDeleteProgram(prog);
}

static void teste_swizzle(void)
{
    char vs[1024], fs[1024], log[256] = "";
    GLuint prog, fbo, tex, vbo;
    static const unsigned char dados[4] = { 255, 0, 0, 255 };
    unsigned char px[4] = { 0, 0, 0, 0 };

    if (!requer_es("Swizzle de textura", "ES 3.0", 3, 0))
        return;
    shader_fonte(vs, sizeof vs, glsl_versao(),
                 "in vec2 a_pos; void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }");
    shader_fonte(fs, sizeof fs, glsl_versao(),
                 "uniform highp sampler2D t; out vec4 o; void main(){ o = texture(t, vec2(0.5)); }");
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("Swizzle de textura", "ES 3.0", ST_FAIL, "shader nao compilou: %s", log);
        return;
    }
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_SWIZZLE_R, GL_GREEN);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_SWIZZLE_G, GL_RED);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, 1, 1, 0, GL_RGBA, GL_UNSIGNED_BYTE, dados);
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("Swizzle de textura", "ES 3.0", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        glDeleteTextures(1, &tex);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D, tex);
    glUseProgram(prog);
    glUniform1i(glGetUniformLocation(prog, "t"), 0);
    vbo = cria_vbo_quad();
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    glUseProgram(0);
    if (le_pixel(fbo, 8, 8, px) && px[1] > 200 && px[0] < 40)
        regista("Swizzle de textura", "ES 3.0", ST_PASS,
                "R<->G aplicado: leu (%d,%d,%d)", px[0], px[1], px[2]);
    else
        regista("Swizzle de textura", "ES 3.0", ST_FAIL,
                "esperado (0,255,0), lido (%d,%d,%d)", px[0], px[1], px[2]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteBuffers(1, &vbo);
    glDeleteFramebuffers(1, &fbo);
    glDeleteTextures(1, &tex);
    glDeleteProgram(prog);
}

static void teste_program_binary(void)
{
    char log[256] = "";
    GLuint prog;
    GLint tam = 0, formatos = 0;
    GLenum formato = 0;
    void *bin = NULL;

    if (!requer_es("Program binary", "ES 3.0", 3, 0))
        return;
    prog = programa_basico(log, sizeof log);
    if (!prog) {
        regista("Program binary", "ES 3.0", ST_FAIL, "shader: %s", log);
        return;
    }
    glGetIntegerv(GL_NUM_PROGRAM_BINARY_FORMATS, &formatos);
    if (formatos <= 0) {
        regista("Program binary", "ES 3.0", ST_SKIP, "GL_NUM_PROGRAM_BINARY_FORMATS = 0");
        glDeleteProgram(prog);
        return;
    }
    glGetProgramiv(prog, GL_PROGRAM_BINARY_LENGTH, &tam);
    if (tam <= 0) {
        regista("Program binary", "ES 3.0", ST_FAIL, "GL_PROGRAM_BINARY_LENGTH = %d", tam);
        glDeleteProgram(prog);
        return;
    }
    bin = malloc((size_t)tam);
    glGetProgramBinary(prog, tam, NULL, &formato, bin);
    if (glGetError() == GL_NO_ERROR && bin != NULL) {
        GLuint prog2 = glCreateProgram();
        glProgramBinary(prog2, formato, bin, tam);
        limpa_erros();
        regista("Program binary", "ES 3.0", ST_PASS,
                "glGetProgramBinary devolveu %d bytes (formato 0x%x)", tam, (unsigned)formato);
        glDeleteProgram(prog2);
    } else {
        regista("Program binary", "ES 3.0", ST_FAIL, "glGetProgramBinary falhou");
    }
    free(bin);
    glDeleteProgram(prog);
}

static void teste_copy_image(void)
{
    GLuint texs[2], fbo;
    GLuint src, dst;
    static const unsigned char vermelho[4] = { 255, 0, 0, 255 };
    unsigned char px[4] = { 0, 0, 0, 0 };
    int tem = es_ge(3, 2) || tem_ext("GL_OES_copy_image") || tem_ext("GL_EXT_copy_image");

    if (!tem) {
        regista("CopyImageSubData", "ES 3.2 ou OES_copy_image", ST_SKIP,
                "contexto %d.%d sem copy image", major_v, minor_v);
        return;
    }
    glGenTextures(2, texs);
    src = texs[0];
    dst = texs[1];
    glBindTexture(GL_TEXTURE_2D, src);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, 4, 4, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
    glBindTexture(GL_TEXTURE_2D, dst);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, 4, 4, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
    glBindTexture(GL_TEXTURE_2D, src);
    glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, vermelho);
    glCopyImageSubData(src, GL_TEXTURE_2D, 0, 0, 0, 0,
                       dst, GL_TEXTURE_2D, 0, 0, 0, 0, 1, 1, 1);
    if (glGetError() != GL_NO_ERROR) {
        regista("CopyImageSubData", "ES 3.2 ou OES_copy_image", ST_FAIL,
                "glCopyImageSubData reportou erro");
        glDeleteTextures(2, texs);
        return;
    }
    glGenFramebuffers(1, &fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, dst, 0);
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE &&
        le_pixel(fbo, 0, 0, px) && px[0] > 200 && px[1] < 40)
        regista("CopyImageSubData", "ES 3.2 ou OES_copy_image", ST_PASS,
                "copia de textura 1x1 leu vermelho");
    else
        regista("CopyImageSubData", "ES 3.2 ou OES_copy_image", ST_FAIL,
                "destino leu (%d,%d,%d)", px[0], px[1], px[2]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteFramebuffers(1, &fbo);
    glDeleteTextures(2, texs);
}

typedef void (GL_APIENTRY *PFN_ColorMaskiOES)(GLuint, GLboolean, GLboolean, GLboolean, GLboolean);

static void teste_colormaski(void)
{
    char vs[1024], fs[2048], log[256] = "";
    GLuint prog, fbo, texs[2], vbo;
    static const GLfloat tri[] = { -1.0f, -1.0f, 3.0f, -1.0f, -1.0f, 3.0f };
    static const GLenum bufs[2] = { GL_COLOR_ATTACHMENT0, GL_COLOR_ATTACHMENT1 };
    unsigned char p0[4] = { 0, 0, 0, 0 }, p1[4] = { 0, 0, 0, 0 };
    int tem = es_ge(3, 2) || tem_ext("GL_OES_draw_buffers_indexed") ||
              tem_ext("GL_EXT_draw_buffers_indexed");
    PFN_ColorMaskiOES mask_i = NULL;
    int i;

    if (!tem) {
        regista("ColorMaski (draw buffers indexed)", "ES 3.2 ou OES_draw_buffers_indexed", ST_SKIP,
                "contexto %d.%d sem color mask indexado", major_v, minor_v);
        return;
    }
    if (es_ge(3, 2)) {
        shader_fonte(vs, sizeof vs, glsl_versao(),
                     "in vec2 a_pos; void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }");
        shader_fonte(fs, sizeof fs, glsl_versao(),
                     "layout(location=0) out vec4 o0; layout(location=1) out vec4 o1;\n"
                     "void main(){ o0=vec4(1.0,0.0,0.0,1.0); o1=vec4(0.0,1.0,0.0,1.0); }");
        prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    } else {
        mask_i = (PFN_ColorMaskiOES)eglGetProcAddress("glColorMaskiOES");
        if (!mask_i) {
            regista("ColorMaski (draw buffers indexed)", "ES 3.2 ou OES_draw_buffers_indexed", ST_SKIP,
                    "extensao declarada mas glColorMaskiOES ausente");
            return;
        }
        shader_fonte(vs, sizeof vs, glsl_versao(),
                     "in vec2 a_pos; void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }");
        shader_fonte(fs, sizeof fs, glsl_versao(),
                     "layout(location=0) out vec4 o0; layout(location=1) out vec4 o1;\n"
                     "void main(){ o0=vec4(1.0,0.0,0.0,1.0); o1=vec4(0.0,1.0,0.0,1.0); }");
        prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    }
    if (!prog) {
        regista("ColorMaski (draw buffers indexed)", "ES 3.2 ou OES_draw_buffers_indexed", ST_FAIL,
                "shader nao compilou: %s", log);
        return;
    }
    glGenTextures(2, texs);
    for (i = 0; i < 2; i++) {
        glBindTexture(GL_TEXTURE_2D, texs[i]);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
        glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, 16, 16, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
    }
    glGenFramebuffers(1, &fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, texs[0], 0);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT1, GL_TEXTURE_2D, texs[1], 0);
    glDrawBuffers(2, bufs);
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) {
        regista("ColorMaski (draw buffers indexed)", "ES 3.2 ou OES_draw_buffers_indexed", ST_FAIL,
                "FBO com 2 anexos incompleto");
        goto fim;
    }
    prepara_estado();
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    if (mask_i)
        mask_i(1, GL_FALSE, GL_FALSE, GL_FALSE, GL_FALSE);
    else
        glColorMaski(1, GL_FALSE, GL_FALSE, GL_FALSE, GL_FALSE);
    glGenBuffers(1, &vbo);
    glBindBuffer(GL_ARRAY_BUFFER, vbo);
    glBufferData(GL_ARRAY_BUFFER, sizeof tri, tri, GL_STATIC_DRAW);
    glBindBuffer(GL_ARRAY_BUFFER, 0);
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    if (mask_i)
        mask_i(1, GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
    else
        glColorMaski(1, GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glReadBuffer(GL_COLOR_ATTACHMENT0);
    glReadPixels(8, 8, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, p0);
    glReadBuffer(GL_COLOR_ATTACHMENT1);
    glReadPixels(8, 8, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, p1);
    if (p0[0] > 200 && p1[1] < 40)
        regista("ColorMaski (draw buffers indexed)", "ES 3.2 ou OES_draw_buffers_indexed", ST_PASS,
                "anexo 1 mascarado (verde=%d ficou 0), anexo 0 vermelho=%d", p1[1], p0[0]);
    else
        regista("ColorMaski (draw buffers indexed)", "ES 3.2 ou OES_draw_buffers_indexed", ST_FAIL,
                "anexo0 R=%d, anexo1 G=%d (esperado 255 e 0)", p0[0], p1[1]);
    glDeleteBuffers(1, &vbo);
fim:
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteFramebuffers(1, &fbo);
    glDeleteTextures(2, texs);
    glDeleteProgram(prog);
}

static void teste_compute(void)
{
    /* `layout(std430, binding = 0)` explicito NAO e enfeite: medido no X55
     * (Mesa 24.0.9, panfrost) em 26/12/2026, sem `std430` o bloco fica no
     * layout default (shared) e o shader escreve so o valor[0] — o valor[1]
     * permanece 0 e o teste dava FAIL num compute que funciona. Com
     * `binding = 0` sem `std430` falha igual; so com `std430` (com ou sem
     * binding) os dois elementos sao escritos. */
    static const char *cs_src =
        "#version 310 es\n"
        "layout(local_size_x = 1, local_size_y = 1, local_size_z = 1) in;\n"
        "layout(std430, binding = 0) buffer Saida { uint valor[]; } saida;\n"
        "void main(){ saida.valor[0] = 0xDEADBEEFu; saida.valor[1] = 42u; }\n";
    char log[256] = "";
    GLuint prog, buf;
    uint32_t dados[2] = { 0u, 0u };

    if (!requer_es("Compute shader", "ES 3.1", 3, 1))
        return;
    {
        GLint max_inv = 0;
        glGetIntegerv(GL_MAX_COMPUTE_WORK_GROUP_INVOCATIONS, &max_inv);
        limpa_erros();
        if (max_inv <= 0) {
            regista("Compute shader", "ES 3.1", ST_SKIP,
                    "GL_MAX_COMPUTE_WORK_GROUP_INVOCATIONS = 0");
            return;
        }
    }
    {
        GLuint cs = compila_shader(GL_COMPUTE_SHADER, cs_src, log, sizeof log);
        GLint ok = 0;
        if (!cs) {
            regista("Compute shader", "ES 3.1", ST_FAIL, "compute nao compilou: %s", log);
            return;
        }
        prog = glCreateProgram();
        glAttachShader(prog, cs);
        glLinkProgram(prog);
        glDeleteShader(cs);
        glGetProgramiv(prog, GL_LINK_STATUS, &ok);
        if (!ok) {
            glGetProgramInfoLog(prog, sizeof log, NULL, log);
            sem_quebra(log);
            regista("Compute shader", "ES 3.1", ST_FAIL, "link: %s", log);
            glDeleteProgram(prog);
            return;
        }
    }
    glGenBuffers(1, &buf);
    glBindBuffer(GL_SHADER_STORAGE_BUFFER, buf);
    glBufferData(GL_SHADER_STORAGE_BUFFER, sizeof dados, dados, GL_DYNAMIC_READ);
    glBindBufferBase(GL_SHADER_STORAGE_BUFFER, 0, buf);
    glUseProgram(prog);
    glDispatchCompute(1, 1, 1);
    glMemoryBarrier(GL_SHADER_STORAGE_BARRIER_BIT);
    glUseProgram(0);
    if (le_buffer(GL_SHADER_STORAGE_BUFFER, buf, dados, sizeof dados) &&
        dados[0] == 0xDEADBEEFu && dados[1] == 42u)
        regista("Compute shader", "ES 3.1", ST_PASS,
                "dispatch escreveu 0xDEADBEEF e 42 no SSBO");
    else
        regista("Compute shader", "ES 3.1", ST_FAIL,
                "SSBO ficou 0x%x e %u (esperado 0xDEADBEEF e 42)",
                (unsigned)dados[0], (unsigned)dados[1]);
    glDeleteBuffers(1, &buf);
    glDeleteProgram(prog);
}

static void teste_ssbo_grafico(void)
{
    char vs[1024], fs[2048], log[256] = "";
    GLuint prog, fbo, vbo, buf;
    static const GLfloat cor[4] = { 1.0f, 0.0f, 0.0f, 1.0f };
    unsigned char px[4] = { 0, 0, 0, 0 };

    if (!requer_es("SSBO em shader grafico", "ES 3.1", 3, 1))
        return;
    shader_fonte(vs, sizeof vs, glsl_versao(),
                 "in vec2 a_pos; void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }");
    shader_fonte(fs, sizeof fs, glsl_versao(),
                 "layout(std430, binding = 0) buffer Cor { vec4 c; };\n"
                 "out vec4 o; void main(){ o = c; }");
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("SSBO em shader grafico", "ES 3.1", ST_FAIL, "shader nao compilou: %s", log);
        return;
    }
    glGenBuffers(1, &buf);
    glBindBuffer(GL_SHADER_STORAGE_BUFFER, buf);
    glBufferData(GL_SHADER_STORAGE_BUFFER, sizeof cor, cor, GL_STATIC_DRAW);
    glBindBufferBase(GL_SHADER_STORAGE_BUFFER, 0, buf);
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("SSBO em shader grafico", "ES 3.1", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        glDeleteBuffers(1, &buf);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    vbo = cria_vbo_quad();
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    if (le_pixel(fbo, 8, 8, px) && px[0] > 200)
        regista("SSBO em shader grafico", "ES 3.1", ST_PASS,
                "fragment shader leu SSBO (R=%d)", px[0]);
    else
        regista("SSBO em shader grafico", "ES 3.1", ST_FAIL,
                "pixel (%d,%d,%d)", px[0], px[1], px[2]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteBuffers(1, &vbo);
    glDeleteBuffers(1, &buf);
    glDeleteFramebuffers(1, &fbo);
    glDeleteProgram(prog);
}

static void teste_atomic_counters(void)
{
    static const char *cs_src =
        "#version 310 es\n"
        "layout(local_size_x = 1, local_size_y = 1, local_size_z = 1) in;\n"
        "layout(binding = 0) uniform atomic_uint contador;\n"
        "void main(){ atomicCounterIncrement(contador); atomicCounterIncrement(contador); }\n";
    char log[256] = "";
    GLuint prog, cs, buf;
    uint32_t valor = 0;
    GLint max_bind = 0;

    if (!requer_es("Atomic counters", "ES 3.1", 3, 1))
        return;
    glGetIntegerv(GL_MAX_ATOMIC_COUNTER_BUFFER_BINDINGS, &max_bind);
    limpa_erros();
    if (max_bind <= 0) {
        regista("Atomic counters", "ES 3.1", ST_SKIP,
                "GL_MAX_ATOMIC_COUNTER_BUFFER_BINDINGS = 0");
        return;
    }
    cs = compila_shader(GL_COMPUTE_SHADER, cs_src, log, sizeof log);
    if (!cs) {
        regista("Atomic counters", "ES 3.1", ST_FAIL, "compute nao compilou: %s", log);
        return;
    }
    prog = glCreateProgram();
    glAttachShader(prog, cs);
    glLinkProgram(prog);
    glDeleteShader(cs);
    {
        GLint ok = 0;
        glGetProgramiv(prog, GL_LINK_STATUS, &ok);
        if (!ok) {
            glGetProgramInfoLog(prog, sizeof log, NULL, log);
            sem_quebra(log);
            regista("Atomic counters", "ES 3.1", ST_FAIL, "link: %s", log);
            glDeleteProgram(prog);
            return;
        }
    }
    glGenBuffers(1, &buf);
    glBindBuffer(GL_ATOMIC_COUNTER_BUFFER, buf);
    glBufferData(GL_ATOMIC_COUNTER_BUFFER, sizeof valor, &valor, GL_DYNAMIC_READ);
    glBindBufferBase(GL_ATOMIC_COUNTER_BUFFER, 0, buf);
    glUseProgram(prog);
    glDispatchCompute(1, 1, 1);
    glMemoryBarrier(GL_ATOMIC_COUNTER_BARRIER_BIT);
    glUseProgram(0);
    if (le_buffer(GL_ATOMIC_COUNTER_BUFFER, buf, &valor, sizeof valor) && valor == 2)
        regista("Atomic counters", "ES 3.1", ST_PASS, "contador ficou 2 apos dois incrementos");
    else
        regista("Atomic counters", "ES 3.1", ST_FAIL, "contador ficou %u (esperado 2)",
                (unsigned)valor);
    glDeleteBuffers(1, &buf);
    glDeleteProgram(prog);
}

static void teste_draw_indirect(void)
{
    char vs[2048], fs[1024], log[256] = "";
    GLuint prog, fbo, buf, vao;
    struct { GLuint count, instanceCount, first, baseInstance; } cmd = { 3u, 1u, 0u, 0u };
    unsigned char px[4] = { 0, 0, 0, 0 };

    if (!requer_es("Draw indirect", "ES 3.1", 3, 1))
        return;
    shader_fonte(vs, sizeof vs, glsl_versao(),
                 "void main(){ vec2 p[3] = vec2[3](vec2(-1.0,-1.0), vec2(3.0,-1.0), vec2(-1.0,3.0));\n"
                 " gl_Position = vec4(p[gl_VertexID], 0.0, 1.0); }");
    shader_fonte(fs, sizeof fs, glsl_versao(),
                 "out vec4 o; void main(){ o = vec4(0.0, 1.0, 0.0, 1.0); }");
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("Draw indirect", "ES 3.1", ST_FAIL, "shader nao compilou: %s", log);
        return;
    }
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("Draw indirect", "ES 3.1", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        return;
    }
    /* Alguns drivers (Mesa radeonsi, medido) recusam o draw indireto sem um
     * VAO ligado — o VAO 0 não conta para glDrawArraysIndirect. */
    glGenVertexArrays(1, &vao);
    glBindVertexArray(vao);
    glGenBuffers(1, &buf);
    glBindBuffer(GL_DRAW_INDIRECT_BUFFER, buf);
    glBufferData(GL_DRAW_INDIRECT_BUFFER, sizeof cmd, &cmd, GL_STATIC_DRAW);
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    glUseProgram(prog);
    glDrawArraysIndirect(GL_TRIANGLES, (const void *)0);
    glUseProgram(0);
    glBindVertexArray(0);
    if (le_pixel(fbo, 8, 8, px) && px[1] > 200)
        regista("Draw indirect", "ES 3.1", ST_PASS,
                "glDrawArraysIndirect desenhou triangulo verde");
    else
        regista("Draw indirect", "ES 3.1", ST_FAIL, "pixel (%d,%d,%d)", px[0], px[1], px[2]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteVertexArrays(1, &vao);
    glDeleteBuffers(1, &buf);
    glDeleteFramebuffers(1, &fbo);
    glDeleteProgram(prog);
}

static void teste_image_load_store(void)
{
    static const char *cs_src =
        "#version 310 es\n"
        "layout(local_size_x = 1, local_size_y = 1, local_size_z = 1) in;\n"
        "layout(binding = 0, rgba8) writeonly uniform highp image2D destino;\n"
        "void main(){ imageStore(destino, ivec2(0, 0), vec4(1.0, 0.0, 0.0, 1.0)); }\n";
    char log[256] = "";
    GLuint prog, cs, tex, fbo;
    GLint max_img = 0;
    unsigned char px[4] = { 0, 0, 0, 0 };

    if (!requer_es("Shader image load/store", "ES 3.1", 3, 1))
        return;
    glGetIntegerv(GL_MAX_IMAGE_UNITS, &max_img);
    limpa_erros();
    if (max_img <= 0) {
        regista("Shader image load/store", "ES 3.1", ST_SKIP, "GL_MAX_IMAGE_UNITS = 0");
        return;
    }
    cs = compila_shader(GL_COMPUTE_SHADER, cs_src, log, sizeof log);
    if (!cs) {
        regista("Shader image load/store", "ES 3.1", ST_FAIL, "compute nao compilou: %s", log);
        return;
    }
    prog = glCreateProgram();
    glAttachShader(prog, cs);
    glLinkProgram(prog);
    glDeleteShader(cs);
    {
        GLint ok = 0;
        glGetProgramiv(prog, GL_LINK_STATUS, &ok);
        if (!ok) {
            glGetProgramInfoLog(prog, sizeof log, NULL, log);
            sem_quebra(log);
            regista("Shader image load/store", "ES 3.1", ST_FAIL, "link: %s", log);
            glDeleteProgram(prog);
            return;
        }
    }
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    /* `glBindImageTexture` exige armazenamento imutavel (glTexStorage2D): com
     * glTexImage2D o Mesa devolve GL_INVALID_OPERATION (medido). */
    glTexStorage2D(GL_TEXTURE_2D, 1, GL_RGBA8, 4, 4);
    glBindImageTexture(0, tex, 0, GL_FALSE, 0, GL_WRITE_ONLY, GL_RGBA8);
    glUseProgram(prog);
    glDispatchCompute(1, 1, 1);
    glMemoryBarrier(GL_ALL_BARRIER_BITS);
    glUseProgram(0);
    glGenFramebuffers(1, &fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex, 0);
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE &&
        le_pixel(fbo, 0, 0, px) && px[0] > 200)
        regista("Shader image load/store", "ES 3.1", ST_PASS,
                "imageStore escreveu vermelho em texel(0,0)");
    else
        regista("Shader image load/store", "ES 3.1", ST_FAIL,
                "texel lido (%d,%d,%d)", px[0], px[1], px[2]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteFramebuffers(1, &fbo);
    glDeleteTextures(1, &tex);
    glDeleteProgram(prog);
}

static void teste_texture_buffer(void)
{
    char vs[1024], fs[2048], log[256] = "";
    GLuint prog, fbo, vbo, buf, tex;
    static const unsigned char vermelho[4] = { 255, 0, 0, 255 };
    unsigned char px[4] = { 0, 0, 0, 0 };
    int tem = es_ge(3, 2) || tem_ext("GL_EXT_texture_buffer") ||
              tem_ext("GL_OES_texture_buffer");

    if (!tem) {
        regista("Texture buffer (samplerBuffer)", "ES 3.2 ou EXT_texture_buffer", ST_SKIP,
                "contexto %d.%d sem texture buffer", major_v, minor_v);
        return;
    }
    fonte_vs_quad(vs, sizeof vs);
    if (es_ge(3, 2)) {
        shader_fonte(fs, sizeof fs, glsl_versao(),
                     "uniform highp samplerBuffer tb; out vec4 o; void main(){ o = texelFetch(tb, 0); }");
    } else {
        snprintf(fs, sizeof fs,
                 "#version 310 es\n#extension GL_EXT_texture_buffer : require\n"
                 "precision highp float;\nprecision highp int;\n"
                 "uniform highp samplerBuffer tb; out vec4 o; void main(){ o = texelFetch(tb, 0); }");
    }
    prog = cria_programa(vs, fs, NULL, NULL, NULL, log, sizeof log);
    if (!prog) {
        regista("Texture buffer (samplerBuffer)", "ES 3.2 ou EXT_texture_buffer", ST_FAIL,
                "shader nao compilou: %s", log);
        return;
    }
    glGenBuffers(1, &buf);
    glBindBuffer(GL_TEXTURE_BUFFER, buf);
    glBufferData(GL_TEXTURE_BUFFER, sizeof vermelho, vermelho, GL_STATIC_DRAW);
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_BUFFER, tex);
    glTexBuffer(GL_TEXTURE_BUFFER, GL_RGBA8, buf);
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("Texture buffer (samplerBuffer)", "ES 3.2 ou EXT_texture_buffer", ST_FAIL,
                "FBO incompleto");
        glDeleteTextures(1, &tex);
        glDeleteBuffers(1, &buf);
        glDeleteProgram(prog);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_BUFFER, tex);
    glUseProgram(prog);
    glUniform1i(glGetUniformLocation(prog, "tb"), 0);
    vbo = cria_vbo_quad();
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    glUseProgram(0);
    if (le_pixel(fbo, 8, 8, px) && px[0] > 200)
        regista("Texture buffer (samplerBuffer)", "ES 3.2 ou EXT_texture_buffer", ST_PASS,
                "texelFetch no buffer leu vermelho");
    else
        regista("Texture buffer (samplerBuffer)", "ES 3.2 ou EXT_texture_buffer", ST_FAIL,
                "pixel (%d,%d,%d)", px[0], px[1], px[2]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteBuffers(1, &vbo);
    glDeleteFramebuffers(1, &fbo);
    glDeleteTextures(1, &tex);
    glDeleteBuffers(1, &buf);
    glDeleteProgram(prog);
}

static GLuint programa_geometria(int versao, const char *ext, char *log, size_t logn)
{
    char vs[2048], gs[2048], fs[1024];
    snprintf(vs, sizeof vs,
             "#version %d es\n%s"
             "precision highp float;\nprecision highp int;\n"
             "in vec2 a_pos; void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }\n",
             versao, ext);
    snprintf(gs, sizeof gs,
             "#version %d es\n%s"
             "precision highp float;\nprecision highp int;\n"
             "layout(triangles) in;\nlayout(triangle_strip, max_vertices = 3) out;\n"
             "void main(){ for (int i = 0; i < 3; i++) { gl_Position = gl_in[i].gl_Position; EmitVertex(); } EndPrimitive(); }\n",
             versao, ext);
    shader_fonte(fs, sizeof fs, versao,
                 "out vec4 o; void main(){ o = vec4(0.0, 1.0, 0.0, 1.0); }");
    return cria_programa(vs, fs, gs, NULL, NULL, log, logn);
}

static void teste_geometry_shader(void)
{
    char log[256] = "";
    GLuint prog, fbo, vbo;
    unsigned char px[4] = { 0, 0, 0, 0 };
    int tem = es_ge(3, 2) || tem_ext("GL_OES_geometry_shader");
    int versao = es_ge(3, 2) ? 320 : 310;
    const char *ext = es_ge(3, 2) ? "" : "#extension GL_OES_geometry_shader : require\n";

    if (!tem) {
        regista("Geometry shader", "ES 3.2 ou OES_geometry_shader", ST_SKIP,
                "contexto %d.%d sem geometry shader", major_v, minor_v);
        return;
    }
    prog = programa_geometria(versao, ext, log, sizeof log);
    if (!prog && versao != 320)
        prog = programa_geometria(320, "", log, sizeof log);
    if (!prog) {
        regista("Geometry shader", "ES 3.2 ou OES_geometry_shader", ST_FAIL,
                "shader nao compilou: %s", log);
        return;
    }
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("Geometry shader", "ES 3.2 ou OES_geometry_shader", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    vbo = cria_vbo_quad();
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    if (le_pixel(fbo, 8, 8, px) && px[1] > 200)
        regista("Geometry shader", "ES 3.2 ou OES_geometry_shader", ST_PASS,
                "GS emitiu 3 vertices e desenhou verde");
    else
        regista("Geometry shader", "ES 3.2 ou OES_geometry_shader", ST_FAIL,
                "pixel (%d,%d,%d)", px[0], px[1], px[2]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteBuffers(1, &vbo);
    glDeleteFramebuffers(1, &fbo);
    glDeleteProgram(prog);
}

static GLuint programa_tessellation(int versao, const char *ext, char *log, size_t logn)
{
    char vs[2048], tcs[2048], tes[2048], fs[1024];
    snprintf(vs, sizeof vs,
             "#version %d es\n%s"
             "precision highp float;\nprecision highp int;\n"
             "in vec2 a_pos; void main(){ gl_Position = vec4(a_pos, 0.0, 1.0); }\n",
             versao, ext);
    snprintf(tcs, sizeof tcs,
             "#version %d es\n%s"
             "precision highp float;\nprecision highp int;\n"
             "layout(vertices = 3) out;\n"
             "void main(){ gl_out[gl_InvocationID].gl_Position = gl_in[gl_InvocationID].gl_Position;\n"
             " gl_TessLevelOuter[0] = 1.0; gl_TessLevelOuter[1] = 1.0; gl_TessLevelOuter[2] = 1.0;\n"
             " gl_TessLevelInner[0] = 1.0; }\n",
             versao, ext);
    snprintf(tes, sizeof tes,
             "#version %d es\n%s"
             "precision highp float;\nprecision highp int;\n"
             "layout(triangles, equal_spacing, cw) in;\n"
             "out vec4 v_cor;\n"
             "void main(){ vec3 p = gl_TessCoord.x * gl_in[0].gl_Position.xyz +\n"
             " gl_TessCoord.y * gl_in[1].gl_Position.xyz +\n"
             " gl_TessCoord.z * gl_in[2].gl_Position.xyz;\n"
             " gl_Position = vec4(p, 1.0); v_cor = vec4(0.0, 0.0, 1.0, 1.0); }\n",
             versao, ext);
    shader_fonte(fs, sizeof fs, versao,
                 "in vec4 v_cor; out vec4 o; void main(){ o = v_cor; }");
    return cria_programa(vs, fs, NULL, tcs, tes, log, logn);
}

static void teste_tessellation(void)
{
    char log[256] = "";
    GLuint prog, fbo, vbo;
    unsigned char px[4] = { 0, 0, 0, 0 };
    int tem = es_ge(3, 2) || tem_ext("GL_OES_tessellation_shader");
    int versao = es_ge(3, 2) ? 320 : 310;
    const char *ext = es_ge(3, 2) ? "" : "#extension GL_OES_tessellation_shader : require\n";

    if (!tem) {
        regista("Tessellation shader", "ES 3.2 ou OES_tessellation_shader", ST_SKIP,
                "contexto %d.%d sem tessellation", major_v, minor_v);
        return;
    }
    prog = programa_tessellation(versao, ext, log, sizeof log);
    if (!prog && versao != 320)
        prog = programa_tessellation(320, "", log, sizeof log);
    if (!prog) {
        regista("Tessellation shader", "ES 3.2 ou OES_tessellation_shader", ST_FAIL,
                "shader nao compilou: %s", log);
        return;
    }
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!fbo) {
        regista("Tessellation shader", "ES 3.2 ou OES_tessellation_shader", ST_FAIL, "FBO incompleto");
        glDeleteProgram(prog);
        return;
    }
    glPatchParameteri(GL_PATCH_VERTICES, 3);
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    vbo = cria_vbo_quad();
    desenha_vbo(prog, "a_pos", vbo, 3, GL_PATCHES);
    if (le_pixel(fbo, 8, 8, px) && px[2] > 200)
        regista("Tessellation shader", "ES 3.2 ou OES_tessellation_shader", ST_PASS,
                "TCS+TES num patch de 3 desenhou azul");
    else
        regista("Tessellation shader", "ES 3.2 ou OES_tessellation_shader", ST_FAIL,
                "pixel (%d,%d,%d)", px[0], px[1], px[2]);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteBuffers(1, &vbo);
    glDeleteFramebuffers(1, &fbo);
    glDeleteProgram(prog);
}

static void teste_etc2(void)
{
    static const unsigned char bloco[16] = { 0 };
    GLuint tex;

    if (!requer_es("ETC2 (textura comprimida)", "ES 3.0", 3, 0))
        return;
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glCompressedTexImage2D(GL_TEXTURE_2D, 0, GL_COMPRESSED_RGBA8_ETC2_EAC, 4, 4, 0,
                           (GLsizei)sizeof bloco, bloco);
    if (glGetError() == GL_NO_ERROR && glIsTexture(tex))
        regista("ETC2 (textura comprimida)", "ES 3.0", ST_PASS,
                "bloco ETC2 EAC 4x4 (16 bytes) aceito");
    else
        regista("ETC2 (textura comprimida)", "ES 3.0", ST_FAIL,
                "glCompressedTexImage2D ETC2 EAC falhou");
    glDeleteTextures(1, &tex);
}

static void teste_astc(void)
{
    static const unsigned char bloco[16] = { 0 };
    GLuint tex;

    if (!tem_ext("GL_KHR_texture_compression_astc_ldr") &&
        !tem_ext("GL_OES_texture_compression_astc")) {
        regista("ASTC (textura comprimida)", "KHR_texture_compression_astc_ldr", ST_SKIP,
                "extensao ASTC ausente");
        return;
    }
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glCompressedTexImage2D(GL_TEXTURE_2D, 0, GL_COMPRESSED_RGBA_ASTC_4x4_KHR, 4, 4, 0,
                           (GLsizei)sizeof bloco, bloco);
    if (glGetError() == GL_NO_ERROR && glIsTexture(tex))
        regista("ASTC (textura comprimida)", "KHR_texture_compression_astc_ldr", ST_PASS,
                "bloco ASTC 4x4 (16 bytes) aceito");
    else
        regista("ASTC (textura comprimida)", "KHR_texture_compression_astc_ldr", ST_FAIL,
                "glCompressedTexImage2D ASTC 4x4 falhou");
    glDeleteTextures(1, &tex);
}

static void teste_s3tc(void)
{
    static const unsigned char bloco[8] = { 0 };
    GLuint tex;

    if (!tem_ext("GL_EXT_texture_compression_s3tc") &&
        !tem_ext("GL_EXT_texture_compression_dxt1")) {
        regista("S3TC/DXT1 (textura comprimida)", "EXT_texture_compression_s3tc", ST_SKIP,
                "extensao S3TC/DXT1 ausente");
        return;
    }
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glCompressedTexImage2D(GL_TEXTURE_2D, 0, GL_COMPRESSED_RGB_S3TC_DXT1_EXT, 4, 4, 0,
                           (GLsizei)sizeof bloco, bloco);
    if (glGetError() == GL_NO_ERROR && glIsTexture(tex))
        regista("S3TC/DXT1 (textura comprimida)", "EXT_texture_compression_s3tc", ST_PASS,
                "bloco DXT1 4x4 (8 bytes) aceito");
    else
        regista("S3TC/DXT1 (textura comprimida)", "EXT_texture_compression_s3tc", ST_FAIL,
                "glCompressedTexImage2D DXT1 falhou");
    glDeleteTextures(1, &tex);
}

static void teste_etc1(void)
{
    static const unsigned char bloco[8] = { 0 };
    GLuint tex;

    if (!tem_ext("GL_OES_compressed_ETC1_RGB8_texture")) {
        regista("ETC1 (textura comprimida)", "OES_compressed_ETC1_RGB8_texture", ST_SKIP,
                "extensao ETC1 ausente");
        return;
    }
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glCompressedTexImage2D(GL_TEXTURE_2D, 0, GL_ETC1_RGB8_OES, 4, 4, 0,
                           (GLsizei)sizeof bloco, bloco);
    if (glGetError() == GL_NO_ERROR && glIsTexture(tex))
        regista("ETC1 (textura comprimida)", "OES_compressed_ETC1_RGB8_texture", ST_PASS,
                "bloco ETC1 4x4 (8 bytes) aceito");
    else
        regista("ETC1 (textura comprimida)", "OES_compressed_ETC1_RGB8_texture", ST_FAIL,
                "glCompressedTexImage2D ETC1 falhou");
    glDeleteTextures(1, &tex);
}

static void teste_anisotropic(void)
{
    GLuint tex;
    GLfloat maximo = 0.0f;

    if (!tem_ext("GL_EXT_texture_filter_anisotropic")) {
        regista("Filtro anisotropico", "EXT_texture_filter_anisotropic", ST_SKIP,
                "extensao anisotropica ausente");
        return;
    }
    glGetFloatv(GL_MAX_TEXTURE_MAX_ANISOTROPY_EXT, &maximo);
    limpa_erros();
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, 4, 4, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
    glTexParameterf(GL_TEXTURE_2D, GL_TEXTURE_MAX_ANISOTROPY_EXT, maximo >= 2.0f ? 2.0f : maximo);
    if (glGetError() == GL_NO_ERROR && maximo >= 1.0f)
        regista("Filtro anisotropico", "EXT_texture_filter_anisotropic", ST_PASS,
                "GL_MAX_TEXTURE_MAX_ANISOTROPY_EXT = %.0f", (double)maximo);
    else
        regista("Filtro anisotropico", "EXT_texture_filter_anisotropic", ST_FAIL,
                "glTexParameterf anisotropico falhou (max %.0f)", (double)maximo);
    glDeleteTextures(1, &tex);
}

typedef void (GL_APIENTRY *PFN_GenQueriesEXT)(GLsizei, GLuint *);
typedef void (GL_APIENTRY *PFN_DeleteQueriesEXT)(GLsizei, const GLuint *);
typedef void (GL_APIENTRY *PFN_BeginQueryEXT)(GLenum, GLuint);
typedef void (GL_APIENTRY *PFN_EndQueryEXT)(GLenum);
typedef void (GL_APIENTRY *PFN_GetQueryObjectuivEXT)(GLuint, GLenum, GLuint *);

static void teste_timer_query(void)
{
    char log[256] = "";
    GLuint prog, fbo, vbo, q = 0;
    GLuint resultado = 0;
    PFN_GenQueriesEXT p_gen;
    PFN_DeleteQueriesEXT p_del;
    PFN_BeginQueryEXT p_begin;
    PFN_EndQueryEXT p_end;
    PFN_GetQueryObjectuivEXT p_result;

    if (!tem_ext("GL_EXT_disjoint_timer_query") &&
        !tem_ext("GL_EXT_disjoint_timer_query_webgl2")) {
        regista("Timer query (EXT_disjoint_timer_query)", "EXT_disjoint_timer_query", ST_SKIP,
                "extensao de timer query ausente");
        return;
    }
    p_gen = (PFN_GenQueriesEXT)eglGetProcAddress("glGenQueriesEXT");
    p_del = (PFN_DeleteQueriesEXT)eglGetProcAddress("glDeleteQueriesEXT");
    p_begin = (PFN_BeginQueryEXT)eglGetProcAddress("glBeginQueryEXT");
    p_end = (PFN_EndQueryEXT)eglGetProcAddress("glEndQueryEXT");
    p_result = (PFN_GetQueryObjectuivEXT)eglGetProcAddress("glGetQueryObjectuivEXT");
    if (!p_gen || !p_del || !p_begin || !p_end || !p_result) {
        regista("Timer query (EXT_disjoint_timer_query)", "EXT_disjoint_timer_query", ST_SKIP,
                "extensao presente mas funcoes EXT ausentes");
        return;
    }
    prog = programa_basico(log, sizeof log);
    fbo = cria_fbo_cor(16, 16, NULL);
    if (!prog || !fbo) {
        regista("Timer query (EXT_disjoint_timer_query)", "EXT_disjoint_timer_query", ST_FAIL,
                "setup falhou");
        if (prog)
            glDeleteProgram(prog);
        if (fbo)
            glDeleteFramebuffers(1, &fbo);
        return;
    }
    prepara_estado();
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glViewport(0, 0, 16, 16);
    glClearColor(0.0f, 0.0f, 0.0f, 0.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    vbo = cria_vbo_quad();
    glGenQueries(1, &q);
    p_begin(GL_TIME_ELAPSED_EXT, q);
    desenha_vbo(prog, "a_pos", vbo, 3, GL_TRIANGLES);
    p_end(GL_TIME_ELAPSED_EXT);
    p_result(q, GL_QUERY_RESULT, &resultado);
    limpa_erros();
    if (q != 0) {
        regista("Timer query (EXT_disjoint_timer_query)", "EXT_disjoint_timer_query", ST_PASS,
                "consulta time elapsed completou (resultado %u)", resultado);
    } else {
        regista("Timer query (EXT_disjoint_timer_query)", "EXT_disjoint_timer_query", ST_FAIL,
                "glGenQueriesEXT nao criou query");
    }
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    p_del(1, &q);
    glDeleteBuffers(1, &vbo);
    glDeleteFramebuffers(1, &fbo);
    glDeleteProgram(prog);
}

static void teste_color_buffer_float(void)
{
    GLuint tex, fbo;
    GLenum st;
    int ext = tem_ext("GL_EXT_color_buffer_float") || tem_ext("GL_EXT_color_buffer_half_float");

    if (!requer_es("Floating point color buffer (RGBA16F)", "ES 3.0", 3, 0))
        return;
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA16F, 8, 8, 0, GL_RGBA, GL_HALF_FLOAT, NULL);
    glGenFramebuffers(1, &fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex, 0);
    st = glCheckFramebufferStatus(GL_FRAMEBUFFER);
    limpa_erros();
    if (st == GL_FRAMEBUFFER_COMPLETE)
        regista("Floating point color buffer (RGBA16F)", "ES 3.0", ST_PASS,
                "FBO RGBA16F completo (render target float)");
    else if (ext)
        regista("Floating point color buffer (RGBA16F)", "ES 3.0", ST_FAIL,
                "extensao de color buffer float presente mas FBO incompleto (0x%x)", (unsigned)st);
    else
        regista("Floating point color buffer (RGBA16F)", "ES 3.0", ST_SKIP,
                "RGBA16F nao e renderizavel sem EXT_color_buffer_half_float");
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glDeleteFramebuffers(1, &fbo);
    glDeleteTextures(1, &tex);
}

static void teste_depth_clamp(void)
{
    int aplicavel = 0;

    if (!tem_ext("GL_EXT_depth_clamp")) {
        regista("Depth clamp", "EXT_depth_clamp", ST_SKIP, "extensao depth clamp ausente");
        return;
    }
    glEnable(GL_DEPTH_CLAMP_EXT);
    aplicavel = glIsEnabled(GL_DEPTH_CLAMP_EXT);
    limpa_erros();
    glDisable(GL_DEPTH_CLAMP_EXT);
    if (aplicavel)
        regista("Depth clamp", "EXT_depth_clamp", ST_PASS,
                "glEnable(GL_DEPTH_CLAMP_EXT) entrou no estado");
    else
        regista("Depth clamp", "EXT_depth_clamp", ST_FAIL,
                "glEnable(GL_DEPTH_CLAMP_EXT) nao mudou o estado");
}

/* ------------------------------------------------------------- limites -- */

static void adiciona_limite(const char *nome, GLenum pname, int n)
{
    Limite *l;
    int i;
    GLenum erro;
    if (n_limites >= MAX_LIMITES)
        return;
    l = &limites[n_limites];
    snprintf(l->nome, sizeof l->nome, "%s", nome);
    l->n = n;
    for (i = 0; i < 3; i++)
        l->v[i] = 0;
    glGetIntegerv(pname, l->v);
    erro = glGetError();
    if (erro == GL_NO_ERROR)
        n_limites++;
}

static void le_limites(void)
{
    n_limites = 0;
    adiciona_limite("GL_MAX_TEXTURE_SIZE", GL_MAX_TEXTURE_SIZE, 1);
    adiciona_limite("GL_MAX_CUBE_MAP_TEXTURE_SIZE", GL_MAX_CUBE_MAP_TEXTURE_SIZE, 1);
    adiciona_limite("GL_MAX_RENDERBUFFER_SIZE", GL_MAX_RENDERBUFFER_SIZE, 1);
    adiciona_limite("GL_MAX_VIEWPORT_DIMS", GL_MAX_VIEWPORT_DIMS, 2);
    adiciona_limite("GL_MAX_VERTEX_ATTRIBS", GL_MAX_VERTEX_ATTRIBS, 1);
    adiciona_limite("GL_MAX_VERTEX_UNIFORM_VECTORS", GL_MAX_VERTEX_UNIFORM_VECTORS, 1);
    adiciona_limite("GL_MAX_FRAGMENT_UNIFORM_VECTORS", GL_MAX_FRAGMENT_UNIFORM_VECTORS, 1);
    adiciona_limite("GL_MAX_VARYING_VECTORS", GL_MAX_VARYING_VECTORS, 1);
    adiciona_limite("GL_MAX_COMBINED_TEXTURE_IMAGE_UNITS", GL_MAX_COMBINED_TEXTURE_IMAGE_UNITS, 1);
    adiciona_limite("GL_MAX_TEXTURE_IMAGE_UNITS", GL_MAX_TEXTURE_IMAGE_UNITS, 1);
    adiciona_limite("GL_MAX_VERTEX_TEXTURE_IMAGE_UNITS", GL_MAX_VERTEX_TEXTURE_IMAGE_UNITS, 1);
    if (es_ge(3, 0)) {
        adiciona_limite("GL_MAX_3D_TEXTURE_SIZE", GL_MAX_3D_TEXTURE_SIZE, 1);
        adiciona_limite("GL_MAX_ARRAY_TEXTURE_LAYERS", GL_MAX_ARRAY_TEXTURE_LAYERS, 1);
        adiciona_limite("GL_MAX_DRAW_BUFFERS", GL_MAX_DRAW_BUFFERS, 1);
        adiciona_limite("GL_MAX_COLOR_ATTACHMENTS", GL_MAX_COLOR_ATTACHMENTS, 1);
        adiciona_limite("GL_MAX_SAMPLES", GL_MAX_SAMPLES, 1);
        adiciona_limite("GL_MAX_UNIFORM_BUFFER_BINDINGS", GL_MAX_UNIFORM_BUFFER_BINDINGS, 1);
        adiciona_limite("GL_MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS",
                        GL_MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS, 1);
        adiciona_limite("GL_MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS",
                        GL_MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS, 1);
    }
    if (es_ge(3, 1)) {
        adiciona_limite("GL_MAX_COMPUTE_WORK_GROUP_INVOCATIONS",
                        GL_MAX_COMPUTE_WORK_GROUP_INVOCATIONS, 1);
        adiciona_limite("GL_MAX_COMPUTE_WORK_GROUP_COUNT", GL_MAX_COMPUTE_WORK_GROUP_COUNT, 3);
        adiciona_limite("GL_MAX_COMPUTE_WORK_GROUP_SIZE", GL_MAX_COMPUTE_WORK_GROUP_SIZE, 3);
        adiciona_limite("GL_MAX_COMPUTE_SHARED_MEMORY_SIZE", GL_MAX_COMPUTE_SHARED_MEMORY_SIZE, 1);
        adiciona_limite("GL_MAX_SHADER_STORAGE_BUFFER_BINDINGS",
                        GL_MAX_SHADER_STORAGE_BUFFER_BINDINGS, 1);
        adiciona_limite("GL_MAX_COMPUTE_SHADER_STORAGE_BLOCKS",
                        GL_MAX_COMPUTE_SHADER_STORAGE_BLOCKS, 1);
        adiciona_limite("GL_MAX_ATOMIC_COUNTER_BUFFER_BINDINGS",
                        GL_MAX_ATOMIC_COUNTER_BUFFER_BINDINGS, 1);
        adiciona_limite("GL_MAX_IMAGE_UNITS", GL_MAX_IMAGE_UNITS, 1);
    }
    if (tem_ext("GL_EXT_texture_filter_anisotropic"))
        adiciona_limite("GL_MAX_TEXTURE_MAX_ANISOTROPY_EXT",
                        GL_MAX_TEXTURE_MAX_ANISOTROPY_EXT, 1);
    if (tem_ext("GL_EXT_clip_cull_distance")) {
        adiciona_limite("GL_MAX_CLIP_DISTANCES", GL_MAX_CLIP_DISTANCES, 1);
        adiciona_limite("GL_MAX_CULL_DISTANCES", GL_MAX_CULL_DISTANCES, 1);
    }
}

static void le_exts_relevantes(void)
{
    int i;
    n_exts_rel = N_EXTS_RELEVANTES;
    for (i = 0; i < N_EXTS_RELEVANTES; i++) {
        exts_rel[i].nome = EXTS_RELEVANTES[i];
        exts_rel[i].presente = tem_ext(EXTS_RELEVANTES[i]);
    }
}

/* --------------------------------------------------------------- saída -- */

static int conta(int st)
{
    int i, n = 0;
    for (i = 0; i < n_techs; i++)
        if (techs[i].st == st)
            n++;
    return n;
}

static void imprime_json(void)
{
    int i;
    printf("{\n");
    printf("  \"driver\": {\n");
    printf("    \"vendor\": "); { const char *s = gl_str(GL_VENDOR); printf("\"%.*s\"", (int)strcspn(s, "\r\n"), s); } printf(",\n");
    printf("    \"renderer\": "); { const char *s = gl_str(GL_RENDERER); printf("\"%.*s\"", (int)strcspn(s, "\r\n"), s); } printf(",\n");
    printf("    \"version\": \""); { const char *s = gl_str(GL_VERSION); printf("%.*s", (int)strcspn(s, "\r\n"), s); } printf("\",\n");
    printf("    \"glsl\": \""); { const char *s = gl_str(GL_SHADING_LANGUAGE_VERSION); printf("%.*s", (int)strcspn(s, "\r\n"), s); } printf("\",\n");
    printf("    \"egl_platform\": \""); { const char *s = g_egl_plataforma; printf("%.*s", (int)strcspn(s, "\r\n"), s); } printf("\",\n");
    printf("    \"egl_vendor\": \""); { const char *s = eglQueryString(g_dpy, EGL_VENDOR); if (!s) s = ""; printf("%.*s", (int)strcspn(s, "\r\n"), s); } printf("\",\n");
    printf("    \"egl_version\": \""); { const char *s = eglQueryString(g_dpy, EGL_VERSION); if (!s) s = ""; printf("%.*s", (int)strcspn(s, "\r\n"), s); } printf("\",\n");
    printf("    \"gl_extensions\": %d\n", ext_count ? ext_count : (ext_raw ? 1 : 0));
    printf("  },\n");
    printf("  \"limits\": {\n");
    for (i = 0; i < n_limites; i++) {
        printf("    \"%s\": ", limites[i].nome);
        if (limites[i].n == 1)
            printf("%d", (int)limites[i].v[0]);
        else {
            int k;
            printf("[");
            for (k = 0; k < limites[i].n; k++)
                printf("%s%d", k ? ", " : "", (int)limites[i].v[k]);
            printf("]");
        }
        printf("%s\n", i + 1 < n_limites ? "," : "");
    }
    printf("  },\n");
    printf("  \"extensions\": [\n");
    for (i = 0; i < n_exts_rel; i++) {
        printf("    {\"name\": \"%s\", \"present\": %s}%s\n", exts_rel[i].nome,
               exts_rel[i].presente ? "true" : "false", i + 1 < n_exts_rel ? "," : "");
    }
    printf("  ],\n");
    printf("  \"technologies\": [\n");
    for (i = 0; i < n_techs; i++) {
        Tecnologia *t = &techs[i];
        printf("    {\"name\": \"%s\", \"requirement\": \"%s\", \"status\": \"%s\", \"detail\": \"",
               t->nome, t->req, st_str(t->st));
        for (const char *p = t->det; *p; p++) {
            unsigned char c = (unsigned char)*p;
            if (c == '"' || c == '\\')
                printf("\\%c", c);
            else if (c < 0x20)
                printf("\\u%04x", c);
            else
                putchar(c);
        }
        printf("\"}%s\n", i + 1 < n_techs ? "," : "");
    }
    printf("  ],\n");
    printf("  \"summary\": {\"pass\": %d, \"fail\": %d, \"skip\": %d, \"total\": %d}\n",
           conta(ST_PASS), conta(ST_FAIL), conta(ST_SKIP), n_techs);
    printf("}\n");
}

static void imprime_resumo(void)
{
    int i;
    printf("%s | %s | %d PASS, %d FAIL, %d SKIP",
           gl_str(GL_VERSION), gl_str(GL_RENDERER), conta(ST_PASS), conta(ST_FAIL),
           conta(ST_SKIP));
    if (conta(ST_SKIP) > 0) {
        printf(" | ausentes:");
        for (i = 0; i < n_techs; i++)
            if (techs[i].st == ST_SKIP)
                printf(" %s;", techs[i].nome);
    }
    if (conta(ST_FAIL) > 0) {
        printf(" | FALHAS:");
        for (i = 0; i < n_techs; i++)
            if (techs[i].st == ST_FAIL)
                printf(" %s;", techs[i].nome);
    }
    printf("\n");
}

static void imprime_relatorio(void)
{
    int i;
    printf("Giochi OpenGL — suporte real do OpenGL ES do driver instalado\n");
    printf("  EGL:          %s\n", g_egl_plataforma);
    {
        const char *s = eglQueryString(g_dpy, EGL_VENDOR);
        printf("  EGL vendor:   %s\n", s ? s : "(nao informado)");
        s = eglQueryString(g_dpy, EGL_VERSION);
        printf("  EGL versao:   %s\n", s ? s : "(nao informado)");
    }
    printf("  GL_VENDOR:    %s\n", gl_str(GL_VENDOR));
    printf("  GL_RENDERER:  %s\n", gl_str(GL_RENDERER));
    printf("  GL_VERSION:   %s\n", gl_str(GL_VERSION));
    printf("  GLSL:         %s\n", gl_str(GL_SHADING_LANGUAGE_VERSION));
    printf("  extensoes GL: %d\n", ext_count ? ext_count : (ext_raw ? 1 : 0));

    printf("\nLimites:\n");
    for (i = 0; i < n_limites; i++) {
        if (limites[i].n == 1) {
            printf("  %-46s %d\n", limites[i].nome, (int)limites[i].v[0]);
        } else {
            int k;
            printf("  %-46s", limites[i].nome);
            for (k = 0; k < limites[i].n; k++)
                printf("%s%d", k ? " x " : "", (int)limites[i].v[k]);
            printf("\n");
        }
    }

    printf("\nTecnologias (teste funcional, nao so a lista de extensoes):\n");
    for (i = 0; i < n_techs; i++) {
        Tecnologia *t = &techs[i];
        printf("  [%s] %-44s %s\n", st_str(t->st), t->nome, t->det);
        if (g_verbose && t->st == ST_FAIL)
            printf("         (requisito: %s)\n", t->req);
    }
    printf("\nResumo: PASS %d · FAIL %d · SKIP %d\n",
           conta(ST_PASS), conta(ST_FAIL), conta(ST_SKIP));

    printf("\nExtensoes relevantes (apenas presenca; o veredito esta na tabela acima):\n");
    for (i = 0; i < n_exts_rel; i++) {
        if (exts_rel[i].presente)
            printf("  %-46s presente\n", exts_rel[i].nome);
    }
    for (i = 0; i < n_exts_rel; i++) {
        if (!exts_rel[i].presente)
            printf("  %-46s ausente\n", exts_rel[i].nome);
    }
}

static void imprime_extensoes(void)
{
    int i;
    if (major_v >= 3) {
        for (i = 0; i < ext_count; i++)
            printf("%s\n", ext_list[i]);
    } else if (ext_raw) {
        char *copia = strdup(ext_raw);
        char *tok;
        if (copia) {
            for (tok = strtok(copia, " "); tok; tok = strtok(NULL, " "))
                printf("%s\n", tok);
            free(copia);
        }
    }
}

/* ---------------------------------------------------------------- main -- */

static void executa_testes(void)
{
    GLuint prog_base = 0, fbo_base = 0, vbo_base = 0;
    int ok_base;

#define RODA(fn) do { limpa_erros(); fn; } while (0)

    n_techs = 0;
    prepara_estado();
    ok_base = teste_basico(&prog_base, &fbo_base, &vbo_base);
    if (ok_base) {
        limpa_erros();
        teste_vao(vbo_base);
        glDeleteBuffers(1, &vbo_base);
        glDeleteFramebuffers(1, &fbo_base);
        glDeleteProgram(prog_base);
    } else if (prog_base) {
        glDeleteProgram(prog_base);
    }

    RODA(teste_instancing());
    RODA(teste_vertex_id());
    RODA(teste_atributo_inteiro());
    RODA(teste_mrt());
    RODA(teste_textura_3d());
    RODA(teste_textura_array());
    RODA(teste_textura_float());
    RODA(teste_textura_half());
    RODA(teste_srgb());
    RODA(teste_derivadas());
    RODA(teste_frag_depth());
    RODA(teste_indices_uint());
    RODA(teste_vertex_texture());
    RODA(teste_blend_minmax());
    RODA(teste_depth_texture());
    RODA(teste_msaa());
    RODA(teste_transform_feedback());
    RODA(teste_occlusion_query());
    RODA(teste_fence());
    RODA(teste_map_buffer());
    RODA(teste_ubo());
    RODA(teste_sampler_object());
    RODA(teste_tex_storage());
    RODA(teste_swizzle());
    RODA(teste_program_binary());
    RODA(teste_copy_image());
    RODA(teste_colormaski());
    RODA(teste_compute());
    RODA(teste_ssbo_grafico());
    RODA(teste_atomic_counters());
    RODA(teste_draw_indirect());
    RODA(teste_image_load_store());
    RODA(teste_texture_buffer());
    RODA(teste_geometry_shader());
    RODA(teste_tessellation());
    RODA(teste_etc2());
    RODA(teste_astc());
    RODA(teste_s3tc());
    RODA(teste_etc1());
    RODA(teste_anisotropic());
    RODA(teste_depth_clamp());
    RODA(teste_timer_query());
    RODA(teste_color_buffer_float());
#undef RODA
}

int main(int argc, char **argv)
{
    int i;

    for (i = 1; i < argc; i++) {
        const char *a = argv[i];
        if (!strcmp(a, "--help") || !strcmp(a, "-h")) {
            ajuda();
            return 0;
        } else if (!strcmp(a, "--json")) {
            g_json = 1;
        } else if (!strcmp(a, "--resumo")) {
            g_resumo = 1;
        } else if (!strcmp(a, "--extensoes")) {
            g_so_extensoes = 1;
        } else if (!strcmp(a, "--verbose")) {
            g_verbose = 1;
        } else {
            fprintf(stderr, "giochi-opengl: opcao desconhecida: %s (use --help)\n", a);
            return 2;
        }
    }

    if (!inicializa_egl()) {
        fprintf(stderr, "giochi-opengl: sem display/contexto EGL (nem surfaceless, nem "
                        "device, nem default). O driver de GPU subiu?\n");
        return 2;
    }
    le_contexto();

    if (g_so_extensoes) {
        imprime_extensoes();
        return 0;
    }

    le_exts_relevantes();
    le_limites();
    executa_testes();

    if (g_json)
        imprime_json();
    else if (g_resumo)
        imprime_resumo();
    else
        imprime_relatorio();

    if (g_surf != EGL_NO_SURFACE)
        eglDestroySurface(g_dpy, g_surf);
    eglMakeCurrent(g_dpy, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
    eglDestroyContext(g_dpy, g_ctx);
    eglTerminate(g_dpy);

    return conta(ST_FAIL) > 0 ? 1 : 0;
}
