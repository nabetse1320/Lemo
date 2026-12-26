#pragma once
#include <Arduino.h>
#include <WiFiUdp.h>
#include <esp_random.h>
#include <mbedtls/md.h>
#include <mutex>
#include "Canal.h"
#include "Luz.h"

// El mismo enlace firmado que LemoLink.h de ESP-Face, para que Lemo hable igual con las dos placas.
//   Pregunta (66): Q | nonce[16] | desafío anterior[16] | cara | HMAC-SHA256[32]
//   Respuesta (70): R | nonce[16] | desafío nuevo[16] | mantenido | toques[2] | dobles[2] | HMAC-SHA256[32]
// Solo un PC a la vez, por Bluetooth o por Wi-Fi. La clave viaja una sola vez, por el cable USB.
// En «mantenido», el bit 1 dice que hay avisos de los programas por recoger (solo si Lemo abrió el canal).
// Las órdenes van en las tramas de Canal.h con el mismo HMAC detrás; por USB, sin firma. Firman, no cifran.
class Enlace {
 public:
  static constexpr uint16_t PUERTO = 42727;

  void clave(const String& valor) {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    clave_ = valor;
    soltar();
  }
  bool conClave() const { return clave_.length() == 32; }
  // Para saber por USB si la placa y el PC tienen la misma clave, sin enseñarla.
  String huella() {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    uint8_t mac[32];
    if (!conClave() || !firmar(false, (const uint8_t*)"LEMO-HUELLA", 11, mac)) return "-";
    char hex[9];
    snprintf(hex, sizeof hex, "%02x%02x%02x%02x", mac[0], mac[1], mac[2], mac[3]);
    return hex;
  }
  void estado(uint16_t toques, uint16_t dobles, bool mantenido) {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    toques_ = toques; dobles_ = dobles; mantenido_ = mantenido;
  }
  bool enlazado() {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    return visto_ && millis() - ultimo_ < 1600;
  }
  bool porBluetooth() {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    return bluetooth_ && enlazado();
  }

  void senal(int dbm, int mala) {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    calidad_.senal(millis(), dbm, mala);
  }
  Color color() {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    return calidad_.color(millis());
  }

  void atenderWifi(bool conectado) {
    if (!conectado || !conClave() || porBluetooth()) {
      if (abierto_) { udp_.stop(); abierto_ = false; }
      return;
    }
    if (!abierto_) abierto_ = udp_.begin(IPAddress(0, 0, 0, 0), PUERTO);
    if (!abierto_) return;
    const int n = udp_.parsePacket();
    if (!n) return;
    static uint8_t p[1300];
    if (n < 49 || n > int(sizeof p)) { udp_.clear(); return; }
    if (udp_.read(p, n) != n) return;
    const size_t largo = n == 66 && p[0] == 'Q' ? responder(p, false) : tramar(p, n, sizeof p, Via::Wifi);
    if (!largo) return;
    const IPAddress ip = udp_.remoteIP();
    const uint16_t puerto = udp_.remotePort();
    if (puerto && udp_.beginPacket(ip, puerto)) { udp_.write(p, largo); udp_.endPacket(); }
  }

  // Contesta en el mismo búfer (70 bytes). 0 = no se contesta.
  size_t responder(uint8_t* p, bool bluetooth) {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    uint8_t mac[32];
    if (!conClave() || p[0] != 'Q' || !firmar(bluetooth, p, 34, mac)) return 0;
    if (visto_ && !enlazado()) soltar();
    if (visto_ && bluetooth != bluetooth_) return 0;
    uint8_t distinto = 0;
    for (int i = 0; i < 32; ++i) distinto |= mac[i] ^ p[34 + i];
    if (distinto) {
      // Aviso con límite de ritmo: devuelve el nonce de la pregunta, nunca el estado.
      if (rechazado_ && millis() - rechazado_ < 500) return 0;
      rechazado_ = millis();
      p[0] = 'E';
      return 17;
    }
    if (!memcmp(desafio_, p + 17, 16)) {
      ultimo_ = millis();
      calidad_.pregunta(ultimo_, bluetooth ? Calidad::HUECO_BLE : Calidad::HUECO_WIFI);
      bluetooth_ = bluetooth;
      visto_ = true;
      esp_fill_random(desafio_, sizeof desafio_);
    }
    p[0] = 'R';
    memcpy(p + 17, desafio_, 16);
    p[33] = mantenido_ | (avisos_ && canal_.abiertoPor(bluetooth ? Via::Ble : Via::Wifi)) << 1;
    p[34] = toques_ >> 8; p[35] = uint8_t(toques_);
    p[36] = dobles_ >> 8; p[37] = uint8_t(dobles_);
    return firmar(bluetooth, p, 38, p + 38) ? 70 : 0;
  }

  // Una trama de Canal.h: contesta en el mismo búfer. 0 = no se contesta.
  size_t tramar(uint8_t* p, size_t n, size_t cabe, Via via) {
    std::lock_guard<std::recursive_mutex> cerrojo(guarda_);
    const size_t firma = via == Via::Usb ? 0 : 32;
    const bool bluetooth = via == Via::Ble;
    if (n < 17 + firma) return 0;
    if (firma) {
      uint8_t mac[32], distinto = 0;
      if (!conClave() || !firmar(bluetooth, p, n - 32, mac)) return 0;
      for (int i = 0; i < 32; ++i) distinto |= mac[i] ^ p[n - 32 + i];
      if (distinto) return 0;
    }
    const size_t util = n - firma;
    size_t largo = 0;
    if (p[0] == 'A' && util == 17) largo = canal_.abrir(p, via);
    else if (p[0] == 'O' && util >= Canal::CABEZA) largo = canal_.atender(p, util, cabe - firma, via);
    if (!largo || (firma && !firmar(bluetooth, p, largo, p + largo))) return 0;
    return largo + firma;
  }
  // La orden que espera, o nullptr. Se contesta con entregar().
  const char* orden() { std::lock_guard<std::recursive_mutex> cerrojo(guarda_); return canal_.pendiente(); }
  void entregar(char* texto) { std::lock_guard<std::recursive_mutex> cerrojo(guarda_); canal_.entregar(texto); }
  void avisos(bool hay) { std::lock_guard<std::recursive_mutex> cerrojo(guarda_); avisos_ = hay; }
  bool canalPorUsb() { std::lock_guard<std::recursive_mutex> cerrojo(guarda_); return canal_.abiertoPor(Via::Usb); }

 private:
  void soltar() {
    visto_ = false;
    esp_fill_random(desafio_, sizeof desafio_);
  }
  bool firmar(bool bluetooth, const uint8_t* datos, size_t largo, uint8_t* salida) {
    const String secreto = bluetooth ? "BLE:" + clave_ : clave_;
    return mbedtls_md_hmac(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), (const uint8_t*)secreto.c_str(),
                           secreto.length(), datos, largo, salida) == 0;
  }
  WiFiUDP udp_;
  std::recursive_mutex guarda_;
  String clave_;
  Calidad calidad_;
  Canal canal_;
  uint8_t desafio_[16]{};
  bool visto_ = false, bluetooth_ = false, abierto_ = false, mantenido_ = false, avisos_ = false;
  uint16_t toques_ = 0, dobles_ = 0;
  uint32_t ultimo_ = 0, rechazado_ = 0;
};
