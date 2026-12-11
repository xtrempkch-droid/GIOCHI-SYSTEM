/* caps-probe.c — o que o PPSSPP VÊ da GPU, sem adivinhar.
 *
 * O `GPUCommonHW::CheckGPUFeatures` decide três coisas por `glGetIntegerv`:
 * `maxClipDistances`, `maxCullDistances` e `depthClampSupported`. Sem clip
 * distance ele cai no "software clipping", que o próprio comentário do fonte
 * chama de fallback para "Mali antigo". Este probe imprime os mesmos números,
 * perguntados do mesmo jeito, para separar "o PPSSPP detectou errado" de "a GPU
 * não tem".
 */
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES2/gl2.h>
#include <stdio.h>
#include <string.h>

#ifndef GL_MAX_CLIP_DISTANCES_EXT
#define GL_MAX_CLIP_DISTANCES_EXT 0x0D32
#endif
#ifndef GL_MAX_CULL_DISTANCES_EXT
#define GL_MAX_CULL_DISTANCES_EXT 0x82F9
#endif

static int tem_ext(const char *lista, const char *nome) {
    size_t n = strlen(nome);
    const char *p = lista;
    while ((p = strstr(p, nome)) != NULL) {
        char antes = (p == lista) ? ' ' : p[-1];
        char depois = p[n];
        if ((antes == ' ' || antes == '\0') && (depois == ' ' || depois == '\0'))
            return 1;
        p += n;
    }
    return 0;
}

int main(void) {
    EGLDisplay dpy = eglGetDisplay(EGL_DEFAULT_DISPLAY);
    if (dpy == EGL_NO_DISPLAY) { puts("sem EGL display"); return 1; }
    if (!eglInitialize(dpy, NULL, NULL)) { puts("eglInitialize falhou"); return 1; }
    if (!eglBindAPI(EGL_OPENGL_ES_API)) { puts("sem ES API"); return 1; }

    const EGLint cfgattr[] = {EGL_SURFACE_TYPE, EGL_PBUFFER_BIT,
                              EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT,
                              EGL_NONE};
    EGLConfig cfg;
    EGLint n = 0;
    if (!eglChooseConfig(dpy, cfgattr, &cfg, 1, &n) || n == 0) {
        puts("sem EGLConfig para ES3");
        return 1;
    }
    const EGLint ctxattr[] = {EGL_CONTEXT_MAJOR_VERSION, 3, EGL_NONE};
    EGLContext ctx = eglCreateContext(dpy, cfg, EGL_NO_CONTEXT, ctxattr);
    if (ctx == EGL_NO_CONTEXT) { puts("sem contexto ES3"); return 1; }
    eglMakeCurrent(dpy, EGL_NO_SURFACE, EGL_NO_SURFACE, ctx);

    printf("vendor   : %s\n", glGetString(GL_VENDOR));
    printf("renderer : %s\n", glGetString(GL_RENDERER));
    printf("version  : %s\n", glGetString(GL_VERSION));
    printf("glsl     : %s\n", glGetString(GL_SHADING_LANGUAGE_VERSION));

    const char *ext = (const char *)glGetString(GL_EXTENSIONS);
    printf("\n=== as três do `GPUCommonHW::CheckGPUFeatures`\n");
    int clip = 0, cull = 0;
    printf("EXT_clip_cull_distance : %s\n", tem_ext(ext, "GL_EXT_clip_cull_distance") ? "SIM" : "nao");
    printf("APPLE_clip_distance    : %s\n", tem_ext(ext, "GL_APPLE_clip_distance") ? "SIM" : "nao");
    printf("ARB_cull_distance      : %s\n", tem_ext(ext, "GL_ARB_cull_distance") ? "SIM" : "nao");
    glGetIntegerv(GL_MAX_CLIP_DISTANCES_EXT, &clip);
    glGetIntegerv(GL_MAX_CULL_DISTANCES_EXT, &cull);
    printf("GL_MAX_CLIP_DISTANCES  : %d   (o PPSSPP exige >= 3)\n", clip);
    printf("GL_MAX_CULL_DISTANCES  : %d   (o PPSSPP exige >= 1)\n", cull);
    printf("depth clamp            : %s\n",
           tem_ext(ext, "GL_ARB_depth_clamp") || tem_ext(ext, "GL_NV_depth_clamp") ? "SIM" : "nao");

    printf("\n=== outras que mudam o desenho\n");
    const char *nomes[] = {
        "GL_EXT_shader_framebuffer_fetch", "GL_ARM_shader_framebuffer_fetch",
        "GL_EXT_shader_framebuffer_fetch_depth_stencil",
        "GL_EXT_blend_minmax", "GL_EXT_blend_func_extended",
        "GL_EXT_draw_buffers", "GL_ARM_mali_program_binary",
        "GL_EXT_multisampled_render_to_texture", "GL_EXT_depth_clamp",
    };
    for (unsigned i = 0; i < sizeof(nomes) / sizeof(nomes[0]); i++)
        printf("%-46s %s\n", nomes[i], tem_ext(ext, nomes[i]) ? "SIM" : "nao");

    printf("\n=== shader: precisão do fragmento\n");
    const char *prec = (const char *)glGetString(GL_SHADING_LANGUAGE_VERSION);
    printf("GL_FRAGMENT_PRECISION_HIGH: %s\n",
           strstr(ext, "GL_FRAGMENT_PRECISION_HIGH") || prec ? "(consultar shader)" : "?");

    eglMakeCurrent(dpy, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
    eglTerminate(dpy);
    return 0;
}
