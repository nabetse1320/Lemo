#pragma once
#include <Arduino.h>
#include <cJSON.h>
#include <mutex>

#ifndef PIN_TACTIL
#define PIN_TACTIL 4
#endif
#ifndef PIN_LUZ
#define PIN_LUZ 48
#endif

// Encendido «ms», repetido «veces» con «hueco» ms entre medias. Con ms = 0 se queda como está.
struct Plazo { uint32_t ms = 0, veces = 1, hueco = 150; };

// Los pines que Lemo y sus programas pueden usar. Cada uno tiene un dueño: Lemo (a mano) o un programa.
// Las funciones devuelven nullptr si salió bien o el motivo en español. Se pueden llamar desde cualquier tarea.
// Con un plazo, el pin se apaga solo: si se pierde la conexión, un motor no se queda encendido.
class Pines {
 public:
  enum class Modo : uint8_t { Libre, Salida, Entrada, Arriba, Abajo, Pwm, Servo, Tono, Analogico };
  static constexpr uint8_t NADIE = 0, LEMO = 1;  // Del 2 en adelante, los programas.
  static constexpr uint32_t MAX_MS = 600000;

  // Fuera: táctil, LED, 19 y 20 (USB), 26 a 37 (flash y PSRAM octal), 0, 3, 45 y 46 (arranque), 43 y 44 (serie).
  static constexpr bool permitido(int p) {
    return p > 0 && p <= 47 && p != 3 && p != 19 && p != 20 && !(p >= 22 && p <= 37) && !(p >= 43 && p <= 46) &&
           p != PIN_TACTIL && p != PIN_LUZ;
  }
  // Solo el ADC1: el otro lo ocupa el Wi-Fi.
  static constexpr bool analogico(int p) { return permitido(p) && p <= 10; }

  const char* modo(int p, Modo m, uint8_t quien) {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    if (const char* e = reclamar(p, quien)) return e;
    cambiar(p, m);
    return nullptr;
  }

  const char* poner(int p, bool alto, uint8_t quien, Plazo t = {}) {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    if (const char* e = reclamar(p, quien)) return e;
    if (const char* e = valido(t)) return e;
    if (pin_[p].modo != Modo::Salida) cambiar(p, Modo::Salida);
    digitalWrite(p, alto);
    pin_[p].valor = alto;
    plazo(p, t);
    return nullptr;
  }

  const char* pwm(int p, float porcentaje, uint32_t hz, uint8_t quien, Plazo t = {}) {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    if (const char* e = reclamar(p, quien)) return e;
    if (!(porcentaje >= 0 && porcentaje <= 100)) return "El porcentaje va de 0 a 100";
    if (hz < 10 || hz > 40000) return "La frecuencia va de 10 a 40000 Hz";
    if (const char* e = valido(t)) return e;
    if (!ledc(p, Modo::Pwm, hz, 10)) return "No quedan canales PWM: hay 8, con 4 frecuencias distintas como mucho";
    ledcWrite(p, ciclo(porcentaje));
    pin_[p].valor = porcentaje;
    plazo(p, t);
    return nullptr;
  }

  const char* servo(int p, float grados, uint8_t quien) {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    if (const char* e = reclamar(p, quien)) return e;
    if (!(grados >= 0 && grados <= 180)) return "El ángulo va de 0 a 180";
    if (!ledc(p, Modo::Servo, 50, 14)) return "No quedan canales PWM: hay 8, con 4 frecuencias distintas como mucho";
    ledcWrite(p, uint32_t((500.0f + grados * 2000.0f / 180.0f) * 16384.0f / 20000.0f));
    pin_[p].valor = grados;
    plazo(p, {});
    return nullptr;
  }

  const char* tono(int p, uint32_t hz, uint8_t quien, Plazo t = {}) {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    if (const char* e = reclamar(p, quien)) return e;
    if (hz < 20 || hz > 20000) return "La frecuencia va de 20 a 20000 Hz";
    if (const char* e = valido(t)) return e;
    if (!ledc(p, Modo::Tono, hz, 10)) return "No quedan canales PWM: hay 8, con 4 frecuencias distintas como mucho";
    ledcWrite(p, 512);
    pin_[p].valor = hz;
    plazo(p, t);
    return nullptr;
  }

  // Leer no cambia un pin en uso. Uno libre se lee como entrada.
  const char* leer(int p, uint8_t quien, int& valor) {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    if (const char* e = mirar(p, quien)) return e;
    if (pin_[p].modo == Modo::Analogico) cambiar(p, Modo::Entrada);
    valor = digitalRead(p);
    return nullptr;
  }
  const char* leerAnalogico(int p, uint8_t quien, int& milivoltios) {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    if (permitido(p) && !analogico(p)) return "La lectura analógica solo funciona en los pines 1, 2 y del 5 al 10";
    if (const char* e = reclamar(p, quien)) return e;
    if (salida(pin_[p].modo)) return "Ese pin está funcionando como salida";
    pin_[p].modo = Modo::Analogico;
    milivoltios = analogReadMilliVolts(p);
    return nullptr;
  }

  // Un programa se queda con sus pines mientras corre, o con ninguno.
  const char* tomar(uint64_t pines, uint8_t quien, int& ocupado) {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    for (int p = 0; p < TOTAL; ++p) {
      if (!(pines >> p & 1)) continue;
      ocupado = p;
      if (!permitido(p)) return "Ese pin no se puede usar";
      if (pin_[p].duenio > LEMO && pin_[p].duenio != quien) return "Ese pin lo usa otro programa";
    }
    for (int p = 0; p < TOTAL; ++p) if (pines >> p & 1) { pin_[p].duenio = quien; pin_[p].temporal = false; }
    return nullptr;
  }
  // Al acabar un programa. Si falló o lo pararon, lo que encendió se apaga.
  void soltarDe(uint8_t quien, bool apagar) {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    for (int p = 0; p < TOTAL; ++p) {
      if (pin_[p].duenio != quien) continue;
      if (apagar && salida(pin_[p].modo)) cambiar(p, Modo::Libre);
      pin_[p].duenio = NADIE;
    }
  }

  void update() {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    for (int p = 0; p < TOTAL; ++p) {
      Pin& x = pin_[p];
      if (!x.temporal || int32_t(millis() - x.hasta) < 0) continue;
      const bool encender = !x.valor && x.quedan;  // Acaba un hueco: otra vuelta.
      if (encender) --x.quedan;
      else if (!x.quedan) x.temporal = false;
      x.valor = encender ? x.fuerza : 0;
      x.hasta = millis() + (encender ? x.dura : x.hueco);
      if (x.modo == Modo::Salida) digitalWrite(p, encender);
      else if (salida(x.modo)) ledcWrite(p, !encender ? 0 : x.modo == Modo::Tono ? 512 : ciclo(x.valor));
    }
  }

  cJSON* informe() {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    cJSON* lista = cJSON_CreateArray();
    for (int p = 0; p < TOTAL; ++p) {
      const Pin& x = pin_[p];
      if (x.modo == Modo::Libre && x.duenio <= LEMO) continue;
      cJSON* o = cJSON_CreateObject();
      cJSON_AddNumberToObject(o, "p", p);
      cJSON_AddStringToObject(o, "modo", nombre(x.modo));
      cJSON_AddNumberToObject(o, "valor", salida(x.modo) ? x.valor : x.modo == Modo::Analogico ? analogReadMilliVolts(p) : digitalRead(p));
      if (x.duenio > LEMO) cJSON_AddNumberToObject(o, "programa", x.duenio);
      cJSON_AddItemToArray(lista, o);
    }
    return lista;
  }

  static bool modoPorNombre(const char* texto, Modo& m) {
    for (uint8_t i = 0; texto && i < 5; ++i) if (!strcmp(texto, nombre(Modo(i)))) { m = Modo(i); return true; }
    return false;
  }
  static const char* nombre(Modo m) {
    static const char* const NOMBRES[] = {"off", "output", "input", "pullup", "pulldown", "pwm", "servo", "tone", "analog"};
    return NOMBRES[uint8_t(m)];
  }

 private:
  static constexpr int TOTAL = 49;
  struct Pin { Modo modo = Modo::Libre; uint8_t duenio = NADIE; bool temporal = false;
    float valor = 0, fuerza = 0; uint32_t hz = 0, hasta = 0, dura = 0, hueco = 0, quedan = 0; };

  static constexpr bool salida(Modo m) { return m == Modo::Salida || m == Modo::Pwm || m == Modo::Servo || m == Modo::Tono; }
  const char* mirar(int p, uint8_t quien) {
    if (!permitido(p)) return "Ese pin no se puede usar";
    if (pin_[p].duenio > LEMO && pin_[p].duenio != quien) return nullptr;  // De otro programa: se mira sin tocar.
    if (pin_[p].modo == Modo::Libre) cambiar(p, Modo::Entrada);
    return nullptr;
  }
  const char* reclamar(int p, uint8_t quien) {
    if (!permitido(p)) return "Ese pin no se puede usar";
    if (pin_[p].duenio > LEMO && pin_[p].duenio != quien) return "Ese pin lo usa un programa: páralo antes";
    pin_[p].duenio = quien;
    return nullptr;
  }
  static const char* valido(const Plazo& t) {
    if (t.ms > MAX_MS || t.hueco > MAX_MS) return "Como mucho 600000 ms (10 minutos)";
    if (t.veces < 1 || t.veces > 20) return "Se puede repetir de 1 a 20 veces";
    return nullptr;
  }
  static uint32_t ciclo(float porcentaje) { return uint32_t(porcentaje * 1023.0f / 100.0f + 0.5f); }
  void plazo(int p, const Plazo& t) {
    Pin& x = pin_[p];
    x.temporal = t.ms > 0 && x.valor > 0;
    x.hasta = millis() + t.ms;
    x.fuerza = x.valor; x.dura = t.ms; x.hueco = max(t.hueco, uint32_t(10)); x.quedan = t.veces - 1;
  }
  void cambiar(int p, Modo m) {
    Pin& x = pin_[p];
    if (x.modo == Modo::Pwm || x.modo == Modo::Servo || x.modo == Modo::Tono) ledcDetach(p);
    x.modo = m; x.valor = 0; x.temporal = false;
    // Libre queda en bajo con su resistencia: así el módulo de un motor no arranca solo.
    if (m == Modo::Salida) { digitalWrite(p, LOW); pinMode(p, OUTPUT); digitalWrite(p, LOW); }
    else pinMode(p, m == Modo::Arriba ? INPUT_PULLUP : m == Modo::Entrada ? INPUT : INPUT_PULLDOWN);
  }
  bool ledc(int p, Modo m, uint32_t hz, uint8_t bits) {
    Pin& x = pin_[p];
    if (x.modo == m && x.hz == hz) return true;
    cambiar(p, Modo::Libre);
    if (!ledcAttach(p, hz, bits)) return false;
    x.modo = m; x.hz = hz;
    return true;
  }

  std::recursive_mutex guarda_;
  Pin pin_[TOTAL];
};

static_assert(Pines::permitido(1) && Pines::permitido(5) && Pines::permitido(18) && Pines::permitido(21) &&
              Pines::permitido(38) && Pines::permitido(42) && Pines::permitido(47), "Pines libres de la N16R8");
static_assert(!Pines::permitido(0) && !Pines::permitido(3) && !Pines::permitido(19) && !Pines::permitido(20) &&
              !Pines::permitido(26) && !Pines::permitido(35) && !Pines::permitido(37) && !Pines::permitido(43) &&
              !Pines::permitido(46) && !Pines::permitido(48) && !Pines::permitido(-1) && !Pines::permitido(64) &&
              !Pines::permitido(PIN_TACTIL) && !Pines::permitido(PIN_LUZ), "Pines que usa la propia placa");
static_assert(Pines::analogico(10) && !Pines::analogico(11), "Solo el ADC1");
