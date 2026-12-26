// Lemo: módulo táctil sin pantalla para ESP32-S3-N16R8 (44 pines).
// Lee el sensor y dice su estado al Lemo del PC de tres formas: por USB (scripts/esp-usb.cs) y, si se ha
// preparado antes por ese cable, por Bluetooth o Wi-Fi con el enlace firmado de Enlace.h. La placa con
// pantalla sigue con su firmware (ESP-Face).
//
// Por USB, cada línea es el estado completo, así que perder una no pierde un toque:
//   LEMO-TACTIL 1 <toques> <dobles> <mantenido 0|1>
// Los contadores van de 0 a 65535 y vuelven a 0. Sale una línea con cada cambio, cada 200 ms mientras
// se mantiene y una por segundo en reposo, para saber que la placa sigue viva.
//
// Por las tres conexiones, además, Lemo maneja los pines libres (Pines.h) y guarda programas en Lua que la placa
// ejecuta sola (Programas.h), con las órdenes de Ordenes.h. Por USB cada trama de Canal.h va en una línea:
//   LEMO-TRAMA <base64>
// y «LEMO-AVISO 1» dice que un programa ha dejado un aviso para el PC.
#include "Radio.h"
#include "Tactil.h"
#include "Ordenes.h"

// Sensor: VCC a 3V3 (a 5V no: su salida dañaría el pin), GND a GND y SIG a este GPIO.
// No valen: 19 y 20 (USB), 26 a 32 (flash), 33 a 37 (PSRAM octal), 0, 3, 45 y 46 (arranque), 43 y 44 (serie).
#ifndef PIN_TACTIL
#define PIN_TACTIL 4
#endif
static_assert(PIN_TACTIL > 0 && PIN_TACTIL <= 48 && PIN_TACTIL != 3 && PIN_TACTIL != 19 && PIN_TACTIL != 20 &&
              !(PIN_TACTIL >= 22 && PIN_TACTIL <= 37) && !(PIN_TACTIL >= 43 && PIN_TACTIL <= 46),
              "Ese GPIO no se puede usar en un ESP32-S3-N16R8");

// LED de color de la placa (WS2812). En otras placas S3 está en el 38 o lleva el rojo y el verde al revés.
#ifndef PIN_LUZ
#define PIN_LUZ 48
#endif
#ifndef ORDEN_LUZ
#define ORDEN_LUZ LED_COLOR_ORDER_GRB
#endif
static_assert(PIN_TACTIL != PIN_LUZ, "Ese GPIO es el del LED");

Tactil tactil;
Enlace enlace;
Radio radio(enlace);
Pines pines;
Programas programas(pines);
Ordenes ordenes(pines, programas);
SET_LOOP_TASK_STACK_SIZE(16 * 1024);  // Aquí se leen las órdenes y se guardan los programas.
uint16_t toques = 0, dobles = 0;
uint32_t enviado = 0;
uint32_t saludado = 0;  // Última vez que Lemo dijo por el cable que está leyendo.

// Por los dos conectores: el USB nativo y el que pasa por el chip serie. Así vale cualquiera.
void decir(const char* linea, int n) {
  if (Serial.availableForWrite() >= n) Serial.write(linea, n);
  if (Serial0.availableForWrite() >= n) Serial0.write(linea, n);
}
void enviar() {
  char linea[48];
  decir(linea, snprintf(linea, sizeof linea, "LEMO-TACTIL 1 %u %u %u\n", toques, dobles, tactil.mantenido()));
  enviado = millis();
}
void informar() {
  const String linea = radio.informe() + "\n";
  decir(linea.c_str(), linea.length());
}

// El color va según el enlace en uso: por el cable no hay señal que medir, es verde o nada.
void iluminar() {
  static const uint8_t COLORES[3][3] = {{24, 0, 0}, {24, 12, 0}, {0, 20, 0}};  // Rojo, amarillo, verde. De 255.
  static const char* const NOMBRES[3] = {"rojo", "amarillo", "verde"};
  static uint32_t puesto = 0;
  static int antes = -1;
  const bool cable = saludado && millis() - saludado < 2500;
  const int ahora = cable ? int(Color::Verde) : int(enlace.color());
  // Se repite cada segundo: si el LED se perdió uno, se corrige solo.
  if (ahora == antes && millis() - puesto < 1000) return;
  rgbLedWriteOrdered(PIN_LUZ, ORDEN_LUZ, COLORES[ahora][0], COLORES[ahora][1], COLORES[ahora][2]);
  antes = ahora;
  puesto = millis();
  char linea[48];
  decir(linea, snprintf(linea, sizeof linea, "LEMO-LUZ 1 %s %s %d\n", NOMBRES[ahora],
                        cable ? "usb" : enlace.porBluetooth() ? "ble" : enlace.enlazado() ? "wifi" : "-", radio.senal()));
}

// Una trama del canal por el cable: se contesta por el mismo conector.
void atender(Stream& puerto, const String& linea) {
  static uint8_t p[900];
  static char texto[1300];
  size_t n = 0;
  if (mbedtls_base64_decode(p, sizeof p, &n, (const uint8_t*)linea.c_str() + 11, linea.length() - 11)) return;
  n = enlace.tramar(p, n, sizeof p, Via::Usb);
  if (!n) return;
  memcpy(texto, "LEMO-TRAMA ", 11);
  if (mbedtls_base64_encode((uint8_t*)texto + 11, sizeof texto - 12, &n, p, n)) return;
  texto[11 + n] = '\n';
  if (puerto.availableForWrite() >= int(n) + 12) puerto.write(texto, n + 12);  // Si no cabe, Lemo la repite.
}

// Por el cable llegan LEMO-CONFIG, LEMO-HOLA (Lemo está leyendo) y LEMO-TRAMA. Lo demás se ignora.
void escuchar(Stream& puerto, String& linea) {
  while (puerto.available()) {
    const char c = puerto.read();
    if (c != '\n') {
      if (linea.length() < 1300) linea += c;
      continue;
    }
    linea.trim();
    if (linea == "LEMO-HOLA") saludado = millis();
    else if (linea.startsWith("LEMO-TRAMA ")) atender(puerto, linea);
    else if (radio.configurar(linea)) informar();
    linea = "";
  }
}

// Compilado con -DDIAGNOSTICO dice además qué pines tienen algo conectado y cuál cambia al tocar, para
// encontrar el cable. En reposo, el sensor mantiene su pin en bajo aunque la placa tire de él hacia arriba.
#ifdef DIAGNOSTICO
constexpr uint8_t PINES[] = {0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 21, 35, 36, 37, 38, 39, 40, 41, 42, 45, 46, 47};
int8_t niveles[sizeof PINES];
void sondear(uint8_t modo, int suelto, const char* nombre) {
  for (const uint8_t pin : PINES) pinMode(pin, modo);
  delay(20);
  Serial.print(nombre);
  for (const uint8_t pin : PINES) if (digitalRead(pin) != suelto) Serial.printf(" %u", pin);
  Serial.println();
}
void diagnosticar() {
  static uint32_t repaso = 0;
  if (millis() - repaso >= 5000) {
    sondear(INPUT_PULLUP, HIGH, "FIJOS-EN-BAJO");
    sondear(INPUT_PULLDOWN, LOW, "FIJOS-EN-ALTO");
    repaso = millis();
  }
  for (size_t i = 0; i < sizeof PINES; ++i) {
    const int8_t v = digitalRead(PINES[i]);
    if (v != niveles[i]) Serial.printf("PIN %u %d %lu\n", PINES[i], v, (unsigned long)millis());
    niveles[i] = v;
  }
}
#endif

void setup() {
  // Por defecto caben 256 bytes y una trama pasa de 1000. Hay que decirlo antes de empezar.
  Serial.setRxBufferSize(4096);
  Serial.setTxBufferSize(4096);
  Serial0.setRxBufferSize(4096);
  Serial0.setTxBufferSize(4096);
  Serial.begin(115200);
  Serial.setTxTimeoutMs(0);  // Sin nadie escuchando, no espera: el táctil no se frena.
  Serial0.begin(115200);
  pinMode(PIN_TACTIL, INPUT_PULLDOWN);  // Con el cable suelto se lee «sin tocar».
#ifdef DIAGNOSTICO
  for (const uint8_t pin : PINES) pinMode(pin, INPUT_PULLDOWN);
#endif
  delay(500);                           // El sensor se calibra al recibir corriente.
  tactil.begin(millis(), digitalRead(PIN_TACTIL));
  enviar();
  radio.begin();
  programas.begin();
}

void loop() {
  const Gesto g = tactil.sample(millis(), digitalRead(PIN_TACTIL));
  if (g == Gesto::Toque) ++toques;
  if (g == Gesto::Doble) ++dobles;
  static bool antes = false;
  programas.tocado(digitalRead(PIN_TACTIL));
  if (g == Gesto::Toque) programas.suceso("touch");
  if (g == Gesto::Doble) programas.suceso("double");
  if (tactil.mantenido() != antes) { antes = !antes; programas.suceso(antes ? "hold" : "release"); }
  enlace.estado(toques, dobles, tactil.mantenido());
  if (g != Gesto::Nada || millis() - enviado >= (tactil.mantenido() ? 200 : 1000)) enviar();
  static uint32_t informado = 0;
  if (millis() - informado >= 1000) { informado = millis(); informar(); }
  static String porUsb, porSerie;
  escuchar(Serial, porUsb);
  escuchar(Serial0, porSerie);
  radio.update();
  if (const char* orden = enlace.orden()) enlace.entregar(ordenes.ejecutar(orden));
  pines.update();
  programas.update();
  enlace.avisos(programas.hayAvisos());
  static uint32_t avisado = 0;
  if (programas.hayAvisos() && enlace.canalPorUsb() && millis() - avisado >= 200) {
    avisado = millis();
    decir("LEMO-AVISO 1\n", 13);
  }
  iluminar();
#ifdef DIAGNOSTICO
  diagnosticar();
#endif
  delay(2);
}
