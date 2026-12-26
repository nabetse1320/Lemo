#pragma once
#include <Arduino.h>
#include <LittleFS.h>
#include <Preferences.h>
#include <Wire.h>
#include <cJSON.h>
#include <esp_heap_caps.h>
#include <freertos/idf_additions.h>
#include <mbedtls/base64.h>
#include <atomic>
#include <mutex>
#include "Pines.h"
#include "src/lua/lua.hpp"

// Programas en Lua que Lemo escribe y la placa guarda y ejecuta sola, con o sin PC. Cada uno corre en su tarea,
// con su memoria contada, y solo puede tocar los pines que declaró. No ven la clave, el Wi-Fi ni los archivos.
// Se guardan en la partición ffat, que el resto del firmware no usa: /<nombre>.lua, con una línea de datos delante.
class Programas {
 public:
  static constexpr int GUARDADOS = 16, A_LA_VEZ = 4;
  static constexpr size_t CODIGO = 16 * 1024, SALIDA = 2048, MEMORIA = 256 * 1024, PILA = 128 * 1024;
  static constexpr uint32_t SIN_PAUSA = 10000;  // Lo que puede calcular un programa sin sleep() ni wait().

  explicit Programas(Pines& pines) : pines_(pines) {}

  void begin() {
    guardado_.begin("lemo-prog", false);
    const esp_reset_reason_t motivo = esp_reset_reason();
    const bool mala = motivo == ESP_RST_PANIC || motivo == ESP_RST_INT_WDT || motivo == ESP_RST_TASK_WDT ||
                      motivo == ESP_RST_WDT || motivo == ESP_RST_BROWNOUT || guardado_.getBool("colgado", false);
    caidas_ = mala ? guardado_.getUChar("caidas", 0) + 1 : 0;
    if (guardado_.getBool("colgado", false)) guardado_.putBool("colgado", false);
    guardado_.getString("culpa", culpa_, sizeof culpa_);
    if (culpa_[0]) guardado_.remove("culpa");
    if (caidas_ || guardado_.getUChar("caidas", 0)) guardado_.putUChar("caidas", caidas_);
    seguro_ = caidas_ >= 3;
    avisos_ = xQueueCreate(16, sizeof(Aviso));
    // Formatear la primera vez tarda: en su tarea, para que el táctil y las radios no esperen.
    xTaskCreate([](void* yo) { static_cast<Programas*>(yo)->montar(); vTaskDelete(nullptr); }, "lemo-disco", 6144, this, 1, nullptr);
  }

  void update() {
    if (!listo_) return;
    if (!arrancado_) {
      arrancado_ = true;
      for (Ficha* f : fichas_) if (f && f->automatico && !seguro_) correr(f->nombre, nullptr);
    }
    if (caidas_ && !seguro_ && millis() > 120000) { caidas_ = 0; guardado_.putUChar("caidas", 0); }
    for (Ranura& r : ranuras_) {
      if (!r.ocupada) continue;
      if (r.fin) { if (eTaskGetState(r.tarea) == eSuspended) recoger(r); continue; }
      const uint32_t ahora = millis();
      if (!r.parar && int32_t(ahora - r.pausa) > int32_t(SIN_PAUSA + 5000)) pedirParar(r, LARGO);
      // Atascado dentro de una función de Lua, donde no se le puede parar: solo queda reiniciar.
      if (r.parar && ahora - r.pedido > 6000) {
        guardado_.putBool("colgado", true);
        guardado_.putString("culpa", r.ficha->nombre);
        ESP.restart();
      }
    }
  }

  // ---------- Órdenes de Lemo (desde la tarea principal) ----------

  const char* guardar(const char* nombre, const char* desc, bool automatico, uint64_t pines, uint32_t segundos, const char* codigo) {
    if (const char* e = disponible()) return e;
    if (!nombreValido(nombre)) return "El nombre lleva de 1 a 24 letras minúsculas, números, guiones o guiones bajos";
    if (!codigo || !*codigo) return "Falta el código";
    const size_t largo = strlen(codigo);
    if (largo > CODIGO) return "El programa pasa de 16 KB";
    if (segundos > 86400) return "El límite va de 0 (sin límite) a 86400 segundos";
    for (int p = 0; p < 64; ++p) if (pines >> p & 1 && !Pines::permitido(p)) return "Ha declarado un pin que no se puede usar";
    if (const char* e = comprobar(nombre, codigo, largo)) return e;
    Ficha* f = buscar(nombre);
    if (f && corriendo(*f)) { parar(nombre); if (!esperar(*f)) return "El programa anterior no se paró"; }
    int hueco = -1;
    if (!f) {
      for (int i = 0; i < GUARDADOS; ++i) if (!fichas_[i]) { hueco = i; break; }
      if (hueco < 0) return "Ya hay 16 programas: borra alguno";
    }
    Ficha nueva;
    strlcpy(nueva.nombre, nombre, sizeof nueva.nombre);
    strlcpy(nueva.desc, desc ? desc : "", sizeof nueva.desc);
    recortar(nueva.desc);
    nueva.automatico = automatico; nueva.pines = pines; nueva.segundos = segundos; nueva.tam = largo;
    if (!escribir(nueva, codigo)) return "No se pudo guardar en la memoria de la placa";
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    if (f) { nueva.salida = f->salida; *f = nueva; if (f->salida) f->salida[0] = 0; }
    else fichas_[hueco] = new Ficha(nueva);
    caidas_ = 0; seguro_ = false;
    guardado_.putUChar("caidas", 0);
    return nullptr;
  }

  const char* cambiarAuto(const char* nombre, bool automatico) {
    if (const char* e = disponible()) return e;
    Ficha* f = buscar(nombre);
    if (!f) return NO_HAY;
    char* codigo = leer(nombre);
    if (!codigo) return "No se pudo leer el programa";
    Ficha nueva = *f;
    nueva.automatico = automatico;
    const bool bien = escribir(nueva, codigo);
    free(codigo);
    if (!bien) return "No se pudo guardar en la memoria de la placa";
    f->automatico = automatico;
    return nullptr;
  }

  // `dato` pasa a ser del programa (o se libera).
  const char* correr(const char* nombre, cJSON* dato) {
    const char* e = arrancar(nombre, dato);
    if (e) cJSON_Delete(dato);
    return e;
  }

  const char* parar(const char* nombre) {
    Ficha* f = buscar(nombre);
    if (!f) return NO_HAY;
    for (Ranura& r : ranuras_) if (r.ocupada && r.ficha == f) pedirParar(r, nullptr);
    return nullptr;
  }
  void pararTodo() { for (Ranura& r : ranuras_) if (r.ocupada) pedirParar(r, nullptr); }

  const char* borrar(const char* nombre) {
    if (const char* e = disponible()) return e;
    for (Ficha*& f : fichas_) {
      if (!f || strcmp(f->nombre, nombre ? nombre : "")) continue;
      if (corriendo(*f)) { parar(nombre); if (!esperar(*f)) return "El programa no se paró"; }
      if (!LittleFS.remove(ruta(nombre))) return "No se pudo borrar de la memoria de la placa";
      std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
      free(f->salida);
      delete f;
      f = nullptr;
      return nullptr;
    }
    return NO_HAY;
  }

  // Código guardado, de malloc. nullptr si no está.
  char* leer(const char* nombre) {
    if (!listo_ || !buscar(nombre)) return nullptr;
    File a = LittleFS.open(ruta(nombre), "r");
    if (!a) return nullptr;
    a.readStringUntil('\n');
    const size_t n = a.available();
    char* codigo = n <= CODIGO ? (char*)heap_caps_malloc(n + 1, MALLOC_CAP_SPIRAM) : nullptr;
    if (codigo) codigo[a.readBytes(codigo, n)] = 0;
    return codigo;
  }

  // Reparte un suceso a los programas que corren. `dato` no se modifica. Devuelve a cuántos llegó.
  int suceso(const char* nombre, const cJSON* dato = nullptr) {
    int n = 0;
    for (Ranura& r : ranuras_) {
      if (!r.ocupada || r.fin || !r.sucesos) continue;
      Suceso s;
      strlcpy(s.nombre, nombre, sizeof s.nombre);
      s.dato = dato ? cJSON_Duplicate(dato, true) : nullptr;
      if (xQueueSend(r.sucesos, &s, 0) == pdTRUE) ++n;
      else cJSON_Delete(s.dato);
    }
    return n;
  }

  bool hayAvisos() const { return avisos_ && uxQueueMessagesWaiting(avisos_); }
  cJSON* avisos() {
    cJSON* lista = cJSON_CreateArray();
    Aviso a;
    while (xQueueReceive(avisos_, &a, 0) == pdTRUE) {
      cJSON* o = cJSON_CreateObject();
      cJSON_AddStringToObject(o, "n", a.nombre);
      cJSON_AddStringToObject(o, "de", a.programa);
      if (a.tipo == 'n') cJSON_AddNumberToObject(o, "d", a.numero);
      if (a.tipo == 'b') cJSON_AddBoolToObject(o, "d", a.numero != 0);
      if (a.tipo == 's') cJSON_AddStringToObject(o, "d", a.texto);
      cJSON_AddItemToArray(lista, o);
    }
    return lista;
  }

  cJSON* lista() {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    cJSON* lista = cJSON_CreateArray();
    for (const Ficha* f : fichas_) {
      if (!f) continue;
      cJSON* o = cJSON_CreateObject();
      cJSON_AddStringToObject(o, "n", f->nombre);
      cJSON_AddStringToObject(o, "d", f->desc);
      cJSON_AddBoolToObject(o, "auto", f->automatico);
      cJSON_AddNumberToObject(o, "seg", f->segundos);
      cJSON_AddNumberToObject(o, "tam", f->tam);
      cJSON* pines = cJSON_AddArrayToObject(o, "pines");
      for (int p = 0; p < 64; ++p) if (f->pines >> p & 1) cJSON_AddItemToArray(pines, cJSON_CreateNumber(p));
      static const char* const ESTADOS[] = {"nunca", "corriendo", "terminado", "parado", "fallo"};
      cJSON_AddStringToObject(o, "estado", ESTADOS[f->estado]);
      if (f->pila) cJSON_AddNumberToObject(o, "pila", f->pila);
      if (f->error[0]) cJSON_AddStringToObject(o, "error", f->error);
      cJSON_AddItemToArray(lista, o);
    }
    return lista;
  }
  // Lo que imprimió la última vez. nullptr si no existe.
  cJSON* salida(const char* nombre) {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    const Ficha* f = buscar(nombre);
    return f ? cJSON_CreateString(f->salida ? f->salida : "") : nullptr;
  }

  bool listo() const { return listo_; }
  bool seguro() const { return seguro_; }
  int caidas() const { return caidas_; }
  void tocado(bool si) { tocado_ = si; }
  const char* disponible() const {
    if (!psramFound()) return "Los programas necesitan la memoria PSRAM y esta placa no la tiene o no arranca";
    if (roto_) return "La memoria de programas de la placa no funciona";
    if (!listo_) return "La placa está preparando su memoria de programas: prueba en un minuto";
    return nullptr;
  }

 private:
  enum Estado : uint8_t { Nunca, Corriendo, Terminado, Parado, Fallo };
  struct Ficha {
    char nombre[25]{}, desc[161]{}, error[200]{};
    bool automatico = false;
    uint64_t pines = 0;
    uint32_t segundos = 0;
    uint16_t tam = 0;
    Estado estado = Nunca;
    char* salida = nullptr;
    uint32_t pila = 0;  // Lo que quedó libre de la pila en el peor momento.
  };
  struct Suceso { char nombre[25]; cJSON* dato; };
  struct Aviso { char nombre[25], programa[25], tipo, texto[65]; double numero; };
  struct Ranura {
    Programas* yo = nullptr;
    Ficha* ficha = nullptr;
    TaskHandle_t tarea = nullptr;
    QueueHandle_t sucesos = nullptr;
    char* codigo = nullptr;
    size_t largo = 0, usado = 0;
    cJSON *dato = nullptr, *enMano = nullptr;
    uint32_t inicio = 0, segundos = 0, cedido = 0, pedido = 0;
    std::atomic<uint32_t> pausa{0};
    std::atomic<bool> parar{false}, fin{false};
    std::atomic<const char*> motivo{nullptr};
    uint64_t pines = 0;
    uint8_t quien = 0;
    bool ocupada = false, i2c = false, comprobar = false;
    Estado estado = Nunca;
    char error[200]{};
  };
  static constexpr const char* NO_HAY = "No hay ningún programa con ese nombre";
  static constexpr const char* LARGO = "Lleva 10 segundos calculando sin pausa: usa sleep() o wait()";

  static bool nombreValido(const char* n) {
    if (!n || !*n || strlen(n) > 24) return false;
    for (; *n; ++n) if (!(*n >= 'a' && *n <= 'z') && !(*n >= '0' && *n <= '9') && *n != '-' && *n != '_') return false;
    return true;
  }
  // strlcpy puede partir una letra con tilde: fuera el trozo.
  static void recortar(char* t) {
    size_t n = strlen(t), i = n;
    while (i && (t[i - 1] & 0xC0) == 0x80) --i;
    if (!i || !(t[i - 1] & 0x80)) return;
    const uint8_t c = t[i - 1];
    if (n - i + 1 < (c >= 0xF0 ? 4u : c >= 0xE0 ? 3u : 2u)) t[i - 1] = 0;
  }
  static String ruta(const char* nombre) { return "/" + String(nombre) + ".lua"; }
  Ficha* buscar(const char* nombre) {
    if (nombre) for (Ficha* f : fichas_) if (f && !strcmp(f->nombre, nombre)) return f;
    return nullptr;
  }
  bool corriendo(const Ficha& f) const {
    for (const Ranura& r : ranuras_) if (r.ocupada && r.ficha == &f) return true;
    return false;
  }
  bool esperar(const Ficha& f) {
    for (int i = 0; i < 100 && corriendo(f); ++i) { delay(10); update(); }
    return !corriendo(f);
  }

  // ---------- Memoria de la placa ----------

  void montar() {
    if (!LittleFS.begin(false, "/littlefs", 4, "ffat") && !LittleFS.begin(true, "/littlefs", 4, "ffat")) { roto_ = true; return; }
    File raiz = LittleFS.open("/");
    int n = 0;
    for (File a = raiz.openNextFile(); a && n < GUARDADOS; a = raiz.openNextFile()) {
      const String nombre = a.name();
      if (!nombre.endsWith(".lua")) continue;  // Una copia a medias (.tmp) de un corte de luz.
      const String cabeza = a.readStringUntil('\n');
      Ficha* f = new Ficha;
      strlcpy(f->nombre, nombre.substring(0, nombre.length() - 4).c_str(), sizeof f->nombre);
      int automatico = 0;
      unsigned long segundos = 0;
      unsigned long long pines = 0;
      char desc[221]{};
      if (!nombreValido(f->nombre) || sscanf(cabeza.c_str(), "--LEMO1 %d %lu %llx %220s", &automatico, &segundos, &pines, desc) < 3) { delete f; continue; }
      size_t largo = 0;
      if (mbedtls_base64_decode((uint8_t*)f->desc, sizeof f->desc - 1, &largo, (const uint8_t*)desc, strlen(desc))) largo = 0;
      f->desc[largo] = 0;
      f->automatico = automatico; f->segundos = segundos; f->pines = pines; f->tam = a.available();
      if (!strcmp(f->nombre, culpa_)) {
        f->estado = Fallo;
        strlcpy(f->error, "Se quedó atascado, no se pudo parar y la placa se reinició", sizeof f->error);
      }
      fichas_[n++] = f;
    }
    listo_ = true;
  }
  bool escribir(const Ficha& f, const char* codigo) {
    char desc[221]{};
    size_t n = 0;
    if (mbedtls_base64_encode((uint8_t*)desc, sizeof desc, &n, (const uint8_t*)f.desc, strlen(f.desc))) return false;
    const String nueva = "/" + String(f.nombre) + ".tmp";
    File a = LittleFS.open(nueva, "w");
    if (!a) return false;
    a.printf("--LEMO1 %d %lu %llx %s\n", f.automatico, (unsigned long)f.segundos, (unsigned long long)f.pines, desc);
    const size_t largo = strlen(codigo);
    const bool bien = a.write((const uint8_t*)codigo, largo) == largo;
    a.close();
    // El cambio de nombre es de una vez: un corte de luz deja el programa de antes o el nuevo, nunca medio.
    return bien && LittleFS.rename(nueva, ruta(f.nombre));
  }

  // ---------- Ejecución ----------

  const char* lanzar(Ranura& r) {
    r.usado = 0; r.cedido = r.pedido = 0;
    r.parar = r.fin = false;
    r.motivo = nullptr;
    r.error[0] = 0;
    r.enMano = nullptr;
    r.i2c = false;
    r.inicio = millis();
    r.pausa = r.inicio;
    r.estado = Corriendo;
    r.ocupada = true;
    // Núcleo 1, con el táctil y las órdenes, y a su misma prioridad: se reparten el tiempo.
    if (xTaskCreatePinnedToCoreWithCaps(tarea, "lemo-lua", PILA, &r, 1, &r.tarea, 1, MALLOC_CAP_SPIRAM) == pdPASS) return nullptr;
    r.ocupada = false;
    return "No queda memoria en la placa para otro programa";
  }

  const char* comprobar(const char* nombre, const char* codigo, size_t largo) {
    Ranura& r = prueba_;
    if (r.ocupada) return "La placa está ocupada: repite en un momento";
    static Ficha ficha;
    strlcpy(ficha.nombre, nombre, sizeof ficha.nombre);
    r.yo = this; r.ficha = &ficha; r.comprobar = true; r.segundos = 0;
    r.codigo = (char*)codigo; r.largo = largo;
    if (const char* e = lanzar(r)) return e;
    for (int i = 0; i < 3000 && !(r.fin && eTaskGetState(r.tarea) == eSuspended); ++i) delay(1);
    if (!r.fin) { guardado_.putBool("colgado", true); ESP.restart(); }
    vTaskDeleteWithCaps(r.tarea);
    r.ocupada = false;
    if (r.estado != Fallo) return nullptr;
    strlcpy(errata_, r.error, sizeof errata_);
    return errata_;
  }

  const char* arrancar(const char* nombre, cJSON* dato) {
    if (const char* e = disponible()) return e;
    Ficha* f = buscar(nombre);
    if (!f) return NO_HAY;
    if (corriendo(*f)) { parar(nombre); if (!esperar(*f)) return "Ya estaba corriendo y no se paró"; }
    int i = 0;
    while (i < A_LA_VEZ && ranuras_[i].ocupada) ++i;
    if (i == A_LA_VEZ) return "Ya hay 4 programas corriendo: para alguno";
    Ranura& r = ranuras_[i];
    r.yo = this; r.ficha = f; r.comprobar = false; r.segundos = f->segundos; r.pines = f->pines;
    r.quien = Pines::LEMO + 1 + i;
    r.codigo = leer(nombre);
    if (!r.codigo) return "No se pudo leer el programa";
    r.largo = strlen(r.codigo);
    int pin = 0;
    if (const char* e = pines_.tomar(r.pines, r.quien, pin)) {
      free(r.codigo);
      snprintf(errata_, sizeof errata_, "%s (pin %d)", e, pin);
      return errata_;
    }
    if (!f->salida) f->salida = (char*)heap_caps_calloc(1, SALIDA + 1, MALLOC_CAP_SPIRAM);
    if (f->salida) f->salida[0] = 0;
    f->error[0] = 0;
    f->estado = Corriendo;
    r.sucesos = xQueueCreate(8, sizeof(Suceso));
    r.dato = dato;
    if (const char* e = lanzar(r)) {
      vQueueDelete(r.sucesos); r.sucesos = nullptr; r.dato = nullptr;
      free(r.codigo);
      pines_.soltarDe(r.quien, true);
      f->estado = Fallo;
      return e;
    }
    return nullptr;
  }

  static void pedirParar(Ranura& r, const char* motivo) {
    if (r.parar) return;
    r.motivo = motivo;
    r.pedido = millis();
    r.parar = true;
  }

  void recoger(Ranura& r) {
    const uint32_t pila = uxTaskGetStackHighWaterMark(r.tarea);
    vTaskDeleteWithCaps(r.tarea);
    if (r.i2c) { Wire.end(); i2c_ = false; }
    pines_.soltarDe(r.quien, r.estado != Terminado);
    Suceso s;
    while (xQueueReceive(r.sucesos, &s, 0) == pdTRUE) cJSON_Delete(s.dato);
    vQueueDelete(r.sucesos);
    r.sucesos = nullptr;
    cJSON_Delete(r.dato);
    cJSON_Delete(r.enMano);
    r.dato = r.enMano = nullptr;
    free(r.codigo);
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    r.ficha->estado = r.estado;
    r.ficha->pila = pila;
    strlcpy(r.ficha->error, r.error, sizeof r.ficha->error);
    r.ocupada = false;
  }

  static void tarea(void* p) {
    Ranura& r = *static_cast<Ranura*>(p);
    r.estado = Fallo;
    lua_State* L = lua_newstate(memoria, &r);
    if (L) {
      *static_cast<Ranura**>(lua_getextraspace(L)) = &r;
      lua_pushcfunction(L, principal);
      if (lua_pcall(L, 0, 0, 0) == LUA_OK) r.estado = Terminado;
      else if (!r.parar) strlcpy(r.error, lua_type(L, -1) == LUA_TSTRING ? lua_tostring(L, -1) : "Error sin texto", sizeof r.error);
      if (r.parar) {
        const char* motivo = r.motivo;
        r.estado = Parado;
        if (motivo) strlcpy(r.error, motivo, sizeof r.error);
      }
      recortar(r.error);
      lua_close(L);
    } else strlcpy(r.error, "No queda memoria", sizeof r.error);
    r.fin = true;
    vTaskSuspend(nullptr);
  }

  static Ranura& de(lua_State* L) { return **static_cast<Ranura**>(lua_getextraspace(L)); }

  static void* memoria(void* ud, void* p, size_t antes, size_t ahora) {
    Ranura& r = *static_cast<Ranura*>(ud);
    if (!p) antes = 0;
    if (!ahora) { free(p); r.usado -= antes; return nullptr; }
    if (ahora > antes && r.usado + (ahora - antes) > MEMORIA) return nullptr;
    void* n = heap_caps_realloc(p, ahora, MALLOC_CAP_SPIRAM);
    if (n) r.usado += ahora - antes;
    return n;
  }

  // Cada 1000 pasos de Lua y en cada pausa: aquí se para, se limita y se cede el sitio.
  static void revisar(lua_State* L) {
    Ranura& r = de(L);
    const uint32_t t = millis();
    if (!r.parar && r.segundos && t - r.inicio > r.segundos * 1000) pedirParar(r, "Llegó a su límite de tiempo");
    if (!r.parar && int32_t(t - r.pausa) > int32_t(SIN_PAUSA)) pedirParar(r, LARGO);
    if (r.parar) {
      lua_sethook(L, gancho, LUA_MASKCOUNT, 1);  // Que un pcall del programa no pueda seguir como si nada.
      luaL_error(L, "parado");
    }
    if (t - r.cedido > 20) { vTaskDelay(1); r.cedido = millis(); }
  }
  static void gancho(lua_State* L, lua_Debug*) { revisar(L); }
  static void dormir(lua_State* L, uint32_t ms) {
    Ranura& r = de(L);
    const uint32_t desde = millis();
    do {
      r.pausa = millis();
      revisar(L);
      const uint32_t falta = ms - min(ms, uint32_t(millis() - desde));
      vTaskDelay(pdMS_TO_TICKS(min(falta, uint32_t(20))));
    } while (millis() - desde < ms);
    r.pausa = millis();
  }

  static int principal(lua_State* L) {
    Ranura& r = de(L);
    lua_sethook(L, gancho, LUA_MASKCOUNT, 1000);
    static const luaL_Reg BIBLIOTECAS[] = {{"_G", luaopen_base}, {"table", luaopen_table}, {"string", luaopen_string},
                                           {"math", luaopen_math}, {"utf8", luaopen_utf8}, {nullptr, nullptr}};
    for (const luaL_Reg* b = BIBLIOTECAS; b->func; ++b) { luaL_requiref(L, b->name, b->func, 1); lua_pop(L, 1); }
    for (const char* fuera : {"dofile", "loadfile", "load", "collectgarbage", "warn"}) { lua_pushnil(L); lua_setglobal(L, fuera); }
    lua_getglobal(L, "string"); lua_pushnil(L); lua_setfield(L, -2, "dump"); lua_pop(L, 1);
    static const luaL_Reg PROPIAS[] = {
      {"print", imprimir}, {"setmetatable", metatabla}, {"sleep", pausa}, {"millis", reloj}, {"wait", esperarSuceso}, {"emit", emitir},
      {"touched", tocar}, {"pinMode", pinModo}, {"digitalWrite", pinPoner}, {"digitalRead", pinLeer}, {"analogRead", pinAnalogico},
      {"pwm", pinPwm}, {"servo", pinServo}, {"tone", pinTono}, {"pulse", pinPulso}, {"pulseIn", pinMedir},
      {"i2c", i2cAbrir}, {"i2cScan", i2cBuscar}, {"i2cWrite", i2cEscribir}, {"i2cRead", i2cLeer}, {nullptr, nullptr}};
    for (const luaL_Reg* f = PROPIAS; f->func; ++f) lua_register(L, f->name, f->func);
    char nombre[27];
    snprintf(nombre, sizeof nombre, "=%s", r.ficha->nombre);
    // Solo texto: el código ya compilado podría saltarse los límites.
    if (luaL_loadbufferx(L, r.codigo, r.largo, nombre, "t") != LUA_OK) return lua_error(L);
    if (r.comprobar) return 0;
    if (r.dato) { empujar(L, r.dato, 0); lua_setglobal(L, "arg"); }
    lua_call(L, 0, 0);
    return 0;
  }

  // ---------- Funciones de los programas ----------
  // Un error de Lua salta sin destruir objetos de C++: aquí no hay String ni cerrojos vivos al llamar a luaL_error.

  static void empujar(lua_State* L, const cJSON* d, int nivel) {
    luaL_checkstack(L, 4, nullptr);
    if (cJSON_IsNumber(d)) {
      if (d->valuedouble == d->valueint) lua_pushinteger(L, d->valueint);
      else lua_pushnumber(L, d->valuedouble);
    } else if (cJSON_IsBool(d)) lua_pushboolean(L, cJSON_IsTrue(d));
    else if (cJSON_IsString(d)) lua_pushstring(L, d->valuestring);
    else if ((cJSON_IsObject(d) || cJSON_IsArray(d)) && nivel < 4) {
      lua_newtable(L);
      int i = 0;
      for (const cJSON* h = d->child; h; h = h->next) {
        empujar(L, h, nivel + 1);
        if (cJSON_IsArray(d)) lua_rawseti(L, -2, ++i);
        else lua_setfield(L, -2, h->string);
      }
    } else lua_pushnil(L);
  }

  static int metatabla(lua_State* L) {
    const int tipo = lua_type(L, 2);
    luaL_checktype(L, 1, LUA_TTABLE);
    luaL_argexpected(L, tipo == LUA_TNIL || tipo == LUA_TTABLE, 2, "nil or table");
    // Un __gc corre sin que se le pueda parar.
    if (tipo == LUA_TTABLE) { lua_pushliteral(L, "__gc"); if (lua_rawget(L, 2) != LUA_TNIL) return luaL_error(L, "__gc no está disponible"); }
    if (luaL_getmetafield(L, 1, "__metatable") != LUA_TNIL) return luaL_error(L, "cannot change a protected metatable");
    lua_settop(L, 2);
    lua_setmetatable(L, 1);
    return 1;
  }

  void apuntar(Ranura& r, const char* texto, size_t n) {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    char* s = r.ficha->salida;
    if (!s) return;
    if (n > SALIDA / 2) { texto += n - SALIDA / 2; n = SALIDA / 2; }
    size_t hay = strlen(s);
    if (hay + n > SALIDA) {  // Se queda con lo último, desde un principio de línea.
      const char* corte = strchr(s + (hay + n - SALIDA), '\n');
      const size_t quita = corte ? corte + 1 - s : hay;
      memmove(s, s + quita, hay - quita + 1);
      hay -= quita;
    }
    for (size_t i = 0; i < n; ++i) s[hay + i] = texto[i] ? texto[i] : ' ';
    s[hay + n] = 0;
  }
  static int imprimir(lua_State* L) {
    const int n = lua_gettop(L);
    for (int i = 1; i <= n; ++i) {
      size_t largo;
      const char* t = luaL_tolstring(L, i, &largo);
      if (i > 1) de(L).yo->apuntar(de(L), "\t", 1);
      de(L).yo->apuntar(de(L), t, largo);
      lua_pop(L, 1);
    }
    de(L).yo->apuntar(de(L), "\n", 1);
    return 0;
  }
  static int pausa(lua_State* L) {
    const lua_Number ms = luaL_checknumber(L, 1);
    luaL_argcheck(L, ms >= 0 && ms <= 86400000, 1, "de 0 a 86400000 ms");
    dormir(L, uint32_t(ms));
    return 0;
  }
  static int reloj(lua_State* L) { lua_pushinteger(L, lua_Integer(millis() & 0x7fffffff)); return 1; }

  // wait([nombre][, ms]): nombre y dato del suceso, o nil si se acabó el tiempo.
  static int esperarSuceso(lua_State* L) {
    Ranura& r = de(L);
    const char* cual = luaL_optstring(L, 1, nullptr);
    const lua_Number ms = luaL_optnumber(L, 2, -1);
    luaL_argcheck(L, ms <= 86400000, 2, "como mucho 86400000 ms");
    const uint32_t desde = millis();
    while (true) {
      r.pausa = millis();
      revisar(L);
      Suceso s;
      const bool sin = ms >= 0 && millis() - desde >= uint32_t(ms);
      if (xQueueReceive(r.sucesos, &s, pdMS_TO_TICKS(sin ? 0 : 20)) == pdTRUE) {
        if (cual && strcmp(cual, s.nombre)) { cJSON_Delete(s.dato); continue; }
        cJSON_Delete(r.enMano);
        r.enMano = s.dato;  // Si falla al pasarlo a Lua, lo libera recoger().
        r.pausa = millis();
        lua_pushstring(L, s.nombre);
        if (s.dato) empujar(L, s.dato, 0); else lua_pushnil(L);
        return 2;
      }
      if (sin) { lua_pushnil(L); return 1; }
    }
  }
  static int emitir(lua_State* L) {
    Ranura& r = de(L);
    size_t n;
    const char* nombre = luaL_checklstring(L, 1, &n);
    luaL_argcheck(L, nombreValido(nombre), 1, "de 1 a 24 letras minúsculas, números o guiones");
    Aviso a{};
    strlcpy(a.nombre, nombre, sizeof a.nombre);
    strlcpy(a.programa, r.ficha->nombre, sizeof a.programa);
    switch (lua_type(L, 2)) {
      case LUA_TNUMBER: a.tipo = 'n'; a.numero = lua_tonumber(L, 2); if (isnan(a.numero) || isinf(a.numero)) a.tipo = '-'; break;
      case LUA_TBOOLEAN: a.tipo = 'b'; a.numero = lua_toboolean(L, 2); break;
      case LUA_TSTRING: a.tipo = 's'; strlcpy(a.texto, lua_tostring(L, 2), sizeof a.texto); recortar(a.texto); break;
      case LUA_TNIL: case LUA_TNONE: a.tipo = '-'; break;
      default: return luaL_argerror(L, 2, "número, texto o verdadero/falso");
    }
    QueueHandle_t cola = r.yo->avisos_;
    Aviso viejo;
    if (xQueueSend(cola, &a, 0) != pdTRUE) { xQueueReceive(cola, &viejo, 0); xQueueSend(cola, &a, 0); }
    return 0;
  }
  static int tocar(lua_State* L) { lua_pushboolean(L, de(L).yo->tocado_); return 1; }

  static int pin(lua_State* L, int i = 1) {
    const lua_Integer p = luaL_checkinteger(L, i);
    if (p < 0 || p > 63 || !(de(L).pines >> p & 1)) luaL_error(L, "el pin %d no está entre los que declaró este programa", int(p));
    return int(p);
  }
  static int fin(lua_State* L, const char* e) { return e ? luaL_error(L, "%s", e) : 0; }
  static bool nivel(lua_State* L, int i) {
    return lua_type(L, i) == LUA_TBOOLEAN ? lua_toboolean(L, i) : luaL_checknumber(L, i) != 0;
  }
  static uint32_t natural(lua_State* L, int i, uint32_t falta) {
    const lua_Number n = luaL_optnumber(L, i, lua_Number(falta));
    luaL_argcheck(L, n >= 0 && n <= 4000000, i, "fuera de rango");
    return uint32_t(n);
  }
  static int pinModo(lua_State* L) {
    Pines::Modo m;
    const int p = pin(L);
    luaL_argcheck(L, Pines::modoPorNombre(luaL_checkstring(L, 2), m), 2, "output, input, pullup, pulldown u off");
    return fin(L, de(L).yo->pines_.modo(p, m, de(L).quien));
  }
  static int pinPoner(lua_State* L) { const int p = pin(L); return fin(L, de(L).yo->pines_.poner(p, nivel(L, 2), de(L).quien)); }
  static int pinLeer(lua_State* L) {
    int v = 0;
    fin(L, de(L).yo->pines_.leer(pin(L), de(L).quien, v));
    lua_pushinteger(L, v);
    return 1;
  }
  static int pinAnalogico(lua_State* L) {
    int v = 0;
    fin(L, de(L).yo->pines_.leerAnalogico(pin(L), de(L).quien, v));
    lua_pushinteger(L, v);
    return 1;
  }
  static int pinPwm(lua_State* L) {
    const int p = pin(L);
    return fin(L, de(L).yo->pines_.pwm(p, luaL_checknumber(L, 2), natural(L, 3, 1000), de(L).quien));
  }
  static int pinServo(lua_State* L) { const int p = pin(L); return fin(L, de(L).yo->pines_.servo(p, luaL_checknumber(L, 2), de(L).quien)); }
  static int pinTono(lua_State* L) {
    const int p = pin(L);
    const uint32_t hz = natural(L, 2, 0);
    if (!hz) return fin(L, de(L).yo->pines_.poner(p, false, de(L).quien));
    return fin(L, de(L).yo->pines_.tono(p, hz, de(L).quien, {natural(L, 3, 0)}));
  }
  // Pulso corto y exacto, para sensores como el HC-SR04.
  static int pinPulso(lua_State* L) {
    const int p = pin(L);
    const uint32_t us = natural(L, 2, 10);
    luaL_argcheck(L, us >= 1 && us <= 10000, 2, "de 1 a 10000 microsegundos");
    fin(L, de(L).yo->pines_.poner(p, true, de(L).quien));
    delayMicroseconds(us);
    return fin(L, de(L).yo->pines_.poner(p, false, de(L).quien));
  }
  static int pinMedir(lua_State* L) {
    const int p = pin(L);
    const bool alto = nivel(L, 2);
    const uint32_t limite = natural(L, 3, 100000);
    luaL_argcheck(L, limite >= 1 && limite <= 1000000, 3, "de 1 a 1000000 microsegundos");
    int v = 0;
    fin(L, de(L).yo->pines_.leer(p, de(L).quien, v));
    lua_pushinteger(L, lua_Integer(pulseIn(p, alto, limite)));
    return 1;
  }

  static int i2cAbrir(lua_State* L) {
    Ranura& r = de(L);
    const int sda = pin(L, 1), scl = pin(L, 2);
    const uint32_t hz = natural(L, 3, 100000);
    luaL_argcheck(L, sda != scl, 2, "tiene que ser otro pin");
    luaL_argcheck(L, hz >= 10000 && hz <= 400000, 3, "de 10000 a 400000 Hz");
    if (r.i2c) return luaL_error(L, "el I2C ya está abierto");
    if (r.yo->i2c_.exchange(true)) return luaL_error(L, "otro programa está usando el I2C");
    if (!Wire.begin(sda, scl, hz)) { r.yo->i2c_ = false; return luaL_error(L, "no se pudo abrir el I2C"); }
    r.i2c = true;
    Wire.setTimeOut(50);
    return 0;
  }
  static uint8_t i2cEquipo(lua_State* L) {
    if (!de(L).i2c) luaL_error(L, "abre antes el I2C con i2c(sda, scl)");
    const lua_Integer d = luaL_checkinteger(L, 1);
    luaL_argcheck(L, d >= 1 && d <= 127, 1, "de 1 a 127");
    return uint8_t(d);
  }
  static int i2cBuscar(lua_State* L) {
    if (!de(L).i2c) return luaL_error(L, "abre antes el I2C con i2c(sda, scl)");
    lua_newtable(L);
    int n = 0;
    for (int d = 1; d < 127; ++d) {
      Wire.beginTransmission(d);
      if (!Wire.endTransmission()) { lua_pushinteger(L, d); lua_rawseti(L, -2, ++n); }
      de(L).pausa = millis();
      revisar(L);
    }
    return 1;
  }
  static int i2cEscribir(lua_State* L) {
    const uint8_t d = i2cEquipo(L);
    uint8_t datos[64];
    const int n = lua_gettop(L) - 1;
    luaL_argcheck(L, n <= int(sizeof datos), 2, "como mucho 64 bytes");
    for (int i = 0; i < n; ++i) datos[i] = uint8_t(luaL_checkinteger(L, i + 2));
    Wire.beginTransmission(d);
    Wire.write(datos, n);
    lua_pushboolean(L, Wire.endTransmission() == 0);
    return 1;
  }
  static int i2cLeer(lua_State* L) {
    const uint8_t d = i2cEquipo(L);
    const lua_Integer n = luaL_checkinteger(L, 2);
    luaL_argcheck(L, n >= 1 && n <= 64, 2, "de 1 a 64 bytes");
    if (Wire.requestFrom(d, uint8_t(n)) != size_t(n)) { while (Wire.available()) Wire.read(); lua_pushnil(L); return 1; }
    lua_createtable(L, int(n), 0);
    for (int i = 1; i <= n; ++i) { lua_pushinteger(L, Wire.read()); lua_rawseti(L, -2, i); }
    return 1;
  }

  Pines& pines_;
  Preferences guardado_;
  std::recursive_mutex guarda_;
  Ficha* fichas_[GUARDADOS]{};
  Ranura ranuras_[A_LA_VEZ], prueba_;
  QueueHandle_t avisos_ = nullptr;
  std::atomic<bool> listo_{false}, roto_{false}, tocado_{false}, i2c_{false};
  bool arrancado_ = false, seguro_ = false;
  uint8_t caidas_ = 0;
  char errata_[200]{}, culpa_[25]{};
};
