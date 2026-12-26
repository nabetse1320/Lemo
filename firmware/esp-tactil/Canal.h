#pragma once
#include <Arduino.h>
#include <esp_heap_caps.h>
#include <esp_random.h>

enum class Via : uint8_t { Wifi, Ble, Usb };

// Órdenes largas y sus respuestas, a trozos, por cualquiera de las tres conexiones. Enlace.h firma y comprueba
// las tramas (por USB no hay firma). Una orden y luego su respuesta: nunca dos a la vez.
//   Abrir:     A | nonce[16]                                         → B | nonce[16] | sesión[16]
//   Orden:     O | sesión[16] | número[2] | E | total[2] | desde[2] | trozo
//   Respuesta: O | sesión[16] | número[2] | L | 0[2]     | desde[2]
//   A las dos: P | sesión[16] | número[2] | estado | total[2] | desde[2] | trozo
// Repetir una trama no hace daño: el trozo ya está y una orden completa se ejecuta una sola vez.
class Canal {
 public:
  static constexpr size_t CABEZA = 24, MAXIMO = 40000;

  size_t abrir(uint8_t* p, Via via) {
    if (!entrada_ && !(entrada_ = (char*)heap_caps_malloc_prefer(MAXIMO + 1, 2, MALLOC_CAP_SPIRAM, MALLOC_CAP_8BIT))) return 0;
    esp_fill_random(sesion_, sizeof sesion_);
    via_ = via;
    abierto_ = true;
    numero_ = 0;
    recibido_ = 0;
    if (estado_ == Trabajando) huerfana_ = true;  // La orden de la sesión anterior termina, pero nadie la espera.
    else { estado_ = Vacio; soltar(); }
    p[0] = 'B';
    memcpy(p + 17, sesion_, 16);
    return 33;
  }

  size_t atender(uint8_t* p, size_t largo, size_t cabe, Via via) {
    const uint16_t numero = leer16(p + 17), total = leer16(p + 20), desde = leer16(p + 22);
    const uint8_t tipo = p[19];
    const size_t trozo = largo - CABEZA;
    p[0] = 'P';
    if (!abierto_ || via != via_ || memcmp(sesion_, p + 1, 16)) return contestar(p, 'N');
    if (tipo == 'L') {
      if (numero != numero_ || estado_ == Vacio || estado_ == Recibiendo) return contestar(p, 'N');
      if (estado_ != Listo) return contestar(p, 'T');
      const size_t n = desde >= tamano_ ? 0 : min(cabe - CABEZA, tamano_ - desde);
      if (n) memcpy(p + CABEZA, salida_ + desde, n);
      return contestar(p, 'L', tamano_, desde) + n;
    }
    if (tipo != 'E') return 0;
    if (numero == numero_ && estado_ != Vacio && estado_ != Recibiendo) return contestar(p, estado_ == Listo ? 'L' : 'T', tamano_);
    if (numero != numero_ || estado_ == Vacio) {
      if (int16_t(numero - numero_) <= 0) return 0;
      if (estado_ == Pendiente || estado_ == Trabajando) return contestar(p, 'O');
      if (!total || total > MAXIMO) return contestar(p, 'G');
      soltar();
      numero_ = numero;
      total_ = total;
      recibido_ = 0;
      estado_ = Recibiendo;
    }
    if (desde == recibido_ && total == total_ && trozo && desde + trozo <= total_) {
      memcpy(entrada_ + desde, p + CABEZA, trozo);
      recibido_ += trozo;
      if (recibido_ == total_) { entrada_[total_] = 0; estado_ = Pendiente; }
    }
    return contestar(p, estado_ == Pendiente ? 'T' : 'R', recibido_);
  }

  // La orden completa que espera, o nullptr. El texto es del canal hasta entregar().
  const char* pendiente() {
    if (estado_ != Pendiente) return nullptr;
    estado_ = Trabajando;
    return entrada_;
  }
  // Se queda con el texto (de malloc) y lo libera.
  void entregar(char* texto) {
    if (huerfana_ || !texto) { free(texto); huerfana_ = false; estado_ = Vacio; return; }
    salida_ = texto;
    tamano_ = min(strlen(texto), MAXIMO);
    estado_ = Listo;
  }
  bool abiertoPor(Via via) const { return abierto_ && via == via_; }
  void cerrar() {
    abierto_ = false;
    if (estado_ == Trabajando) huerfana_ = true;
    else { estado_ = Vacio; soltar(); }
  }

 private:
  enum Estado : uint8_t { Vacio, Recibiendo, Pendiente, Trabajando, Listo };
  static uint16_t leer16(const uint8_t* p) { return p[0] << 8 | p[1]; }
  static size_t contestar(uint8_t* p, char estado, size_t total = 0, size_t desde = 0) {
    p[19] = estado;
    p[20] = total >> 8; p[21] = uint8_t(total);
    p[22] = desde >> 8; p[23] = uint8_t(desde);
    return CABEZA;
  }
  void soltar() { free(salida_); salida_ = nullptr; tamano_ = 0; }

  uint8_t sesion_[16]{};
  Via via_ = Via::Usb;
  bool abierto_ = false, huerfana_ = false;
  Estado estado_ = Vacio;
  uint16_t numero_ = 0;
  size_t total_ = 0, recibido_ = 0, tamano_ = 0;
  char *entrada_ = nullptr, *salida_ = nullptr;
};
