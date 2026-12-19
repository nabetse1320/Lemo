// lemo-whisper: Whisper (whisper.cpp con Vulkan) para el dictado de Lemo. Ver src/main/stt/whisper-native.ts.
//
// Uso: lemo-whisper --model <ggml-*.bin> [--cpu]
// Carga el modelo una vez (en la GPU discreta con más memoria, si la hay), lo calienta y escribe por stdout una línea JSON:
//   {"type":"ready","device":"...","gpu":true,"ms":N}   o   {"type":"fatal","message":"..."}
// Después atiende peticiones por stdin: una línea JSON {"id":N,"samples":M,"language"?:"es"} seguida de M
// floats de 32 bits (little endian, mono, 16 kHz). Responde una línea {"id":N,"text":"...","ms":T} o
// {"id":N,"error":"..."}. Sale al cerrarse stdin. El registro de whisper.cpp va a stderr.

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <thread>
#include <vector>

#include <fcntl.h>
#include <io.h>

#include "ggml-backend.h"
#include "whisper.h"

static void send(const std::string &line) {
    std::fwrite(line.data(), 1, line.size(), stdout);
    std::fputc('\n', stdout);
    std::fflush(stdout);
}

static std::string escape(const std::string &s) {
    std::string out;
    out.reserve(s.size() + 8);
    for (unsigned char c : s) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    std::snprintf(buf, sizeof buf, "\\u%04x", c);
                    out += buf;
                } else {
                    out += static_cast<char>(c);
                }
        }
    }
    return out;
}

/// Número de la clave `key` en un objeto JSON plano (basta para nuestras peticiones).
static long long json_int(const std::string &json, const char *key, long long fallback) {
    std::string k = std::string("\"") + key + "\"";
    size_t p = json.find(k);
    if (p == std::string::npos) return fallback;
    p = json.find(':', p + k.size());
    if (p == std::string::npos) return fallback;
    return std::strtoll(json.c_str() + p + 1, nullptr, 10);
}

static std::string json_str(const std::string &json, const char *key, const std::string &fallback) {
    std::string k = std::string("\"") + key + "\"";
    size_t p = json.find(k);
    if (p == std::string::npos) return fallback;
    p = json.find('"', json.find(':', p + k.size()));
    if (p == std::string::npos) return fallback;
    size_t e = json.find('"', p + 1);
    if (e == std::string::npos) return fallback;
    return json.substr(p + 1, e - p - 1);
}

/// Índice (entre las GPU, como lo cuenta whisper.cpp) de la GPU discreta con más memoria; -1 si no hay GPU.
static int pick_gpu(std::string &name) {
    int best = -1, cnt = 0, best_discrete = -1;
    size_t best_mem = 0;
    for (size_t i = 0; i < ggml_backend_dev_count(); ++i) {
        ggml_backend_dev_t dev = ggml_backend_dev_get(i);
        enum ggml_backend_dev_type type = ggml_backend_dev_type(dev);
        if (type != GGML_BACKEND_DEVICE_TYPE_GPU && type != GGML_BACKEND_DEVICE_TYPE_IGPU) continue;
        size_t free = 0, total = 0;
        ggml_backend_dev_memory(dev, &free, &total);
        int discrete = type == GGML_BACKEND_DEVICE_TYPE_GPU ? 1 : 0;
        if (best < 0 || discrete > best_discrete || (discrete == best_discrete && total > best_mem)) {
            best = cnt;
            best_discrete = discrete;
            best_mem = total;
            name = ggml_backend_dev_description(dev);
        }
        ++cnt;
    }
    return best;
}

static bool read_exact(void *buf, size_t n) {
    char *p = static_cast<char *>(buf);
    while (n > 0) {
        size_t got = std::fread(p, 1, n, stdin);
        if (got == 0) return false;
        p += got;
        n -= got;
    }
    return true;
}

static bool read_line(std::string &line) {
    line.clear();
    for (;;) {
        int c = std::fgetc(stdin);
        if (c == EOF) return !line.empty();
        if (c == '\n') return true;
        if (c != '\r') line += static_cast<char>(c);
    }
}

static void log_to_stderr(enum ggml_log_level, const char *text, void *) { std::fputs(text, stderr); }

int main(int argc, char **argv) {
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);

    std::string model;
    bool cpu = false;
    for (int i = 1; i < argc; ++i) {
        if (!std::strcmp(argv[i], "--model") && i + 1 < argc) model = argv[++i];
        else if (!std::strcmp(argv[i], "--cpu")) cpu = true;
    }
    if (model.empty()) {
        send(R"({"type":"fatal","message":"Falta --model"})");
        return 2;
    }
    whisper_log_set(log_to_stderr, nullptr);

    auto t0 = std::chrono::steady_clock::now();
    whisper_context_params cparams = whisper_context_default_params();
    std::string device = "CPU";
    int gpu = cpu ? -1 : pick_gpu(device);
    cparams.use_gpu = gpu >= 0;
    cparams.gpu_device = gpu >= 0 ? gpu : 0;
    cparams.flash_attn = gpu >= 0;
    if (gpu < 0) device = "CPU";
    whisper_context *ctx = whisper_init_from_file_with_params(model.c_str(), cparams);
    if (!ctx) {
        send(R"({"type":"fatal","message":"No se pudo cargar el modelo de Whisper"})");
        return 1;
    }
    const int threads = std::max(1, std::min(8, static_cast<int>(std::thread::hardware_concurrency())));
    // Calentamiento: la primera inferencia compila los shaders de Vulkan (unos 12 s la primera vez tras
    // instalar o actualizar el driver; luego los guarda la caché del driver). Mejor aquí que en el dictado.
    {
        std::vector<float> silence(16000, 0.0f);
        whisper_full_params p = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
        p.n_threads = threads;
        p.language = "es";
        p.no_timestamps = true;
        p.print_progress = p.print_realtime = p.print_special = p.print_timestamps = false;
        whisper_full(ctx, p, silence.data(), static_cast<int>(silence.size()));
    }
    auto load_ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
    send("{\"type\":\"ready\",\"device\":\"" + escape(device) + "\",\"gpu\":" + (gpu >= 0 ? "true" : "false") +
         ",\"ms\":" + std::to_string(load_ms) + "}");

    std::string header;
    std::vector<float> audio;
    while (read_line(header)) {
        if (header.empty()) continue;
        long long id = json_int(header, "id", 0);
        long long samples = json_int(header, "samples", -1);
        std::string language = json_str(header, "language", "es");
        if (samples < 0 || samples > 16000LL * 60 * 30) {
            send("{\"id\":" + std::to_string(id) + ",\"error\":\"Petición no válida\"}");
            continue;
        }
        audio.resize(static_cast<size_t>(samples));
        if (samples > 0 && !read_exact(audio.data(), audio.size() * sizeof(float))) break;

        auto t = std::chrono::steady_clock::now();
        whisper_full_params p = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
        p.n_threads = threads;
        p.language = language.c_str();
        p.translate = false;
        p.no_context = true;
        p.no_timestamps = true;
        p.print_progress = false;
        p.print_realtime = false;
        p.print_special = false;
        p.print_timestamps = false;
        p.suppress_blank = true;

        std::string text;
        if (samples > 0) {
            if (whisper_full(ctx, p, audio.data(), static_cast<int>(audio.size())) != 0) {
                send("{\"id\":" + std::to_string(id) + ",\"error\":\"Whisper no pudo transcribir el audio\"}");
                continue;
            }
            for (int i = 0, n = whisper_full_n_segments(ctx); i < n; ++i) text += whisper_full_get_segment_text(ctx, i);
        }
        auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t).count();
        send("{\"id\":" + std::to_string(id) + ",\"text\":\"" + escape(text) + "\",\"ms\":" + std::to_string(ms) + "}");
    }
    whisper_free(ctx);
    return 0;
}
